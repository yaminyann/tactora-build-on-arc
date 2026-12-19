/**
 * Every Redis command has a deadline. A frozen Redis (connection open, no answer) must not hold the election, the rate limiter or a
 * health check for ever: the call returns "not answering", the connection is dropped, and the next call fails fast and then reconnects.
 * The server here speaks just enough RESP to answer, and can be frozen.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { redis, redisHealthy, redisLastError, renewLock, resetRedis, tryLock } from '../server/redis'

interface Fake {
  port: number
  freeze: () => void
  thaw: () => void
  slow: (ms: number) => void
  connections: () => number
  open: () => number
  stop: () => void
}
function fakeRedis(): Fake {
  let frozen = false
  let delay = 0
  let connections = 0
  let open = 0
  const srv = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      open: () => void (connections++, open++),
      close: () => void open--,
      data(s, d) {
        if (frozen) return
        const text = Buffer.from(d).toString()
        const reply = text.includes('PING') ? '+PONG\r\n' : text.includes('HELLO') ? '%1\r\n$6\r\nserver\r\n$5\r\nredis\r\n' : '+OK\r\n'
        if (delay > 0 && !text.includes('HELLO')) setTimeout(() => s.write(reply), delay)
        else s.write(reply)
      },
    },
  })
  return { port: srv.port, freeze: () => void (frozen = true), thaw: () => void (frozen = false), slow: (ms) => void (delay = ms), connections: () => connections, open: () => open, stop: () => srv.stop(true) }
}

const saved = { url: process.env.REDIS_URL, timeout: process.env.REDIS_COMMAND_TIMEOUT_MS }
let fake: Fake
beforeEach(() => {
  resetRedis()
  fake = fakeRedis()
  process.env.REDIS_URL = `redis://127.0.0.1:${fake.port}`
  process.env.REDIS_COMMAND_TIMEOUT_MS = '150'
})
afterEach(() => {
  resetRedis()
  fake.stop()
  if (saved.url === undefined) delete process.env.REDIS_URL
  else process.env.REDIS_URL = saved.url
  if (saved.timeout === undefined) delete process.env.REDIS_COMMAND_TIMEOUT_MS
  else process.env.REDIS_COMMAND_TIMEOUT_MS = saved.timeout
})

const timed = async <T>(fn: () => Promise<T>) => {
  const t0 = performance.now()
  const value = await fn()
  return { value, ms: performance.now() - t0 }
}

describe('Redis commands have a deadline', () => {
  test('a Redis that answers is healthy, and its answers come through', async () => {
    expect(await redisHealthy()).toBe(true)
    expect(await tryLock('keeper@arc', 'me', 30_000)).toBe(true)
    expect(redisLastError()).toBeNull()
  })

  test('a frozen Redis gives "not answering" within the deadline, for the health check and for a lock', async () => {
    expect(await redisHealthy()).toBe(true)
    fake.freeze()
    const health = await timed(() => redisHealthy())
    expect(health.value).toBe(false)
    expect(health.ms).toBeGreaterThanOrEqual(120)
    expect(health.ms).toBeLessThan(1_500)
    expect(redisLastError()).toContain('did not answer')
  })

  test('a lock request to a frozen Redis comes back as refused, not as a hang', async () => {
    expect(await redisHealthy()).toBe(true)
    fake.freeze()
    const r = await timed(() => renewLock('keeper@arc', 'me', 30_000))
    expect(r.value).toBe(false)
    expect(r.ms).toBeLessThan(1_500)
  })

  test('after a timeout the connection is dropped and the next calls fail at once instead of queueing', async () => {
    expect(await redisHealthy()).toBe(true)
    expect(fake.open()).toBe(1)
    fake.freeze()
    await redisHealthy()
    await Bun.sleep(30)
    expect(fake.open()).toBe(0)
    const again = await timed(() => redisHealthy())
    expect(again.value).toBe(false)
    expect(again.ms).toBeLessThan(60)
    const lock = await timed(() => tryLock('keeper@arc', 'me', 30_000))
    expect(lock.value).toBe(false)
    expect(lock.ms).toBeLessThan(60)
  })

  test('once Redis answers again (and the short pause is over) a new connection is made and calls work', async () => {
    expect(await redisHealthy()).toBe(true)
    fake.freeze()
    expect(await redisHealthy()).toBe(false)
    fake.thaw()
    // The pause before reconnecting is ten seconds; the reset stands in for it.
    resetRedis()
    expect(await redisHealthy()).toBe(true)
    expect(fake.connections()).toBeGreaterThanOrEqual(2)
    expect(await redis()).not.toBeNull()
  })

  test('a slow answer inside the deadline is still an answer, and the connection is kept', async () => {
    expect(await redisHealthy()).toBe(true)
    fake.slow(70)
    const r = await timed(() => tryLock('keeper@arc', 'me', 30_000))
    expect(r.value).toBe(true)
    expect(r.ms).toBeGreaterThanOrEqual(60)
    expect(fake.open()).toBe(1)
  })
})
