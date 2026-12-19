import { describe, expect, test } from 'bun:test'
import { MemoryRelayState, RedisRelayState, RelayBusyError, relayStateFor, type RelayState } from '../server/relay-state'
import { FakeRelayKv } from './fixtures/fake-relay-kv'

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const HOUR = 3_600_000

/** A clock the test moves by hand. */
const clock = (start = 1_000_000) => {
  const c = { t: start, now: () => c.t, advance: (ms: number) => void (c.t += ms) }
  return c
}

describe('counters in this process', () => {
  test('grants uses up to the limit, then refuses and says when the window resets', async () => {
    const c = clock()
    const s = new MemoryRelayState(c.now)
    const got = []
    for (let i = 0; i < 3; i++) got.push(await s.reserve('day', 'd1', 3, HOUR))
    expect(got.map((r) => [r.ok, r.used])).toEqual([[true, 1], [true, 2], [true, 3]])
    c.advance(60_000)
    const refused = await s.reserve('day', 'd1', 3, HOUR)
    expect(refused).toMatchObject({ ok: false, used: 3, retryAfterSec: 3540 })
    expect(await s.count('day', 'd1')).toBe(3) // a refusal takes nothing
  })

  test('the window ends on time, and each key and bucket has its own count', async () => {
    const c = clock()
    const s = new MemoryRelayState(c.now)
    await s.reserve('wallet', 'a', 1, HOUR)
    expect((await s.reserve('wallet', 'a', 1, HOUR)).ok).toBe(false)
    expect((await s.reserve('wallet', 'b', 1, HOUR)).ok).toBe(true)
    expect((await s.reserve('day', 'a', 1, HOUR)).ok).toBe(true)
    c.advance(HOUR - 1)
    expect((await s.reserve('wallet', 'a', 1, HOUR)).ok).toBe(false)
    c.advance(1)
    expect((await s.reserve('wallet', 'a', 1, HOUR)).ok).toBe(true)
  })

  test('a use that is given back can be taken again, and giving it back twice counts once', async () => {
    const s = new MemoryRelayState(clock().now)
    const a = await s.reserve('day', 'd', 2, HOUR)
    await s.reserve('day', 'd', 2, HOUR)
    expect((await s.reserve('day', 'd', 2, HOUR)).ok).toBe(false)
    await a.release()
    await a.release()
    expect(await s.count('day', 'd')).toBe(1)
    expect((await s.reserve('day', 'd', 2, HOUR)).ok).toBe(true)
    expect((await s.reserve('day', 'd', 2, HOUR)).ok).toBe(false)
  })

  test('a refused use has nothing to give back', async () => {
    const s = new MemoryRelayState(clock().now)
    await s.reserve('day', 'd', 1, HOUR)
    const refused = await s.reserve('day', 'd', 1, HOUR)
    await refused.release()
    expect(await s.count('day', 'd')).toBe(1)
  })

  test('a use from an earlier window does not lower the count of the next one', async () => {
    const c = clock()
    const s = new MemoryRelayState(c.now)
    const old = await s.reserve('day', 'd', 5, HOUR)
    c.advance(HOUR)
    await s.reserve('day', 'd', 5, HOUR)
    await old.release()
    expect(await s.count('day', 'd')).toBe(1)
  })

  test('a count older than its window reads as zero', async () => {
    const c = clock()
    const s = new MemoryRelayState(c.now)
    await s.reserve('day', 'd', 5, HOUR)
    c.advance(HOUR)
    expect(await s.count('day', 'd')).toBe(0)
  })

  test('expired windows are swept out once the table is large, and a flood of distinct keys cannot grow it without bound', async () => {
    const c = clock()
    const s = new MemoryRelayState(c.now)
    const table = () => (s as unknown as { windows: Map<string, unknown> }).windows
    for (let i = 0; i < 6000; i++) await s.reserve('ip', `k${i}`, 1, 1000)
    expect(table().size).toBe(6000)
    c.advance(31_000)
    await s.reserve('ip', 'fresh', 1, 1000) // every earlier window has ended: they go
    expect(table().size).toBe(1)
    expect(await s.count('ip', 'fresh')).toBe(1)
    for (let i = 0; i < 50_500; i++) await s.reserve('ip', `long${i}`, 1, HOUR)
    expect(table().size).toBe(50_000)
    expect(await s.count('ip', 'long0')).toBe(0) // the oldest were dropped
    expect(await s.count('ip', 'long50499')).toBe(1)
  })
})

describe('the send turn in this process', () => {
  test('jobs run one at a time, in the order they were asked for', async () => {
    const s = new MemoryRelayState()
    let running = 0
    let most = 0
    const order: number[] = []
    await Promise.all(
      [1, 2, 3, 4, 5].map((n) =>
        s.exclusive(async () => {
          running += 1
          most = Math.max(most, running)
          await sleep(3)
          order.push(n)
          running -= 1
        }),
      ),
    )
    expect(most).toBe(1)
    expect(order).toEqual([1, 2, 3, 4, 5])
  })

  test('a job that throws passes its error on and does not block the next one', async () => {
    const s = new MemoryRelayState()
    const failing = s.exclusive(async () => {
      throw new Error('boom')
    })
    await expect(failing).rejects.toThrow('boom')
    expect(await s.exclusive(async () => 'next')).toBe('next')
  })

  test('the nonce book only moves forward', async () => {
    const s = new MemoryRelayState()
    await s.exclusive(async (n) => {
      expect(await n.peek()).toBeNull()
      await n.used(7)
      expect(await n.peek()).toBe(8)
      await n.used(3) // a late, lower write
      expect(await n.peek()).toBe(8)
    })
    await s.exclusive(async (n) => expect(await n.peek()).toBe(8)) // kept between turns
  })
})

describe('claims in this process', () => {
  test('a name is held until it is let go, and only once', async () => {
    const s = new MemoryRelayState(clock().now)
    const first = await s.claim('mint:1', 60_000)
    expect(first).not.toBeNull()
    expect(await s.claim('mint:1', 60_000)).toBeNull()
    expect(await s.claim('mint:2', 60_000)).not.toBeNull() // another name is free
    await first!()
    expect(await s.claim('mint:1', 60_000)).not.toBeNull()
  })

  test('a claim ends by itself, and the old holder cannot let go of the new one', async () => {
    const c = clock()
    const s = new MemoryRelayState(c.now)
    const old = await s.claim('m', 1000)
    c.advance(1000)
    const fresh = await s.claim('m', 1000)
    expect(fresh).not.toBeNull()
    await old!() // the earlier holder finishing late
    expect(await s.claim('m', 1000)).toBeNull() // the new claim still stands
  })
})

// Two API processes on one Redis: two RedisRelayState objects on one FakeRelayKv.
const replicas = (opts: { lockTtlMs?: number; lockWaitMs?: number; pollMs?: number } = {}, kv = new FakeRelayKv()) => {
  const a = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2, ...opts })
  const b = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2, ...opts })
  return { kv, a, b }
}

describe('counters shared between replicas', () => {
  test('one limit holds across both: the uses are not doubled', async () => {
    const { a, b } = replicas()
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).reserve('day', '2026-12-19', 5, HOUR)))
    expect(results.filter((r) => r.ok)).toHaveLength(5)
    expect(results.filter((r) => !r.ok)).toHaveLength(7)
    expect(await a.count('day', '2026-12-19')).toBe(5)
    expect(await b.count('day', '2026-12-19')).toBe(5)
  })

  test('a refused use has nothing to give back, here too', async () => {
    const { a, b } = replicas()
    await a.reserve('day', 'd', 1, HOUR)
    const refused = await b.reserve('day', 'd', 1, HOUR)
    expect(refused.ok).toBe(false)
    await refused.release()
    expect(await a.count('day', 'd')).toBe(1)
  })

  test('a use given back by one replica is free for the other', async () => {
    const { a, b } = replicas()
    const mine = await a.reserve('day', 'd', 1, HOUR)
    expect((await b.reserve('day', 'd', 1, HOUR)).ok).toBe(false)
    await mine.release()
    expect((await b.reserve('day', 'd', 1, HOUR)).ok).toBe(true)
  })

  test('a refusal says how long is left, from the shared window', async () => {
    const { a, b } = replicas()
    await a.reserve('wallet', 'w', 1, 90_000)
    const refused = await b.reserve('wallet', 'w', 1, 90_000)
    expect(refused.ok).toBe(false)
    expect(refused.retryAfterSec).toBeGreaterThanOrEqual(89)
    expect(refused.retryAfterSec).toBeLessThanOrEqual(90)
  })

  test('two networks never share a count', async () => {
    const kv = new FakeRelayKv()
    const testnet = new RedisRelayState('arc-testnet', kv)
    const mainnet = new RedisRelayState('arc', kv)
    await testnet.reserve('day', 'd', 1, HOUR)
    expect((await mainnet.reserve('day', 'd', 1, HOUR)).ok).toBe(true)
    expect(kv.keys().some((k) => k.includes(':arc-testnet:'))).toBe(true)
    expect(kv.keys().some((k) => k.includes(':arc:'))).toBe(true)
  })

  test('the keys carry the shared prefix and the network', async () => {
    const { kv, a } = replicas()
    await a.reserve('day', '2026-12-19', 5, HOUR)
    expect(kv.keys()).toEqual(['tactora:relay:arc-testnet:day:2026-12-19'])
  })
})

describe('the send turn shared between replicas', () => {
  test('only one job runs at a time across both, and each sees the nonce the last one used', async () => {
    const { a, b } = replicas()
    let running = 0
    let most = 0
    const nonces: number[] = []
    const send = (s: RelayState) =>
      s.exclusive(async (book) => {
        running += 1
        most = Math.max(most, running)
        const next = (await book.peek()) ?? 0
        await sleep(2) // the broadcast
        await book.used(next)
        nonces.push(next)
        running -= 1
      })
    await Promise.all(Array.from({ length: 20 }, (_, i) => send(i % 2 ? a : b)))
    expect(most).toBe(1)
    expect(nonces.sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i))
  })

  test('the turn is given back after a job, even a failing one', async () => {
    const { kv, a, b } = replicas()
    await expect(
      a.exclusive(async () => {
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')
    expect(kv.keys()).toEqual([]) // nothing left held
    expect(await b.exclusive(async () => 'ok')).toBe('ok')
  })

  test('a holder that died does not block the others for ever: its turn runs out', async () => {
    const { kv, b } = replicas({ lockTtlMs: 60, lockWaitMs: 2000 })
    kv.seed('tactora:relay:arc-testnet:send-lock', 'dead-process', 60)
    const started = Date.now()
    expect(await b.exclusive(async () => 'ran')).toBe('ran')
    expect(Date.now() - started).toBeGreaterThanOrEqual(50)
  })

  test('a turn that never comes ends in a busy error, not a hang', async () => {
    const { kv, b } = replicas({ lockWaitMs: 40 })
    kv.seed('tactora:relay:arc-testnet:send-lock', 'someone-slow', 60_000)
    const started = Date.now()
    const err = await b.exclusive(async () => 'never').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(RelayBusyError)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  test('a late holder cannot let go of a turn somebody else now holds', async () => {
    const { kv, a } = replicas({ lockTtlMs: 20 })
    await a.exclusive(async () => {
      await sleep(40) // longer than the turn lasts: it has expired and another process took it
      kv.seed('tactora:relay:arc-testnet:send-lock', 'someone-else', 60_000)
    })
    expect(kv.keys()).toContain('tactora:relay:arc-testnet:send-lock')
  })

  test('the shared nonce is the larger of what Redis and this process remember', async () => {
    const { kv, a } = replicas()
    await a.exclusive(async (book) => book.used(4)) // this process used 4: next is 5
    kv.seed('tactora:relay:arc-testnet:nonce', '2', 60_000) // Redis is behind (it expired and came back low)
    await a.exclusive(async (book) => expect(await book.peek()).toBe(5))
    kv.seed('tactora:relay:arc-testnet:nonce', '9', 60_000) // another replica has sent more
    await a.exclusive(async (book) => expect(await book.peek()).toBe(9))
  })

  test('a late write cannot move the shared nonce back', async () => {
    const { kv, a, b } = replicas()
    await a.exclusive(async (book) => book.used(10))
    await b.exclusive(async (book) => book.used(3))
    expect(await kv.numberOf('tactora:relay:arc-testnet:nonce')).toBe(11)
  })
})

describe('claims shared between replicas', () => {
  test('one replica holding a name keeps the other out until it lets go', async () => {
    const { a, b } = replicas()
    const mine = await a.claim('mint:abc', 60_000)
    expect(mine).not.toBeNull()
    expect(await b.claim('mint:abc', 60_000)).toBeNull()
    await mine!()
    expect(await b.claim('mint:abc', 60_000)).not.toBeNull()
  })

  test('two replicas asking at the same moment: exactly one gets it', async () => {
    const { a, b } = replicas()
    const got = await Promise.all([a.claim('mint:x', 60_000), b.claim('mint:x', 60_000), a.claim('mint:x', 60_000), b.claim('mint:x', 60_000)])
    expect(got.filter((g) => g !== null)).toHaveLength(1)
  })

  test('letting go twice, or after another process took the name, does not free it', async () => {
    const kv = new FakeRelayKv()
    const a = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2 })
    const mine = await a.claim('n', 10)
    await sleep(20) // expired
    kv.seed('tactora:relay:arc-testnet:claim:n', 'other-process', 60_000)
    await mine!()
    expect(kv.keys()).toContain('tactora:relay:arc-testnet:claim:n')
  })
})

describe('when Redis does not answer', () => {
  test('counters fall back to this process, and still enforce their limit', async () => {
    const kv = new FakeRelayKv()
    kv.down = true
    const s = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2 })
    expect((await s.reserve('day', 'd', 2, HOUR)).ok).toBe(true)
    expect((await s.reserve('day', 'd', 2, HOUR)).ok).toBe(true)
    expect((await s.reserve('day', 'd', 2, HOUR)).ok).toBe(false)
    expect(await s.count('day', 'd')).toBe(2)
  })

  test('sending still goes on, one job at a time and with a nonce of its own', async () => {
    const kv = new FakeRelayKv()
    kv.down = true
    const s = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2 })
    let running = 0
    let most = 0
    const nonces: number[] = []
    await Promise.all(
      Array.from({ length: 6 }, () =>
        s.exclusive(async (book) => {
          running += 1
          most = Math.max(most, running)
          const next = (await book.peek()) ?? 0
          await sleep(1)
          await book.used(next)
          nonces.push(next)
          running -= 1
        }),
      ),
    )
    expect(most).toBe(1)
    expect(nonces).toEqual([0, 1, 2, 3, 4, 5])
  })

  test('claims fall back to this process', async () => {
    const kv = new FakeRelayKv()
    kv.down = true
    const s = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2 })
    const first = await s.claim('m', 60_000)
    expect(first).not.toBeNull()
    expect(await s.claim('m', 60_000)).toBeNull()
    await first!()
    expect(await s.claim('m', 60_000)).not.toBeNull()
  })

  test('giving a use back while Redis is down is harmless, and the use taken earlier is not double counted later', async () => {
    const kv = new FakeRelayKv()
    const s = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2 })
    const taken = await s.reserve('day', 'd', 5, HOUR)
    kv.down = true
    await taken.release() // cannot reach Redis: nothing thrown
    kv.down = false
    expect(await s.count('day', 'd')).toBe(1)
  })

  test('a use taken from the process while Redis was down is given back to the process, not to Redis', async () => {
    const kv = new FakeRelayKv()
    const s = new RedisRelayState('arc-testnet', kv, Date.now, { pollMs: 2 })
    await s.reserve('day', 'd', 5, HOUR) // Redis: 1
    kv.down = true
    const local = await s.reserve('day', 'd', 5, HOUR) // this process's own count
    kv.down = false
    await local.release()
    expect(await s.count('day', 'd')).toBe(1) // Redis still has the first use: the release did not touch it
  })
})

describe('which state a server gets', () => {
  test('without REDIS_URL it is this process alone, with it the shared one', () => {
    const before = process.env.REDIS_URL
    try {
      delete process.env.REDIS_URL
      expect(relayStateFor('arc-testnet')).toBeInstanceOf(MemoryRelayState)
      process.env.REDIS_URL = 'redis://127.0.0.1:1'
      expect(relayStateFor('arc-testnet')).toBeInstanceOf(RedisRelayState)
    } finally {
      if (before === undefined) delete process.env.REDIS_URL
      else process.env.REDIS_URL = before
    }
  })
})
