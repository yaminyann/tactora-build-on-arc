import { describe, expect, test } from 'bun:test'
import { Alerter } from '../server/alerts'
import { createRpcPool } from '../server/rpc-pool'
import { DEFAULT_WATCH, LAG_BLOCKS_WARN, Watchdog, evaluate, factsFrom, startWatchdog, watchConfigFromEnv, workerFacts, type NetworkFacts, type WatchFacts, type WorkerFacts } from '../server/watchdog'

const worker = (over: Partial<WorkerFacts> = {}): WorkerFacts => ({ reporting: true, paused: false, leader: true, running: true, bootedAt: 1_000, lastError: null, startError: null, lagBlocks: 0, attention: 0, ...over })
const net = (over: { keeper?: Partial<WorkerFacts>; indexer?: Partial<WorkerFacts>; contract?: string | null } = {}): NetworkFacts => ({
  key: 'arc-testnet',
  label: 'Arc Testnet',
  contract: over.contract === undefined ? '0xabc' : over.contract,
  keeper: worker(over.keeper),
  indexer: worker(over.indexer),
})
const facts = (over: Partial<WatchFacts> = {}): WatchFacts => ({
  now: 1_000_000,
  distributed: true,
  redis: { configured: true, ok: true },
  database: { ok: true },
  networks: [net()],
  relayers: [],
  pools: [],
  ...over,
})
const bad = (f: WatchFacts, restarts = new Map<string, number>()) =>
  evaluate(f, DEFAULT_WATCH, restarts)
    .filter((c) => c.bad === true)
    .map((c) => c.key)

/** A fake webhook: the Alerter posts here, so the test sees exactly what an operator would receive. */
function hook() {
  const sent: string[] = []
  const alerter = new Alerter('https://hook.example', 15 * 60_000, async (_u, body) => void sent.push((JSON.parse(body) as { text: string }).text), () => {})
  return { sent, alerter }
}
/** Looks once per `step` ms of fake time, starting at `at`. */
async function run(dog: Watchdog, make: (now: number) => WatchFacts, from: number, to: number, step = 20_000) {
  for (let t = from; t <= to; t += step) await dog.check(make(t))
}

describe('what the watchdog considers wrong', () => {
  test('a healthy system raises nothing', () => {
    expect(bad(facts())).toEqual([])
  })

  test('a keeper or indexer with no heartbeat is reported, per network and per worker', () => {
    expect(bad(facts({ networks: [net({ keeper: { reporting: false, leader: false, running: false } })] }))).toEqual(['worker:keeper@arc-testnet:missing'])
    expect(bad(facts({ networks: [net({ indexer: { reporting: false, leader: false, running: false } })] }))).toEqual(['worker:indexer@arc-testnet:missing'])
  })

  test('a paused worker, a network with no contract and a single-process server are not "missing"', () => {
    const gone = { reporting: false, leader: false, running: false }
    expect(bad(facts({ networks: [net({ keeper: { ...gone, paused: true } })] }))).toEqual([])
    expect(bad(facts({ networks: [net({ keeper: gone, indexer: gone, contract: null })] }))).toEqual([])
    expect(bad(facts({ distributed: false, networks: [net({ keeper: gone, indexer: gone })] }))).toEqual([])
  })

  test('a leader that is up but cannot run is reported with its reason; a standby that is not running is not', () => {
    const f = facts({ networks: [net({ keeper: { running: false, startError: 'Keeper private key is not set.' } })] })
    expect(bad(f)).toEqual(['worker:keeper@arc-testnet:stuck'])
    expect(evaluate(f).find((c) => c.key.endsWith(':stuck'))!.message).toContain('Keeper private key is not set.')
    expect(bad(facts({ networks: [net({ keeper: { leader: false, running: false } })] }))).toEqual([])
  })

  test('a crash loop needs three restarts inside the window', () => {
    expect(bad(facts(), new Map([['keeper@arc-testnet', 2]]))).toEqual([])
    expect(bad(facts(), new Map([['keeper@arc-testnet', 3]]))).toEqual(['worker:keeper@arc-testnet:restarts'])
  })

  test('lag, piled-up failing items, low relayer gas, a nearly used daily cap and a dead RPC pool each have their own alert', () => {
    const f = facts({
      networks: [net({ indexer: { lagBlocks: LAG_BLOCKS_WARN + 1 }, keeper: { attention: 5 } })],
      relayers: [{ net: 'arc-testnet', label: 'Arc Testnet', balanceUsdc: 0.4, usedToday: 410, dailyCap: 500 }],
      pools: [{ name: 'keeper@arc-testnet', endpoints: [{ host: 'a.example', failures: 3, lastFailAt: 999_000 }, { host: 'b.example', failures: 1, lastFailAt: 990_000 }] }],
    })
    expect(bad(f).sort()).toEqual(['attention:arc-testnet', 'lag:arc-testnet', 'relayer-cap:arc-testnet', 'relayer-gas:arc-testnet', 'rpc:keeper@arc-testnet'])
  })

  test('limits are inclusive where they should be and quiet just below', () => {
    const f = facts({
      networks: [net({ indexer: { lagBlocks: LAG_BLOCKS_WARN }, keeper: { attention: 4 } })],
      relayers: [{ net: 'arc-testnet', label: 'Arc Testnet', balanceUsdc: 1, usedToday: 399, dailyCap: 500 }],
    })
    expect(bad(f)).toEqual([])
  })

  test('an RPC pool is only down when every endpoint failed recently; one good endpoint, or old failures, are fine', () => {
    const pool = (endpoints: { failures: number; lastFailAt: number }[]) => facts({ pools: [{ name: 'p', endpoints: endpoints.map((e, i) => ({ host: `h${i}`, ...e })) }] })
    expect(bad(pool([{ failures: 2, lastFailAt: 999_000 }, { failures: 0, lastFailAt: 0 }]))).toEqual([])
    expect(bad(pool([{ failures: 2, lastFailAt: 100_000 }, { failures: 1, lastFailAt: 100_000 }]))).toEqual([])
    expect(bad(pool([{ failures: 2, lastFailAt: 999_000 }, { failures: 1, lastFailAt: 998_000 }]))).toEqual(['rpc:p'])
  })

  test('a relayer wallet with no reading (RPC failed) is not called empty', () => {
    expect(bad(facts({ relayers: [{ net: 'arc', label: 'Arc Mainnet', balanceUsdc: null, usedToday: 0, dailyCap: 500 }] }))).toEqual([])
  })

  test('redis and the database are reported', () => {
    expect(bad(facts({ redis: { configured: true, ok: false }, database: { ok: false } })).sort()).toEqual(['database', 'redis'])
    expect(bad(facts({ redis: { configured: false, ok: false } }))).toEqual([])
  })

  test('while redis is down the heartbeats cannot be read, so worker rules are unknown, not bad', () => {
    const gone = { reporting: false, leader: false, running: false }
    const list = evaluate(facts({ redis: { configured: true, ok: false }, networks: [net({ keeper: gone, indexer: gone })] }))
    expect(list.find((c) => c.key === 'worker:keeper@arc-testnet:missing')!.bad).toBeNull()
    expect(list.find((c) => c.key === 'lag:arc-testnet')!.bad).toBeNull()
  })
})

describe('the watchdog sends the alert, once, after a short hold, and says when it is over', () => {
  const missing = (reporting: boolean) => (now: number) => facts({ now, networks: [net({ keeper: reporting ? {} : { reporting: false, leader: false, running: false } })] })

  test('a stopped keeper reaches the webhook within two minutes and the recovery is announced', async () => {
    const { sent, alerter } = hook()
    const dog = new Watchdog(DEFAULT_WATCH, alerter)
    await run(dog, missing(true), 0, 60_000)
    expect(sent).toEqual([])
    // The keeper container stops at t = 100 s.
    await run(dog, missing(false), 100_000, 160_000)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('ALERT worker:keeper@arc-testnet:missing')
    expect(sent[0]).toContain('keeper-testnet')
    // It keeps being down: no second message inside the cooldown.
    await run(dog, missing(false), 180_000, 600_000)
    expect(sent).toHaveLength(1)
    // It comes back.
    await run(dog, missing(true), 620_000, 640_000)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain('RESOLVED worker:keeper@arc-testnet:missing')
  })

  test('the first alert is sent no later than the hold time after the first bad look', async () => {
    const { sent, alerter } = hook()
    const dog = new Watchdog(DEFAULT_WATCH, alerter)
    await dog.check(missing(false)(0))
    expect(sent).toEqual([])
    await dog.check(missing(false)(20_000))
    expect(sent).toEqual([])
    await dog.check(missing(false)(40_000))
    expect(sent).toHaveLength(1)
  })

  test('a blip shorter than the hold time sends nothing at all, not even a recovery', async () => {
    const { sent, alerter } = hook()
    const dog = new Watchdog(DEFAULT_WATCH, alerter)
    await dog.check(missing(true)(0))
    await dog.check(missing(false)(20_000))
    await dog.check(missing(true)(40_000))
    await dog.check(missing(true)(60_000))
    expect(sent).toEqual([])
  })

  test('a redis outage neither raises nor clears a worker alert', async () => {
    const { sent, alerter } = hook()
    const dog = new Watchdog(DEFAULT_WATCH, alerter)
    await run(dog, missing(false), 0, 60_000)
    expect(sent).toHaveLength(1)
    const during = (now: number) => ({ ...missing(false)(now), redis: { configured: true, ok: false } })
    await run(dog, during, 80_000, 200_000)
    // Only the redis alert was added; the worker alert was not announced as resolved.
    expect(sent.filter((s) => s.includes('RESOLVED'))).toEqual([])
    expect(sent.some((s) => s.includes('ALERT redis'))).toBe(true)
  })

  test('a condition that is no longer evaluated at all is closed instead of staying open forever', async () => {
    const { sent, alerter } = hook()
    const dog = new Watchdog(DEFAULT_WATCH, alerter)
    const pool = (now: number) => facts({ now, pools: [{ name: 'p', endpoints: [{ host: 'a', failures: 1, lastFailAt: now }] }] })
    await run(dog, pool, 0, 60_000)
    expect(sent).toHaveLength(1)
    await dog.check(facts({ now: 80_000 }))
    expect(sent).toHaveLength(2)
    expect(sent[1]).toContain('RESOLVED rpc:p')
  })

  test('a crash loop alerts at once, counts only the leader, and ignores a standby that shares the heartbeat key', async () => {
    const { sent, alerter } = hook()
    const dog = new Watchdog(DEFAULT_WATCH, alerter)
    // Two replicas overwrite one key: the leader (boot 1) and a standby (boot 2) alternate. Neither is a restart.
    for (let i = 0; i < 12; i++) {
      const standby = i % 2 === 1
      await dog.check(facts({ now: i * 5_000, networks: [net({ keeper: standby ? { leader: false, bootedAt: 2_000 } : { bootedAt: 1_000 } })] }))
    }
    expect(sent).toEqual([])
    // The leader now restarts three times in ten minutes.
    let t = 100_000
    for (const boot of [3_000, 4_000, 5_000]) {
      t += 120_000
      await dog.check(facts({ now: t, networks: [net({ keeper: { bootedAt: boot } })] }))
    }
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('worker:keeper@arc-testnet:restarts')
  })

  test('restarts spread over more than the window do not add up', async () => {
    const { sent, alerter } = hook()
    const dog = new Watchdog(DEFAULT_WATCH, alerter)
    let t = 0
    await dog.check(facts({ now: t, networks: [net({ keeper: { bootedAt: 1 } })] }))
    for (const boot of [2, 3, 4, 5]) {
      t += 20 * 60_000
      await dog.check(facts({ now: t, networks: [net({ keeper: { bootedAt: boot } })] }))
    }
    expect(sent).toEqual([])
  })
})

describe('the loop around it', () => {
  test('a failing look is logged and the next one still runs; it never throws', async () => {
    const lines: string[] = []
    let calls = 0
    const { alerter } = hook()
    const stop = startWatchdog({
      intervalMs: 1,
      alerts: alerter,
      log: (l) => lines.push(l),
      collect: async () => {
        calls += 1
        if (calls === 1) throw new Error('database exploded')
        return facts()
      },
    })
    await new Promise((r) => setTimeout(r, 150))
    stop()
    expect(lines[0]).toContain('look failed: database exploded')
    expect(calls).toBeGreaterThan(1)
  })

  test('a replica that does not hold the lock does not look', async () => {
    let collected = 0
    const stop = startWatchdog({ intervalMs: 1, mayRun: async () => false, collect: async () => (collected++, facts()), alerts: hook().alerter })
    await new Promise((r) => setTimeout(r, 100))
    stop()
    expect(collected).toBe(0)
  })
})

describe('facts from the system view', () => {
  test('a view with no heartbeat becomes a missing worker; one with a heartbeat is reporting', () => {
    const f = factsFrom(
      {
        distributed: true,
        redis: { configured: true, ok: true },
        database: { ok: true },
        networks: {
          'arc-testnet': { label: 'Arc Testnet', contract: '0xabc', keeper: { worker: false, paused: false, leader: false }, indexer: { worker: true, leader: true, running: true, lagBlocks: 3, bootedAt: 5 } },
          arc: { label: 'Arc Mainnet', contract: null, keeper: { worker: false }, indexer: { worker: false } },
        },
      },
      [],
      [],
      10,
    )
    expect(f.networks.map((n) => [n.key, n.keeper.reporting, n.indexer.reporting])).toEqual([['arc-testnet', false, true], ['arc', false, false]])
    expect(bad(f)).toEqual(['worker:keeper@arc-testnet:missing'])
    expect(f.networks[0]!.indexer.bootedAt).toBe(5)
  })

  test('with no contract on any network, or a database this process never opened, the database is not judged', () => {
    const f = factsFrom({ distributed: true, redis: { configured: true, ok: true }, database: { ok: false }, networks: { arc: { label: 'Arc Mainnet', contract: null } } }, [], [])
    expect(f.database).toBeNull()
    const never = factsFrom({ distributed: true, redis: { configured: true, ok: true }, database: { ok: false, open: false }, networks: { arc: { label: 'Arc Mainnet', contract: '0xabc' } } }, [], [])
    expect(never.database).toBeNull()
    const down = factsFrom({ distributed: true, redis: { configured: true, ok: true }, database: { ok: false, open: true }, networks: { arc: { label: 'Arc Mainnet', contract: '0xabc' } } }, [], [])
    expect(bad(down)).toContain('database')
    expect(bad(never)).not.toContain('database')
  })

  test('attention is counted from the list, and junk values become safe defaults', () => {
    expect(workerFacts({ worker: true, attention: [{}, {}, {}] }).attention).toBe(3)
    const w = workerFacts({ worker: 'yes', lagBlocks: 'many', bootedAt: NaN, lastError: '' })
    expect(w).toMatchObject({ reporting: false, lagBlocks: null, bootedAt: null, lastError: null })
    expect(workerFacts(undefined).reporting).toBe(false)
  })

  test('a real pool that failed everywhere shows up as a down pool, with the host and no credentials', async () => {
    const urls = ['https://user:secret@a.example/key123', 'https://b.example/v1']
    const pool = createRpcPool(urls, { name: 'keeper@arc', fetchFn: async () => { throw new Error('network down') }, now: () => 500_000 })
    await expect(pool.request({ method: 'eth_chainId' })).rejects.toThrow()
    const f = factsFrom({ distributed: false }, [], [pool.stats()], 500_000)
    expect(bad(f)).toEqual(['rpc:keeper@arc'])
    const text = evaluate(f).find((c) => c.key === 'rpc:keeper@arc')!.message
    expect(text).toContain('a.example')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('key123')
  })
})

describe('settings', () => {
  test('values come from the environment, clamped; nonsense falls back to the defaults', () => {
    expect(watchConfigFromEnv({})).toEqual(DEFAULT_WATCH)
    expect(watchConfigFromEnv({ WATCHDOG_LAG_BLOCKS: '50', WATCHDOG_ATTENTION_MIN: '2', RELAYER_MIN_BALANCE_USDC: '5' })).toMatchObject({ lagBlocks: 50, attentionMin: 2, relayerMinUsdc: 5 })
    expect(watchConfigFromEnv({ WATCHDOG_LAG_BLOCKS: 'x', WATCHDOG_ATTENTION_MIN: '0', RELAYER_MIN_BALANCE_USDC: '-1' })).toEqual(DEFAULT_WATCH)
  })
})
