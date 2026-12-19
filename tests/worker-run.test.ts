import { describe, expect, test } from 'bun:test'
import { healthResponse, makeItemClaims, run, safe, StallStrikes, stalledReason, stallLimitMs, type ElectionLike, type RunDeps, type Runnable, type Spec } from '../server/worker-run'

/** An election the test controls: nothing happens until the test says who the leader is. */
class FakeElection implements ElectionLike {
  leader = false
  started = false
  stopped = 0
  yielded = 0
  constructor(readonly onChange: (leader: boolean) => void) {}
  get isLeader() {
    return this.leader
  }
  start() {
    this.started = true
  }
  async stop() {
    this.stopped += 1
    if (this.leader) this.set(false)
  }
  async yieldNow() {
    this.yielded += 1
    if (this.leader) this.set(false)
  }
  set(leader: boolean) {
    if (this.leader === leader) return
    this.leader = leader
    this.onChange(leader)
  }
}

interface Rig {
  election: FakeElection
  worker: Awaited<ReturnType<typeof run>>
  starts: () => number
  stops: () => number
  beats: Array<{ name: string; leader: boolean; paused: boolean; status: Record<string, unknown> }>
  timers: Array<{ ms: number; fire: () => void; cancelled: boolean }>
  logs: string[]
  setPaused: (v: boolean) => void
  push: (c: string | null) => void
  popped: () => number
  /** What the next start() does. */
  next: { value: 'ok' | 'null' | 'throw' | Promise<Runnable | null>; status: Record<string, unknown>; stopThrows: boolean }
  settle: () => Promise<void>
}

const settle = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

async function rig(over: Partial<RunDeps> = {}): Promise<Rig> {
  let startCount = 0
  let stopCount = 0
  let flag = false
  let queue: Array<string | null> = []
  let popCount = 0
  const beats: Rig['beats'] = []
  const timers: Rig['timers'] = []
  const logs: string[] = []
  const next: Rig['next'] = { value: 'ok', status: { running: true }, stopThrows: false }
  const spec: Spec = {
    name: 'keeper@arc-testnet',
    status: () => next.status,
    start: async () => {
      startCount += 1
      if (next.value instanceof Promise) return next.value
      if (next.value === 'throw') throw new Error('rpc https://user:pass@rpc.example/key failed with 0x' + 'ab'.repeat(32))
      if (next.value === 'null') return null
      return {
        stop: () => {
          stopCount += 1
          if (next.stopThrows) throw new Error('stop blew up')
        },
      }
    },
  }
  let election!: FakeElection
  const worker = await run(spec, {
    autoTimers: false,
    retryBaseMs: 1_000,
    retryMaxMs: 8_000,
    rand: () => 0,
    election: (_name, onChange) => (election = new FakeElection(onChange)),
    publishHeartbeat: async (name, hb) => {
      beats.push({ name, ...hb })
    },
    isPaused: async () => flag,
    popCommand: async () => {
      popCount += 1
      return (queue.shift() ?? null) as never
    },
    schedule: (fn, ms) => {
      const t = { ms, fire: fn, cancelled: false }
      timers.push(t)
      return () => {
        t.cancelled = true
      }
    },
    log: { log: (m: string) => logs.push(m), warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) } as never,
    ...over,
  })
  await settle()
  return {
    election,
    worker,
    starts: () => startCount,
    stops: () => stopCount,
    beats,
    timers,
    logs,
    setPaused: (v) => {
      flag = v
    },
    push: (c) => queue.push(c),
    popped: () => popCount,
    next,
    settle,
  }
}

const last = <T,>(a: T[]): T => a[a.length - 1] as T
const live = (r: Rig) => r.timers.filter((t) => !t.cancelled)

describe('worker: leadership starts and stops the work', () => {
  test('a standby does not start anything; the election is started', async () => {
    const r = await rig()
    expect(r.election.started).toBe(true)
    expect(r.starts()).toBe(0)
    expect(r.worker.health()).toMatchObject({ leader: false, running: false })
  })

  test('becoming leader starts the work once, losing leadership stops it', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    expect(r.starts()).toBe(1)
    expect(r.worker.health()).toMatchObject({ leader: true, running: true, startError: null, startAttempts: 0 })
    r.election.set(false)
    expect(r.stops()).toBe(1)
    expect(r.worker.health()).toMatchObject({ leader: false, running: false })
  })

  test('a second leadership call while a start is in flight does not start it twice', async () => {
    const r = await rig()
    let release!: (h: Runnable) => void
    r.next.value = new Promise<Runnable | null>((res) => {
      release = res
    })
    r.election.set(true)
    r.election.set(false)
    r.election.set(true)
    await r.settle()
    release({ stop: () => undefined })
    await r.settle()
    expect(r.starts()).toBe(1)
    expect(r.worker.health().running).toBe(true)
  })

  test('a start that finishes after leadership was lost is stopped at once, not left running on a standby', async () => {
    const r = await rig()
    let release!: (h: Runnable) => void
    let stopped = 0
    r.next.value = new Promise<Runnable | null>((res) => {
      release = res
    })
    r.election.set(true)
    await r.settle()
    r.election.set(false)
    release({ stop: () => void (stopped += 1) })
    await r.settle()
    expect(stopped).toBe(1)
    expect(r.worker.health()).toMatchObject({ leader: false, running: false, startAttempts: 0 })
    expect(r.timers).toHaveLength(0)
  })

  test('a start that finishes after a pause or a shutdown is stopped at once too', async () => {
    const r = await rig()
    let release!: (h: Runnable) => void
    let stopped = 0
    r.next.value = new Promise<Runnable | null>((res) => {
      release = res
    })
    r.election.set(true)
    await r.settle()
    r.setPaused(true)
    await r.worker.pollNow()
    // The pause gave the lock up; the election has it back, still paused.
    r.election.set(true)
    release({ stop: () => void (stopped += 1) })
    await r.settle()
    expect(stopped).toBe(1)
    expect(r.worker.health().running).toBe(false)
  })

  test('a stop that throws is logged and the handle is dropped', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    r.next.stopThrows = true
    r.election.set(false)
    expect(r.logs.some((l) => l.includes('stop failed: stop blew up'))).toBe(true)
    expect(r.worker.health().running).toBe(false)
  })
})

describe('worker: a start that fails is retried with a growing pause', () => {
  test('not configured: the reason comes from the status and the pause doubles up to the cap', async () => {
    const r = await rig()
    r.next.value = 'null'
    r.next.status = { running: false, lastError: 'Keeper private key is missing' }
    r.election.set(true)
    await r.settle()
    expect(r.worker.health()).toMatchObject({ running: false, startError: 'Keeper private key is missing', startAttempts: 1 })
    const waits: number[] = [live(r)[0].ms]
    for (let i = 0; i < 5; i++) {
      live(r)[0].fire()
      await r.settle()
      waits.push(last(live(r)).ms)
    }
    expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 8_000, 8_000])
    expect(r.starts()).toBe(6)
    expect(r.worker.health().startAttempts).toBe(6)
  })

  test('the first note is the reason when there is no lastError, and "did not start" when there is neither', async () => {
    const r = await rig()
    r.next.value = 'null'
    r.next.status = { running: false, lastError: null, notes: ['Orders contract address is not configured'] }
    r.election.set(true)
    await r.settle()
    expect(r.worker.health().startError).toBe('Orders contract address is not configured')
    r.next.status = { running: false }
    live(r)[0].fire()
    await r.settle()
    expect(r.worker.health().startError).toBe('did not start')
  })

  test('a throw is caught, its text is stripped of urls and keys, and the retry is scheduled', async () => {
    const r = await rig()
    r.next.value = 'throw'
    r.election.set(true)
    await r.settle()
    const err = String(r.worker.health().startError)
    expect(err).toContain('[url]')
    expect(err).not.toContain('user:pass')
    expect(err).not.toContain('ab'.repeat(32))
    expect(live(r)).toHaveLength(1)
    expect(r.logs.some((l) => l.includes('start failed'))).toBe(true)
  })

  test('a start that works after failures clears the error and the counter and schedules nothing more', async () => {
    const r = await rig()
    r.next.value = 'throw'
    r.election.set(true)
    await r.settle()
    r.next.value = 'ok'
    live(r)[0].fire()
    await r.settle()
    expect(r.worker.health()).toMatchObject({ running: true, startError: null, startAttempts: 0 })
    expect(live(r)).toHaveLength(0)
  })

  test('no retry is scheduled when leadership was lost during the start', async () => {
    const r = await rig()
    let release!: (h: Runnable | null) => void
    r.next.value = new Promise<Runnable | null>((res) => {
      release = res
    })
    r.election.set(true)
    await r.settle()
    r.election.set(false)
    release(null)
    await r.settle()
    expect(r.timers).toHaveLength(0)
  })

  test('losing leadership cancels a pending retry and resets the counter', async () => {
    const r = await rig()
    r.next.value = 'null'
    r.election.set(true)
    await r.settle()
    expect(live(r)).toHaveLength(1)
    r.election.set(false)
    expect(live(r)).toHaveLength(0)
    expect(r.worker.health().startAttempts).toBe(0)
  })
})

describe('worker: pause, resume and restart from the admin page', () => {
  test('a pause stops the work and gives the lock up; the retry is not scheduled while paused', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    r.setPaused(true)
    await r.worker.pollNow()
    expect(r.stops()).toBe(1)
    expect(r.election.yielded).toBe(1)
    expect(r.worker.health()).toMatchObject({ paused: true, running: false })
    // The election wins the free lock back at its next round; the paused worker must still not start.
    r.election.set(true)
    await r.settle()
    expect(r.starts()).toBe(1)
    expect(r.timers).toHaveLength(0)
  })

  test('a resume while this worker is leader again starts the work at once', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    r.setPaused(true)
    await r.worker.pollNow()
    r.election.set(true)
    await r.settle()
    r.setPaused(false)
    await r.worker.pollNow()
    await r.settle()
    expect(r.starts()).toBe(2)
    expect(r.worker.health()).toMatchObject({ paused: false, running: true })
  })

  test('a resume on a standby starts nothing, and the next leadership does', async () => {
    const r = await rig()
    r.setPaused(true)
    await r.worker.pollNow()
    r.setPaused(false)
    await r.worker.pollNow()
    expect(r.starts()).toBe(0)
    r.election.set(true)
    await r.settle()
    expect(r.starts()).toBe(1)
  })

  test('a paused worker does not read commands', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    r.setPaused(true)
    await r.worker.pollNow()
    // The pause gave the lock up; the election has it back, still paused.
    r.election.set(true)
    r.push('restart')
    await r.worker.pollNow()
    await r.worker.pollNow()
    expect(r.popped()).toBe(0)
    expect(r.starts()).toBe(1)
  })

  test('only the leader reads commands', async () => {
    const r = await rig()
    r.push('restart')
    await r.worker.pollNow()
    expect(r.popped()).toBe(0)
    expect(r.starts()).toBe(0)
  })

  test('restart stops the running work and starts it again', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    r.push('restart')
    await r.worker.pollNow()
    expect(r.stops()).toBe(1)
    expect(r.starts()).toBe(2)
    expect(r.worker.health().running).toBe(true)
    expect(r.logs.some((l) => l.includes('restart requested'))).toBe(true)
  })

  test('a restart also clears the retry counter', async () => {
    const r = await rig()
    r.next.value = 'null'
    r.election.set(true)
    await r.settle()
    live(r)[0].fire()
    await r.settle()
    expect(r.worker.health().startAttempts).toBe(2)
    r.next.value = 'ok'
    r.push('restart')
    await r.worker.pollNow()
    expect(r.worker.health()).toMatchObject({ running: true, startAttempts: 0 })
    expect(live(r)).toHaveLength(0)
  })

  test('commands other than restart and an empty queue do nothing', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    r.push('pause')
    r.push(null)
    await r.worker.pollNow()
    await r.worker.pollNow()
    expect(r.starts()).toBe(1)
    expect(r.stops()).toBe(0)
  })

  test('a flag read that fails rejects the poll but leaves the worker as it was', async () => {
    const r = await rig({
      isPaused: async () => {
        throw new Error('redis down')
      },
    })
    r.election.set(true)
    await r.settle()
    await expect(r.worker.pollNow()).rejects.toThrow('redis down')
    expect(r.worker.health()).toMatchObject({ paused: false, running: true })
  })
})

describe('worker: heartbeat', () => {
  test('the leader with a live handle reports running; the status fields ride along', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    await r.worker.heartbeatNow()
    const hb = last(r.beats)
    expect(hb.name).toBe('keeper@arc-testnet')
    expect(hb).toMatchObject({ leader: true, paused: false, status: { running: true, startError: null, startAttempts: 0 } })
  })

  test('a standby never reports running, even when the status object says so', async () => {
    const r = await rig()
    await r.worker.heartbeatNow()
    expect(last(r.beats)).toMatchObject({ leader: false, status: { running: false } })
  })

  test('a leader whose start failed reports the reason and the attempt count', async () => {
    const r = await rig()
    r.next.value = 'null'
    r.next.status = { running: true, lastError: 'no key' }
    r.election.set(true)
    await r.settle()
    await r.worker.heartbeatNow()
    expect(last(r.beats)).toMatchObject({ leader: true, status: { running: false, startError: 'no key', startAttempts: 1 } })
  })

  test('a paused worker says so', async () => {
    const r = await rig()
    r.setPaused(true)
    await r.worker.pollNow()
    await r.worker.heartbeatNow()
    expect(last(r.beats)).toMatchObject({ paused: true })
  })

  test('the time of the last published heartbeat moves; a failed publish leaves it', async () => {
    let fail = false
    const r = await rig({
      publishHeartbeat: async () => {
        if (fail) throw new Error('redis down')
      },
    })
    const first = r.worker.heartbeatAt()
    await new Promise((res) => setTimeout(res, 5))
    await r.worker.heartbeatNow()
    expect(r.worker.heartbeatAt()).toBeGreaterThan(first)
    const after = r.worker.heartbeatAt()
    fail = true
    await new Promise((res) => setTimeout(res, 5))
    await expect(r.worker.heartbeatNow()).rejects.toThrow('redis down')
    expect(r.worker.heartbeatAt()).toBe(after)
  })
})

describe('worker: timers and shutdown', () => {
  test('with timers on, heartbeats and polls run by themselves and a failing publish is swallowed', async () => {
    let beats = 0
    let polls = 0
    const r = await rig({
      autoTimers: true,
      heartbeatMs: 5,
      pollMs: 5,
      publishHeartbeat: async () => {
        beats += 1
        throw new Error('redis down')
      },
      isPaused: async () => {
        polls += 1
        return false
      },
    })
    await new Promise((res) => setTimeout(res, 60))
    expect(beats).toBeGreaterThan(2)
    expect(polls).toBeGreaterThan(2)
    await r.worker.shutdown()
    const at = beats
    await new Promise((res) => setTimeout(res, 30))
    expect(beats).toBe(at)
  })

  test('shutdown stops the work, cancels a pending retry, hands the election back and blocks a later start', async () => {
    const r = await rig()
    r.election.set(true)
    await r.settle()
    await r.worker.shutdown()
    expect(r.stops()).toBe(1)
    expect(r.election.stopped).toBe(1)
    r.election.set(true)
    await r.settle()
    expect(r.starts()).toBe(1)

    const q = await rig()
    q.next.value = 'null'
    q.election.set(true)
    await q.settle()
    expect(live(q)).toHaveLength(1)
    await q.worker.shutdown()
    expect(live(q)).toHaveLength(0)
  })

  test('a failing election stop does not stop the shutdown', async () => {
    const r = await rig()
    r.election.stop = async () => {
      throw new Error('redis down')
    }
    await expect(r.worker.shutdown()).resolves.toBeUndefined()
  })

  test('with the real election and no Redis the worker is its own leader and starts by itself', async () => {
    if (process.env.REDIS_URL) return
    let started = 0
    const w = await run(
      { name: 'keeper@test', status: () => ({ running: true }), start: () => (started++, { stop: () => undefined }) },
      { autoTimers: false, publishHeartbeat: async () => undefined, isPaused: async () => false, popCommand: async () => null, log: { log: () => undefined, warn: () => undefined, error: () => undefined } },
    )
    await settle()
    expect(started).toBe(1)
    expect(w.health()).toMatchObject({ leader: true, running: true })
    await w.shutdown()
  })
})

describe('worker: stalled()', () => {
  const LIMIT = 180_000
  const NOW = 10_000_000
  test('a keeper or indexer that is not running (a standby, paused, switched off, waiting for settings) is never stalled', () => {
    expect(stalledReason('keeper', { running: false, tickStartedAt: 1, lastTick: 1 }, NOW, LIMIT, 1)).toBeNull()
    expect(stalledReason('indexer', { running: false, lastTick: 1 }, NOW, LIMIT, 1)).toBeNull()
  })
  test('a tick that has been running longer than the limit is stalled', () => {
    expect(stalledReason('keeper', { running: true, tickStartedAt: NOW - LIMIT - 1_000, lastTick: NOW - 10_000 }, NOW, LIMIT, 0)).toBe('a keeper tick has been running for 181 s')
  })
  test('no finished tick for longer than the limit is stalled', () => {
    expect(stalledReason('keeper', { running: true, tickStartedAt: null, lastTick: NOW - LIMIT - 2_000 }, NOW, LIMIT, 0)).toBe('no keeper tick finished for 182 s')
  })
  test('before the first tick the start time of the process counts', () => {
    expect(stalledReason('keeper', { running: true, tickStartedAt: null, lastTick: null }, NOW, LIMIT, NOW - 60_000)).toBeNull()
    expect(stalledReason('keeper', { running: true, tickStartedAt: null, lastTick: null }, NOW, LIMIT, NOW - LIMIT - 5_000)).toContain('no keeper tick finished')
  })
  test('exactly at the limit is not yet stalled, and a recent tick is fine', () => {
    expect(stalledReason('keeper', { running: true, tickStartedAt: NOW - LIMIT, lastTick: NOW - LIMIT }, NOW, LIMIT, 0)).toBeNull()
    expect(stalledReason('keeper', { running: true, tickStartedAt: NOW - 5_000, lastTick: NOW - 30_000 }, NOW, LIMIT, 0)).toBeNull()
  })
  test('an indexer that has not moved for longer than the limit is stalled; one that moved lately, or is not running, is not', () => {
    expect(stalledReason('indexer', { running: true, lastTick: NOW - LIMIT - 4_000, startedAt: NOW - 10 * LIMIT }, NOW, LIMIT, 0)).toBe('the indexer has not moved for 184 s')
    expect(stalledReason('indexer', { running: true, lastTick: NOW - 30_000, startedAt: NOW - 10 * LIMIT }, NOW, LIMIT, 0)).toBeNull()
    expect(stalledReason('indexer', { running: false, lastTick: NOW - 10 * LIMIT }, NOW, LIMIT, 0)).toBeNull()
    expect(stalledReason('somebody-else', { running: true, lastTick: 1 }, NOW, LIMIT, 0)).toBeNull()
  })
  test('a worker that has only just started its work is not stalled by a tick from before, or by a process that has been up for hours', () => {
    // A resume after a long pause: the last tick is from before the pause.
    expect(stalledReason('keeper', { running: true, tickStartedAt: null, lastTick: NOW - 20 * LIMIT, startedAt: NOW - 5_000 }, NOW, LIMIT, 0)).toBeNull()
    // A standby elected hours after the process started, still on its first tick.
    expect(stalledReason('keeper', { running: true, tickStartedAt: null, lastTick: null, startedAt: NOW - 5_000 }, NOW, LIMIT, NOW - 20 * LIMIT)).toBeNull()
    expect(stalledReason('indexer', { running: true, lastTick: null, startedAt: NOW - 5_000 }, NOW, LIMIT, NOW - 20 * LIMIT)).toBeNull()
    // The same worker is stalled once the limit passes from its own start.
    expect(stalledReason('keeper', { running: true, tickStartedAt: null, lastTick: null, startedAt: NOW - LIMIT - 5_000 }, NOW, LIMIT, NOW - 20 * LIMIT)).toContain('no keeper tick finished for 185 s')
  })
  test('the limit is three minutes, never under one, and a bad value falls back', () => {
    expect(stallLimitMs({})).toBe(180_000)
    expect(stallLimitMs({ WORKER_STALL_MS: '5000' })).toBe(60_000)
    expect(stallLimitMs({ WORKER_STALL_MS: '240000' })).toBe(240_000)
    expect(stallLimitMs({ WORKER_STALL_MS: 'soon' })).toBe(180_000)
  })
  test('the process ends only after three stalled looks in a row; one good look resets the count', () => {
    const s = new StallStrikes(3)
    expect([s.observe('x'), s.observe('x'), s.observe(null), s.observe('x'), s.observe('x')]).toEqual([false, false, false, false, false])
    expect(s.observe('x')).toBe(true)
    expect(s.observe('x')).toBe(true)
    expect(s.observe(null)).toBe(false)
  })
})

describe('worker: item claims', () => {
  const calls = () => {
    const c: string[] = []
    return {
      c,
      deps: {
        tryLock: async (name: string, owner: string, ttl: number) => (c.push(`lock ${name} ${owner} ${ttl}`), !name.endsWith(':taken')),
        releaseLock: async (name: string, owner: string) => void c.push(`release ${name} ${owner}`),
      },
    }
  }
  test('with Redis answering the claim is the Redis lock, per network and item, for 90 s', async () => {
    const { c, deps } = calls()
    const claims = makeItemClaims('arc', 'host:1', { ...deps, configured: () => true, reachable: async () => true })
    expect(await claims.claimItem('order:7')).toBe(true)
    expect(await claims.claimItem('taken')).toBe(false)
    await claims.releaseItem('order:7')
    expect(c).toEqual(['lock item:arc:order:7 host:1 90000', 'lock item:arc:taken host:1 90000', 'release item:arc:order:7 host:1'])
  })
  test('with Redis configured but not answering this process claims in memory, once per item', async () => {
    const { c, deps } = calls()
    const claims = makeItemClaims('arc', 'host:1', { ...deps, configured: () => true, reachable: async () => false })
    expect(await claims.claimItem('order:7')).toBe(true)
    expect(await claims.claimItem('order:7')).toBe(false)
    expect(await claims.claimItem('order:8')).toBe(true)
    await claims.releaseItem('order:7')
    expect(await claims.claimItem('order:7')).toBe(true)
    // The release still goes to Redis, in case the claim was taken while it was up.
    expect(c).toEqual(['release item:arc:order:7 host:1'])
  })
  test('without Redis nothing goes to Redis', async () => {
    const { c, deps } = calls()
    const claims = makeItemClaims('arc-testnet', 'host:1', { ...deps, configured: () => false })
    expect(await claims.claimItem('x')).toBe(true)
    expect(await claims.claimItem('x')).toBe(false)
    await claims.releaseItem('x')
    expect(await claims.claimItem('x')).toBe(true)
    expect(c).toEqual([])
  })
})

describe('worker: /healthz', () => {
  const get = (path: string, over: { health?: Record<string, unknown>; stalled?: string | null; redisConfigured?: boolean; redisOk?: boolean } = {}) =>
    healthResponse(new Request(`http://worker${path}`), {
      worker: { health: () => over.health ?? { component: 'keeper@arc', leader: true, paused: false, running: true, startError: null } },
      stalled: () => over.stalled ?? null,
      uptimeSec: () => 42,
      redisConfigured: () => over.redisConfigured ?? true,
      redisHealthy: async () => over.redisOk ?? true,
    })
  const body = async (r: Response | Promise<Response>) => {
    const res = await r
    return { status: res.status, json: (await res.json()) as Record<string, unknown> }
  }

  test('any other path is a 404', async () => {
    const res = await get('/metrics')
    expect(res.status).toBe(404)
  })
  test('healthy: 200, ok, uptime and the worker view', async () => {
    const { status, json } = await body(get('/healthz'))
    expect(status).toBe(200)
    expect(json).toMatchObject({ ok: true, degraded: null, stalled: null, uptimeSec: 42, component: 'keeper@arc', running: true })
  })
  test('a stalled loop is a 503 with the reason, whatever Redis says', async () => {
    const { status, json } = await body(get('/healthz', { stalled: 'no keeper tick finished for 200 s' }))
    expect(status).toBe(503)
    expect(json).toMatchObject({ ok: false, reason: 'no keeper tick finished for 200 s', stalled: 'no keeper tick finished for 200 s' })
  })
  test('Redis that does not answer is a 503; without Redis configured it is not asked', async () => {
    const down = await body(get('/healthz', { redisOk: false }))
    expect(down.status).toBe(503)
    expect(down.json).toMatchObject({ ok: false, reason: 'redis does not answer' })
    const alone = await body(get('/healthz', { redisConfigured: false, redisOk: false }))
    expect(alone.status).toBe(200)
    expect(alone.json.ok).toBe(true)
  })
  test('a leader that is not running is degraded, not failed; the reason is the start error', async () => {
    const miss = await body(get('/healthz', { health: { leader: true, paused: false, running: false, startError: 'Keeper private key is missing' } }))
    expect(miss.status).toBe(200)
    expect(miss.json).toMatchObject({ ok: true, degraded: 'Keeper private key is missing' })
    const nothing = await body(get('/healthz', { health: { leader: true, paused: false, running: false, startError: null } }))
    expect(nothing.json.degraded).toBe('not running')
  })
  test('a standby and a paused worker are not degraded', async () => {
    const standby = await body(get('/healthz', { health: { leader: false, paused: false, running: false, startError: null } }))
    expect(standby.json.degraded).toBeNull()
    const paused = await body(get('/healthz', { health: { leader: true, paused: true, running: false, startError: null } }))
    expect(paused.json.degraded).toBeNull()
  })
})

describe('worker: safe()', () => {
  test('keeps an error to one short line without urls or keys, and says "unknown error" for a non-error', () => {
    expect(safe(new Error('failed https://rpc.example/abc?key=1 0x' + 'cd'.repeat(32)))).toBe('failed [url] [redacted]')
    expect(safe(new Error('x'.repeat(500))).length).toBe(200)
    expect(safe('boom')).toBe('unknown error')
  })
})
