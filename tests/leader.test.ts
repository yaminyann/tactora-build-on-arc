/**
 * Leader election with a fake clock and a fake lock store that behaves like the Redis locks (set if absent with an expiry,
 * renew and release only by the owner). Each worker has its own link to the store, which the test can cut, slow down or hang.
 */
import { describe, expect, test } from 'bun:test'
import { LeaderElection, leaseMargin, type Clock, type ElectionDeps } from '../server/leader'

const TTL = 30_000
const LEASE = TTL - leaseMargin(TTL)
const STEP = TTL / 3

const flush = async () => {
  for (let i = 0; i < 25; i++) await Promise.resolve()
}

class FakeClock implements Clock {
  t = 1_000_000
  private seq = 0
  private timers = new Map<number, { at: number; every?: number; fn: () => void }>()
  now = () => this.t
  setTimeout = (fn: () => void, ms: number) => {
    const id = ++this.seq
    this.timers.set(id, { at: this.t + ms, fn })
    return id
  }
  setInterval = (fn: () => void, ms: number) => {
    const id = ++this.seq
    this.timers.set(id, { at: this.t + ms, every: ms, fn })
    return id
  }
  clearTimeout = (id: unknown) => void this.timers.delete(id as number)
  clearInterval = (id: unknown) => void this.timers.delete(id as number)
  get pending() {
    return this.timers.size
  }
  /** Moves time forward, running every timer on the way in order, letting promises settle after each. */
  async advance(ms: number, each?: () => void): Promise<void> {
    const end = this.t + ms
    for (;;) {
      let next: number | null = null
      for (const [id, tm] of this.timers) if (next === null || tm.at < this.timers.get(next)!.at || (tm.at === this.timers.get(next)!.at && id < next)) next = id
      if (next === null || this.timers.get(next)!.at > end) break
      const tm = this.timers.get(next)!
      this.t = tm.at
      if (tm.every) tm.at += tm.every
      else this.timers.delete(next)
      tm.fn()
      await flush()
      each?.()
    }
    this.t = end
    await flush()
    each?.()
  }
}

class Store {
  locks = new Map<string, { owner: string; expires: number }>()
  constructor(private clock: FakeClock) {}
  private live(name: string) {
    const l = this.locks.get(name)
    return l && l.expires > this.clock.t ? l : undefined
  }
  tryLock(name: string, owner: string, ttl: number) {
    if (this.live(name)) return false
    this.locks.set(name, { owner, expires: this.clock.t + ttl })
    return true
  }
  renewLock(name: string, owner: string, ttl: number) {
    const l = this.live(name)
    if (!l || l.owner !== owner) return false
    l.expires = this.clock.t + ttl
    return true
  }
  releaseLock(name: string, owner: string) {
    if (this.live(name)?.owner === owner) this.locks.delete(name)
  }
  holder(name: string) {
    return this.live(name)?.owner ?? null
  }
}

/** One worker: its election, its link to the store, and what it was told. */
function worker(clock: FakeClock, store: Store, name = 'keeper@arc') {
  const link = { down: false, hang: false, fail: false, delay: 0, calls: 0 }
  const events: boolean[] = []
  const logs: string[] = []
  const call = async <T>(run: () => T): Promise<T> => {
    link.calls += 1
    if (link.hang) return new Promise<T>(() => undefined)
    if (link.fail) throw new Error('connection reset')
    const result = run()
    if (link.delay > 0) await new Promise<void>((r) => clock.setTimeout(r, link.delay))
    return result
  }
  const deps: Partial<ElectionDeps> = {
    configured: () => true,
    reachable: async () => !link.down,
    tryLock: (n, o, t) => call(() => store.tryLock(n, o, t)),
    renewLock: (n, o, t) => call(() => store.renewLock(n, o, t)),
    releaseLock: async (n, o) => void (await call(() => store.releaseLock(n, o))),
    clock,
    log: (l) => logs.push(l),
  }
  const election = new LeaderElection(name, (l) => events.push(l), TTL, deps)
  return { election, link, events, logs }
}

describe('leader election: the basics', () => {
  test('the first worker takes the lock and keeps it by renewing every third of the TTL', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    expect(a.election.isLeader).toBe(true)
    expect(a.events).toEqual([true])
    expect(store.holder('keeper@arc')).toBe(a.election.id)
    const first = store.locks.get('keeper@arc')!.expires
    await clock.advance(STEP)
    expect(store.locks.get('keeper@arc')!.expires).toBeGreaterThan(first)
    await clock.advance(5 * TTL)
    expect(a.election.isLeader).toBe(true)
    expect(a.events).toEqual([true])
  })

  test('a second worker stays a standby while the first lives, and takes over at once when it gives the lock back', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    const b = worker(clock, store)
    a.election.start()
    await flush()
    b.election.start()
    await clock.advance(3 * TTL)
    expect([a.election.isLeader, b.election.isLeader]).toEqual([true, false])
    await a.election.stop()
    expect(a.events).toEqual([true, false])
    expect(store.holder('keeper@arc')).toBeNull()
    await clock.advance(STEP)
    expect(b.election.isLeader).toBe(true)
  })

  test('a leader that dies without giving the lock back is replaced within the TTL', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    const b = worker(clock, store)
    a.election.start()
    await flush()
    b.election.start()
    await clock.advance(STEP)
    // A crashes: its timers stop and it never releases anything.
    a.link.hang = true
    a.link.down = true
    const diedAt = clock.t
    let tookOverAt = 0
    await clock.advance(2 * TTL, () => {
      if (!tookOverAt && b.election.isLeader) tookOverAt = clock.t
    })
    expect(tookOverAt).toBeGreaterThan(0)
    expect(tookOverAt - diedAt).toBeLessThanOrEqual(TTL + STEP)
  })

  test('workers on different names never compete', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store, 'keeper@arc')
    const b = worker(clock, store, 'keeper@arc-testnet')
    a.election.start()
    b.election.start()
    await flush()
    expect([a.election.isLeader, b.election.isLeader]).toEqual([true, true])
  })

  test('a leader whose lock was taken stands down on the next round, and does not try to renew it again', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    store.locks.set('keeper@arc', { owner: 'someone-else', expires: clock.t + TTL })
    await clock.advance(STEP)
    expect(a.election.isLeader).toBe(false)
    expect(a.events).toEqual([true, false])
    expect(store.holder('keeper@arc')).toBe('someone-else')
  })

  test('yielding hands the lock back and ends the leadership once; yielding a standby does nothing', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    const b = worker(clock, store)
    a.election.start()
    await flush()
    b.election.start()
    await flush()
    await b.election.yieldNow()
    expect(b.events).toEqual([])
    await a.election.yieldNow()
    expect(a.events).toEqual([true, false])
    expect(store.holder('keeper@arc')).toBeNull()
    await a.election.yieldNow()
    expect(a.events).toEqual([true, false])
  })

  test('yielding with a Redis that does not answer ends the work at once and does not wait for the release for ever', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    a.link.hang = true
    let done = false
    void a.election.yieldNow().then(() => (done = true))
    await flush()
    expect(a.events).toEqual([true, false])
    expect(done).toBe(false)
    await clock.advance(STEP)
    expect(done).toBe(true)
  })

  test('stop ends the timers: nothing runs after it', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    await a.election.stop()
    expect(clock.pending).toBe(0)
    const calls = a.link.calls
    await clock.advance(3 * TTL)
    expect(a.link.calls).toBe(calls)
  })

  test('start twice runs one loop', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    a.election.start()
    await flush()
    expect(a.link.calls).toBe(1)
  })

  test('without Redis configured every worker is its own leader and nothing is asked of Redis', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    const b = new LeaderElection('keeper@arc', () => undefined, TTL, { configured: () => false, clock, log: () => undefined, tryLock: async () => true, renewLock: async () => true, releaseLock: async () => undefined })
    a.election.start()
    b.start()
    await flush()
    expect(b.isLeader).toBe(true)
    await clock.advance(10 * TTL)
    expect(b.isLeader).toBe(true)
  })
})

describe('leader election: the lease', () => {
  test('a leader that cannot reach Redis stands down when its lease ends, before the lock can expire', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    await clock.advance(STEP)
    const lastConfirmed = clock.t
    a.link.down = true
    let stoodDownAt = 0
    await clock.advance(2 * TTL, () => {
      if (!stoodDownAt && !a.election.isLeader) stoodDownAt = clock.t
    })
    expect(stoodDownAt).toBe(lastConfirmed + LEASE)
    expect(stoodDownAt).toBeLessThan(store.locks.get('keeper@arc')!.expires)
    expect(a.logs.join(' ')).toContain('lease ran out')
    expect(a.events).toEqual([true, false])
  })

  test('a leader waiting on a Redis that never answers stands down on its lease, and its next round is not stuck for ever', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    await clock.advance(STEP)
    const lastConfirmed = clock.t
    a.link.hang = true
    let stoodDownAt = 0
    await clock.advance(TTL, () => {
      if (!stoodDownAt && !a.election.isLeader) stoodDownAt = clock.t
    })
    expect(stoodDownAt).toBe(lastConfirmed + LEASE)
    // Redis answers again: the key was never lost, so the worker renews it and leads again.
    a.link.hang = false
    store.locks.get('keeper@arc')!.expires = clock.t + 10_000
    await clock.advance(3 * STEP)
    expect(a.election.isLeader).toBe(true)
  })

  test('the lease runs from when the request was sent, not from when the reply came', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    a.link.delay = 8_000
    await clock.advance(STEP)
    // The renew was sent at t0 + STEP and answered 8 s later.
    const sentAt = clock.t - 8_000 + 8_000
    a.link.down = true
    let stoodDownAt = 0
    await clock.advance(2 * TTL, () => {
      if (!stoodDownAt && !a.election.isLeader) stoodDownAt = clock.t
    })
    // Confirmed by a request sent 8 s before the reply was seen, so the lease ended 8 s earlier than a count from the reply would say.
    expect(stoodDownAt).toBeLessThanOrEqual(sentAt + LEASE)
    expect(stoodDownAt).toBeLessThan(store.locks.get('keeper@arc')!.expires)
  })

  test('a leader that stood down on its lease while the key is still its own takes it back at the next round, without a gap', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    await clock.advance(STEP)
    a.link.down = true
    await clock.advance(LEASE + 1)
    expect(a.election.isLeader).toBe(false)
    expect(store.holder('keeper@arc')).toBe(a.election.id)
    a.link.down = false
    await clock.advance(STEP)
    expect(a.election.isLeader).toBe(true)
    expect(a.events).toEqual([true, false, true])
  })

  test('one failed round (an error from Redis) is logged and does not end the leadership', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    a.link.fail = true
    await clock.advance(STEP)
    expect(a.election.isLeader).toBe(true)
    expect(a.logs.some((l) => l.includes('election round failed: connection reset'))).toBe(true)
    a.link.fail = false
    await clock.advance(STEP)
    expect(a.election.isLeader).toBe(true)
    expect(a.events).toEqual([true])
  })

  test('errors for longer than the lease do end it', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    a.election.start()
    await flush()
    a.link.fail = true
    await clock.advance(TTL)
    expect(a.election.isLeader).toBe(false)
  })

  test('a lock request that was cut short but did take the lock is renewed, not asked for again, at the next round', async () => {
    const clock = new FakeClock()
    const store = new Store(clock)
    const a = worker(clock, store)
    // The first request reaches Redis and takes the lock, but the reply never comes.
    a.link.delay = 10 * TTL
    a.election.start()
    await clock.advance(STEP + 1)
    expect(store.holder('keeper@arc')).toBe(a.election.id)
    expect(a.election.isLeader).toBe(false)
    a.link.delay = 0
    // The round at 2 x STEP is still cut short by the slow request of the one before it; the one after that gets through.
    await clock.advance(2 * STEP)
    expect(a.election.isLeader).toBe(true)
    // It renewed (it did not ask for a lock the key already carried under its name) and led from the first answer it got.
    expect(a.events).toEqual([true])
  })
})

describe('leader election: never two leaders', () => {
  /** A small seeded generator, so a failing run can be repeated. */
  const rng = (seed: number) => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0
    return seed / 2 ** 32
  }

  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    test(`three workers, random cuts, slow and hung links for 40 minutes (seed ${seed})`, async () => {
      const clock = new FakeClock()
      const store = new Store(clock)
      const rand = rng(seed)
      const ws = [worker(clock, store), worker(clock, store), worker(clock, store)]
      for (const w of ws) w.election.start()
      let overlap = 0
      let firstOverlap: unknown = null
      let leaderTime = 0
      let observed = 0
      const check = () => {
        observed += 1
        const leaders = ws.filter((w) => w.election.isLeader).length
        if (leaders > 1) {
          overlap += 1
          firstOverlap ??= { at: clock.t - 1_000_000, holder: store.holder('keeper@arc'), workers: ws.map((w) => ({ id: w.election.id, leader: w.election.isLeader, link: { ...w.link }, events: w.events.length })) }
        }
        if (leaders === 1) leaderTime += 1
      }
      // Every 4 s of simulated time something about one worker's link changes at random.
      for (let i = 0; i < (40 * 60_000) / 4_000; i++) {
        const w = ws[Math.floor(rand() * ws.length)]
        const roll = rand()
        w.link.down = roll < 0.25
        w.link.hang = roll >= 0.25 && roll < 0.35
        w.link.fail = roll >= 0.35 && roll < 0.45
        w.link.delay = roll >= 0.45 && roll < 0.6 ? Math.floor(rand() * 9_000) : 0
        if (rand() < 0.04) void w.election.yieldNow()
        await clock.advance(4_000, check)
      }
      expect(firstOverlap).toBeNull()
      expect(overlap).toBe(0)
      // Cuts are short and random: most of the time somebody leads.
      expect(leaderTime / observed).toBeGreaterThan(0.5)
    })
  }
})
