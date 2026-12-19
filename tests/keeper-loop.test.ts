/**
 * The keeper's loop and its supervisor (`runKeeperLoop`) with a fake tick: pacing, failure counting, alerts, the event wake, stop,
 * and the restart after a crashed pass. Plus the wiring of `startKeeper` (network, role, shard) against a dead RPC port.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { generatePrivateKey } from 'viem/accounts'
import type { Address } from 'viem'
import { crashPauseMs, keeperStatus, runKeeperLoop, startKeeper, type Ctx, type KeeperHandle, type LoopDeps } from '../server/keeper'
import { Backoff, metrics } from '../server/scale'
import { resetRedis } from '../server/redis'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
/** Waits for a condition on the monotonic clock: setSystemTime freezes Date.now, which would end the wait at once. */
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = performance.now() + ms
  while (!cond()) {
    if (performance.now() > end) throw new Error('timed out waiting for the condition')
    await sleep(2)
  }
}

const ctxStub = (over: Partial<Pick<Ctx, 'openOrders' | 'openDcas' | 'backoff'>> = {}): Ctx => ({ openOrders: new Set<bigint>(), openDcas: new Set<bigint>(), backoff: new Backoff(1_000, 10_000), ...over }) as unknown as Ctx

function fakeAlerts() {
  const calls: Array<{ key: string; bad: boolean; message: string }> = []
  return {
    calls,
    set: async (key: string, bad: boolean, message: string) => {
      calls.push({ key, bad, message })
    },
    last: (key: string) => [...calls].reverse().find((c) => c.key === key),
  }
}

const KEEPER_WALLET = ('0x' + '11'.repeat(20)) as Address
const deps = (over: Partial<LoopDeps> = {}): LoopDeps => ({
  net: 'arc-testnet',
  keeperAddress: KEEPER_WALLET,
  interval: 5,
  minTickGap: 0,
  keepFeedsFresh: false,
  tick: async () => undefined,
  refreshFeeds: async () => undefined,
  crashPause: () => 5,
  alerts: fakeAlerts(),
  ...over,
})

const handles: KeeperHandle[] = []
const start = (ctx: Ctx, d: LoopDeps) => {
  const h = runKeeperLoop(ctx, d)
  handles.push(h)
  return h
}

beforeEach(() => {
  metrics.keeper.consecutiveTickErrors = 0
  metrics.keeper.balanceUsdc = 5
})
afterEach(async () => {
  setSystemTime()
  for (const h of handles.splice(0)) h.stop()
  // A tick still in flight would write to the shared status after the test ended.
  await until(() => keeperStatus().tickStartedAt === null, 5000).catch(() => undefined)
})

describe('keeper loop: pacing', () => {
  test('runs a tick, publishes the status, and runs again after the interval', async () => {
    let ticks = 0
    const ctx = ctxStub({ openOrders: new Set([1n, 2n]), openDcas: new Set([3n]) })
    const before = metrics.keeper.ticks
    start(ctx, deps({ tick: async () => void (ticks += 1) }))
    await until(() => ticks >= 3)
    const s = keeperStatus()
    expect(s.lastTick).toBeGreaterThan(0)
    expect(s.openOrders).toBe(2)
    expect(s.openDcas).toBe(1)
    expect(s.tickStartedAt === null || s.tickStartedAt > 0).toBe(true)
    expect(metrics.keeper.ticks).toBeGreaterThanOrEqual(before + 2)
    expect(metrics.keeper.openOrders).toBe(2)
  })

  test('the tick start time is set while a tick runs (the stall rule reads it) and cleared after', async () => {
    let during: number | null = null
    let done = false
    start(
      ctxStub(),
      deps({
        interval: 10_000,
        tick: async () => {
          during = keeperStatus().tickStartedAt
          done = true
        },
      }),
    )
    await until(() => done)
    expect(during).toBeGreaterThan(0)
    await until(() => keeperStatus().tickStartedAt === null)
  })

  test('two ticks are never closer than the minimum gap, even with a zero interval', async () => {
    const starts: number[] = []
    start(ctxStub(), deps({ interval: 0, minTickGap: 30, tick: async () => void starts.push(Date.now()) }))
    await sleep(170)
    expect(starts.length).toBeGreaterThanOrEqual(3)
    expect(starts.length).toBeLessThanOrEqual(7)
    for (let i = 1; i < starts.length; i++) expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(27)
  })

  test('a slow tick is not followed at once by a second one running over it', async () => {
    let running = 0
    let overlap = false
    let ticks = 0
    start(
      ctxStub(),
      deps({
        interval: 1,
        tick: async () => {
          running += 1
          if (running > 1) overlap = true
          ticks += 1
          await sleep(25)
          running -= 1
        },
      }),
    )
    await until(() => ticks >= 3)
    expect(overlap).toBe(false)
  })

  test('items that keep failing are listed for the admin page with their label', async () => {
    const backoff = new Backoff(1_000, 10_000)
    for (let i = 0; i < 3; i++) {
      backoff.fail('o7')
      backoff.fail('d2')
      backoff.fail('x9')
    }
    backoff.fail('o8')
    let ticks = 0
    start(ctxStub({ backoff }), deps({ interval: 10_000, tick: async () => void (ticks += 1) }))
    await until(() => ticks >= 1 && keeperStatus().attention.length === 3)
    const s = keeperStatus()
    expect(s.backedOff).toBe(4)
    expect(s.attention.map((a) => a.item).sort()).toEqual(['DCA plan #2', 'order #7', 'x9'])
    expect(s.attention.every((a) => a.fails === 3)).toBe(true)
  })
})

describe('keeper loop: a tick that fails', () => {
  test('is counted and the loop goes on; its text has no urls or keys; the next good tick clears the count', async () => {
    const alerts = fakeAlerts()
    let ticks = 0
    start(
      ctxStub(),
      deps({
        alerts,
        tick: async () => {
          ticks += 1
          if (ticks <= 3) throw new Error(`rpc https://user:secret@rpc.example/key failed with 0x${'ab'.repeat(32)}`)
        },
      }),
    )
    await until(() => ticks >= 3)
    await until(() => alerts.last('keeper:ticks')?.bad === true)
    expect(keeperStatus().lastError).toContain('[url]')
    expect(keeperStatus().lastError).not.toContain('secret')
    expect(alerts.last('keeper:ticks')?.message).toContain('3 in a row')
    await until(() => ticks >= 5)
    await until(() => alerts.last('keeper:ticks')?.bad === false)
    expect(metrics.keeper.consecutiveTickErrors).toBe(0)
    expect(keeperStatus().lastError).toBeNull()
  })

  test('two failures in a row do not raise the alert', async () => {
    const alerts = fakeAlerts()
    let ticks = 0
    start(
      ctxStub(),
      deps({
        alerts,
        interval: 10_000,
        tick: async () => {
          ticks += 1
          throw new Error('rpc down')
        },
      }),
    )
    await until(() => ticks >= 1)
    await until(() => alerts.calls.length > 0)
    expect(alerts.calls.filter((c) => c.key === 'keeper:ticks').every((c) => c.bad === false)).toBe(true)
  })
})

describe('keeper loop: the low-balance alert', () => {
  test('raised under the minimum, naming the wallet, and cleared when it is funded; an unknown balance is not low', async () => {
    const saved = process.env.KEEPER_MIN_BALANCE_USDC
    delete process.env.KEEPER_MIN_BALANCE_USDC
    try {
      const alerts = fakeAlerts()
      let ticks = 0
      metrics.keeper.balanceUsdc = 0.4
      start(ctxStub(), deps({ alerts, tick: async () => void (ticks += 1) }))
      await until(() => alerts.last('keeper:balance')?.bad === true)
      expect(alerts.last('keeper:balance')?.message).toContain(KEEPER_WALLET)
      expect(alerts.last('keeper:balance')?.message).toContain('minimum 1')
      metrics.keeper.balanceUsdc = 3
      await until(() => alerts.last('keeper:balance')?.bad === false)
      metrics.keeper.balanceUsdc = -1
      const seen = ticks
      await until(() => ticks > seen + 1)
      expect(alerts.last('keeper:balance')?.bad).toBe(false)
    } finally {
      if (saved === undefined) delete process.env.KEEPER_MIN_BALANCE_USDC
      else process.env.KEEPER_MIN_BALANCE_USDC = saved
    }
  })

  test('the minimum comes from KEEPER_MIN_BALANCE_USDC', async () => {
    const saved = process.env.KEEPER_MIN_BALANCE_USDC
    process.env.KEEPER_MIN_BALANCE_USDC = '10'
    try {
      const alerts = fakeAlerts()
      metrics.keeper.balanceUsdc = 5
      start(ctxStub(), deps({ alerts }))
      await until(() => alerts.last('keeper:balance')?.bad === true)
      expect(alerts.last('keeper:balance')?.message).toContain('minimum 10')
    } finally {
      if (saved === undefined) delete process.env.KEEPER_MIN_BALANCE_USDC
      else process.env.KEEPER_MIN_BALANCE_USDC = saved
    }
  })
})

describe('keeper loop: test feeds', () => {
  test('are refreshed once in ten minutes, only when asked for, and a failure is a note, not an error', async () => {
    let refreshed = 0
    let ticks = 0
    start(
      ctxStub(),
      deps({
        keepFeedsFresh: true,
        tick: async () => void (ticks += 1),
        refreshFeeds: async () => {
          refreshed += 1
          throw new Error('feed refresh failed at https://rpc.example/k')
        },
      }),
    )
    await until(() => ticks >= 4)
    expect(refreshed).toBe(1)
    const notes = keeperStatus().notes.filter((n) => n.startsWith('Test feed refresh'))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('[url]')
    expect(keeperStatus().lastError).toBeNull()
    expect(metrics.keeper.consecutiveTickErrors).toBe(0)
  })

  test('are not touched when the keeper is not told to keep them fresh', async () => {
    let refreshed = 0
    let ticks = 0
    start(ctxStub(), deps({ tick: async () => void (ticks += 1), refreshFeeds: async () => void (refreshed += 1) }))
    await until(() => ticks >= 3)
    expect(refreshed).toBe(0)
  })

  test('a second refresh failure replaces the note instead of adding another', async () => {
    let ticks = 0
    let n = 0
    start(
      ctxStub(),
      deps({
        keepFeedsFresh: true,
        tick: async () => {
          ticks += 1
          // Jump the clock past the ten-minute gap between refreshes.
          if (ticks === 2) setSystemTime(new Date(Date.now() + 11 * 60_000))
        },
        refreshFeeds: async () => {
          n += 1
          throw new Error(`failure number ${n}`)
        },
      }),
    )
    await until(() => n >= 2)
    const notes = keeperStatus().notes.filter((x) => x.startsWith('Test feed refresh'))
    expect(notes).toHaveLength(1)
    expect(notes[0]).toContain('failure number 2')
  })
})

describe('keeper loop: the event wake and stop', () => {
  test('a wake call ends the idle sleep at once; stop calls the watcher stop; a watcher that throws on stop is ignored', async () => {
    let ticks = 0
    let wake: () => void = () => undefined
    let unwatched = 0
    const h = start(
      ctxStub(),
      deps({
        interval: 10_000,
        tick: async () => void (ticks += 1),
        watch: (w) => {
          wake = w
          return () => {
            unwatched += 1
            throw new Error('socket already gone')
          }
        },
      }),
    )
    await until(() => ticks === 1)
    await sleep(40)
    expect(ticks).toBe(1)
    wake()
    await until(() => ticks === 2, 500)
    expect(() => h.stop()).not.toThrow()
    expect(unwatched).toBe(1)
  })

  test('the tick is told whether the keeper is still alive: yes while it runs, no once it was stopped', async () => {
    const ctx = ctxStub()
    const seen: boolean[] = []
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const h = start(
      ctx,
      deps({
        tick: async (c) => {
          seen.push(c.alive?.() ?? true)
          await gate
          seen.push(c.alive?.() ?? true)
        },
      }),
    )
    await until(() => seen.length === 1)
    h.stop()
    release()
    await until(() => seen.length === 2)
    expect(seen).toEqual([true, false])
  })

  test('a wake with no idle sleep running does nothing', async () => {
    let wake: () => void = () => undefined
    let ticks = 0
    start(ctxStub(), deps({ interval: 10_000, tick: async () => void (ticks += 1), watch: (w) => ((wake = w), null) }))
    wake()
    wake()
    await until(() => ticks >= 1)
    await sleep(30)
    expect(ticks).toBe(1)
  })

  test('stop during the idle sleep ends the loop at once and marks the keeper not running', async () => {
    let ticks = 0
    const h = start(ctxStub(), deps({ interval: 10_000, tick: async () => void (ticks += 1) }))
    await until(() => ticks === 1)
    await sleep(20)
    const clear = spyOn(globalThis, 'clearTimeout')
    try {
      h.stop()
      // The idle timer (up to a whole interval) is cancelled, so a stopped keeper holds nothing open.
      expect(clear).toHaveBeenCalledTimes(1)
    } finally {
      clear.mockRestore()
    }
    expect(keeperStatus().running).toBe(false)
    await sleep(60)
    expect(ticks).toBe(1)
  })

  test('stop during a running tick lets that tick finish and starts no other', async () => {
    let ticks = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const h = start(
      ctxStub(),
      deps({
        tick: async () => {
          ticks += 1
          await gate
        },
      }),
    )
    await until(() => ticks === 1)
    h.stop()
    release()
    await sleep(60)
    expect(ticks).toBe(1)
    expect(keeperStatus().tickStartedAt).toBeNull()
  })
})

describe('keeper loop: the saved state', () => {
  // The loop says it is alive on its first tick; keep the test output clean.
  let logSpy: ReturnType<typeof spyOn>
  beforeEach(() => void (logSpy = spyOn(console, 'log').mockImplementation(() => {})))
  afterEach(() => logSpy.mockRestore())

  test('the saved state is loaded once, before the first tick', async () => {
    const order: string[] = []
    let ticks = 0
    start(
      ctxStub(),
      deps({
        restore: async () => {
          order.push('restore')
          await sleep(15)
          order.push('restore done')
        },
        tick: async () => void (order.push('tick'), (ticks += 1)),
      }),
    )
    await until(() => ticks >= 3)
    expect(order.slice(0, 3)).toEqual(['restore', 'restore done', 'tick'])
    expect(order.filter((x) => x === 'restore')).toHaveLength(1)
  })

  test('a restore that fails is logged without secrets and the keeper reads everything: the loop still runs', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    let ticks = 0
    start(
      ctxStub(),
      deps({
        restore: async () => {
          throw new Error('redis down https://user:pw@redis.example/0')
        },
        tick: async () => void (ticks += 1),
      }),
    )
    await until(() => ticks >= 2)
    const said = warn.mock.calls.map((c) => String(c[0])).join(' ')
    warn.mockRestore()
    expect(said).toContain('could not load the saved state')
    expect(said).not.toContain('pw@')
  })

  test('the state is offered for saving after every tick, and a failing save is ignored', async () => {
    const calls: boolean[] = []
    let ticks = 0
    start(
      ctxStub(),
      deps({
        tick: async () => void (ticks += 1),
        persist: async (_ctx, force) => {
          calls.push(force)
          throw new Error('redis down')
        },
      }),
    )
    await until(() => calls.length >= 3)
    expect(calls.every((f) => f === false)).toBe(true)
    expect(keeperStatus().lastError).toBeNull()
    expect(ticks).toBeGreaterThanOrEqual(3)
  })

  test('stopping saves once more, forced, so the next leader starts from the freshest copy', async () => {
    const calls: boolean[] = []
    let ticks = 0
    const h = start(ctxStub(), deps({ tick: async () => void (ticks += 1), persist: async (_c, force) => void calls.push(force) }))
    await until(() => ticks >= 1)
    h.stop()
    await until(() => calls.includes(true))
    expect(calls.filter((f) => f)).toHaveLength(1)
  })

  test('a pass that crashes and starts again does not load the saved state a second time over what it has read', async () => {
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    let restores = 0
    let calls = 0
    let ticks = 0
    const alerts = {
      set: () => {
        calls += 1
        if (calls === 1) throw new Error('bug in a pass')
        return Promise.resolve()
      },
    }
    start(ctxStub(), deps({ alerts: alerts as never, restore: async () => void (restores += 1), tick: async () => void (ticks += 1), crashPause: () => 5 }))
    await until(() => ticks >= 3)
    errorSpy.mockRestore()
    expect(restores).toBe(1)
  })

  test('no saved-state hooks: the loop is as before', async () => {
    let ticks = 0
    start(ctxStub(), deps({ tick: async () => void (ticks += 1) }))
    await until(() => ticks >= 2)
    expect(keeperStatus().lastError).toBeNull()
  })
})

describe('keeper loop: the supervisor', () => {
  // The keeper logs each crashed pass; keep the test output clean and check what it says.
  let logged: string[] = []
  let errorSpy: ReturnType<typeof spyOn>
  beforeEach(() => {
    logged = []
    errorSpy = spyOn(console, 'error').mockImplementation((...a: unknown[]) => void logged.push(a.join(' ')))
  })
  afterEach(() => errorSpy.mockRestore())

  /** A pass that throws outside the tick (here: the alert call), which is what the supervisor is for. */
  const crashing = (crashOn: (call: number) => boolean, after?: (call: number) => void) => {
    let call = 0
    return {
      calls: () => call,
      alerts: {
        // Not async: the loop calls it without awaiting, so only a synchronous throw escapes the pass.
        set: () => {
          call += 1
          after?.(call)
          if (crashOn(call)) throw new Error('bug in a pass https://rpc.example/k')
          return Promise.resolve()
        },
      },
    }
  }

  test('a pass that crashes is counted, logged without secrets, and the loop starts again', async () => {
    const before = keeperStatus().loopRestarts
    const c = crashing((n) => n === 1)
    const pauses: number[] = []
    let ticks = 0
    start(
      ctxStub(),
      deps({
        alerts: c.alerts as never,
        tick: async () => void (ticks += 1),
        crashPause: (n) => (pauses.push(n), 5),
      }),
    )
    await until(() => ticks >= 3)
    expect(keeperStatus().loopRestarts).toBe(before + 1)
    expect(logged).toEqual(['[keeper@arc-testnet] loop crashed, restarting: bug in a pass [url]'])
    expect(pauses).toEqual([1])
    expect(keeperStatus().tickStartedAt === null || ticks >= 3).toBe(true)
  })

  test('the pause grows with crashes in a row and starts over after a pass that ran for a minute', async () => {
    // Crash on calls 1 (pass 1), 3 (pass 2) and 5 (pass 3, after the clock jumped a minute); each pass makes two alert calls when it survives.
    const pauses: number[] = []
    const seen: string[] = []
    let pass = 0
    const alerts = {
      set: (key: string) => {
        if (key !== 'keeper:ticks') return Promise.resolve()
        pass += 1
        seen.push(`pass ${pass}`)
        if (pass === 3) setSystemTime(new Date(Date.now() + 61_000))
        if (pass <= 3) throw new Error('bug in a pass')
        return Promise.resolve()
      },
    }
    let ticks = 0
    start(ctxStub(), deps({ alerts: alerts as never, tick: async () => void (ticks += 1), crashPause: (n) => (pauses.push(n), 5) }))
    await until(() => pass >= 5)
    expect(pauses).toEqual([1, 2, 1])
  })

  test('stop while the supervisor waits out a crash pause starts nothing more', async () => {
    const c = crashing((n) => n === 1)
    let ticks = 0
    const h = start(ctxStub(), deps({ alerts: c.alerts as never, tick: async () => void (ticks += 1), crashPause: () => 80 }))
    await until(() => ticks === 1)
    await sleep(15)
    h.stop()
    await sleep(160)
    expect(ticks).toBe(1)
  })

  test('the pause after a crash is 2 s doubling to a minute, with up to a second of jitter', () => {
    expect(crashPauseMs(1, () => 0)).toBe(2_000)
    expect(crashPauseMs(2, () => 0)).toBe(4_000)
    expect(crashPauseMs(5, () => 0)).toBe(32_000)
    expect(crashPauseMs(6, () => 0)).toBe(60_000)
    expect(crashPauseMs(40, () => 0)).toBe(60_000)
    expect(crashPauseMs(1, () => 0.5)).toBe(2_500)
    expect(crashPauseMs(1, () => 0.9999)).toBeLessThan(3_000)
  })
})

describe('starting the keeper: what it wires up', () => {
  // A node that answers every call with an error at once, so a tick fails in milliseconds and nothing leaves this machine.
  let node: ReturnType<typeof Bun.serve>
  beforeAll(() => {
    const no = (r: { id: number }) => ({ jsonrpc: '2.0', id: r.id, error: { code: -32000, message: 'fake node says no' } })
    node = Bun.serve({
      port: 0,
      fetch: async (req) => {
        const body = (await req.json()) as { id: number } | { id: number }[]
        return Response.json(Array.isArray(body) ? body.map(no) : no(body))
      },
    })
  })
  afterAll(async () => {
    await node.stop(true)
  })
  const saved = { ...process.env }
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
  })
  const configure = (extra: Record<string, string> = {}) => {
    for (const k of Object.keys(process.env)) if (k.startsWith('KEEPER_') || k.startsWith('VITE_ORDERS_ADDRESS') || k.startsWith('RPC_URL_')) delete process.env[k]
    Object.assign(process.env, {
      KEEPER_ENABLED: 'true',
      KEEPER_NETWORK: 'arc-testnet',
      KEEPER_PRIVATE_KEY_ARC_TESTNET: generatePrivateKey(),
      VITE_ORDERS_ADDRESS_ARC_TESTNET: '0x00000000000000000000000000000000000000c1',
      RPC_URL_Arc_Testnet: `http://127.0.0.1:${node.port}`,
      ...extra,
    })
  }
  const run = async (extra?: Record<string, string>) => {
    configure(extra)
    const h = startKeeper()
    expect(h).not.toBeNull()
    handles.push(h!)
    return h!
  }

  test('a primary on testnet: running, the network, the wallet address, its shard, and a note on how swaps are filled', async () => {
    await run({ KEEPER_SHARD_COUNT: '3', KEEPER_SHARD_INDEX: '1' })
    const s = keeperStatus()
    expect(s).toMatchObject({ enabled: true, running: true, network: 'arc-testnet', role: 'primary', shard: { index: 1, count: 3 } })
    expect(s.keeperAddress).toMatch(/^0x[0-9a-fA-F]{40}$/)
    expect(s.notes.join(' ')).toContain('Testnet')
    expect(s.notes.join(' ')).not.toContain('Event wake enabled')
  })

  test('with an injected store the keeper loads the saved state before its first read and says so', async () => {
    const saved = {
      v: 1,
      chainId: 5042002,
      address: '0x00000000000000000000000000000000000000c1',
      shard: { index: 0, count: 1 },
      orderCursor: '900',
      dcaCursor: '40',
      orders: ['12', '640'],
      dcas: ['7'],
      savedAt: Date.now() - 20_000,
    }
    const written: unknown[] = []
    configure()
    const log = spyOn(console, 'log').mockImplementation(() => {})
    const h = startKeeper({ snapshots: { get: async () => saved, set: async (v) => void written.push(v) } })
    expect(h).not.toBeNull()
    handles.push(h!)
    await until(() => keeperStatus().notes.some((n) => n.startsWith('Restored ')))
    const note = keeperStatus().notes.find((n) => n.startsWith('Restored '))!
    expect(note).toContain('Restored 2 open orders and 1 DCA plans')
    expect(note).toContain('reading only ids from 900 (orders) and 40 (plans)')
    log.mockRestore()
  })

  /** The keeper says whether it used a saved state when it starts reading: "no saved state used (...)" or "Restored ...". */
  const saidAboutState = (log: { mock: { calls: unknown[][] } }) => log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('saved state used') || l.includes('Restored '))

  test('with Redis configured the keeper looks for a saved state first (here Redis is unreachable, so it reads everything and says so)', async () => {
    const log = spyOn(console, 'log').mockImplementation(() => {})
    await run({ REDIS_URL: 'redis://127.0.0.1:1', REDIS_COMMAND_TIMEOUT_MS: '300' })
    await until(() => saidAboutState(log).length > 0, 8000)
    expect(saidAboutState(log)[0]).toContain('reading every order from id 1')
    log.mockRestore()
    resetRedis()
  })

  test('with no Redis nothing is looked up', async () => {
    const log = spyOn(console, 'log').mockImplementation(() => {})
    delete process.env.REDIS_URL
    await run()
    await until(() => metrics.keeper.consecutiveTickErrors >= 1, 8000)
    expect(saidAboutState(log)).toEqual([])
    expect(keeperStatus().notes.some((n) => n.startsWith('Restored '))).toBe(false)
    log.mockRestore()
  })

  test('KEEPER_STATE_SNAPSHOT=false turns the saved state off even with Redis configured', async () => {
    const log = spyOn(console, 'log').mockImplementation(() => {})
    await run({ REDIS_URL: 'redis://127.0.0.1:1', REDIS_COMMAND_TIMEOUT_MS: '300', KEEPER_STATE_SNAPSHOT: 'false' })
    await until(() => metrics.keeper.consecutiveTickErrors >= 1, 8000)
    expect(saidAboutState(log)).toEqual([])
    log.mockRestore()
    resetRedis()
  })

  test('a standby watches every item (no shard) and says how long it waits', async () => {
    await run({ KEEPER_ROLE: 'standby', KEEPER_SHARD_COUNT: '3', KEEPER_SHARD_INDEX: '1', KEEPER_STANDBY_GRACE_MS: '45000' })
    const s = keeperStatus()
    expect(s).toMatchObject({ role: 'standby', shard: { index: 0, count: 1 } })
    expect(s.notes.join(' ')).toContain('45000 ms')
  })

  test('a keeper worker refuses a shard setting instead of leaving the other shards unserved (M1-4)', () => {
    configure({ KEEPER_SHARD_COUNT: '2', KEEPER_SHARD_INDEX: '0' })
    expect(startKeeper({ singleLeader: true })).toBeNull()
    const s = keeperStatus()
    expect(s.running).toBe(false)
    expect(s.lastError).toContain('KEEPER_SHARD_COUNT=2')
    expect(s.lastError).toContain('never be executed')
    // One shard (the default) and a standby are fine, and the in-process keeper (ROLE=all) still honours shards.
    configure({ KEEPER_SHARD_COUNT: '1' })
    const one = startKeeper({ singleLeader: true })
    expect(one).not.toBeNull()
    handles.push(one!)
  })

  test('an out-of-range shard setting falls back to one shard', async () => {
    await run({ KEEPER_SHARD_COUNT: '0', KEEPER_SHARD_INDEX: '9' })
    expect(keeperStatus().shard).toEqual({ index: 0, count: 1 })
  })

  test('with a socket url the wake is announced; stopping marks the keeper not running', async () => {
    // A socket server that accepts and stays silent, so nothing leaves this machine. It is left up until the test process ends:
    // viem keeps a stopped keeper's socket and would log a failed reconnect into whichever test file runs next if the server went away.
    let connections = 0
    const sock = Bun.serve({ port: 0, fetch: (req, server) => (server.upgrade(req) ? undefined : new Response('ws only', { status: 426 })), websocket: { open: () => void (connections += 1), message: () => undefined } })
    sock.unref()
    const h = await run({ KEEPER_WS_URL_ARC_TESTNET: `ws://127.0.0.1:${sock.port}` })
    expect(keeperStatus().notes.join(' ')).toContain('Event wake enabled')
    await until(() => connections > 0)
    h.stop()
    expect(keeperStatus().running).toBe(false)
  })

  test('with the RPC unreachable the loop keeps running and reports the error', async () => {
    await run()
    await until(() => keeperStatus().lastError !== null, 8000)
    expect(keeperStatus().running).toBe(true)
    expect(keeperStatus().lastError).not.toContain('127.0.0.1')
    expect(metrics.keeper.consecutiveTickErrors).toBeGreaterThanOrEqual(1)
  })
})
