/**
 * Watchdog: operator alerts for the things a dead process cannot report about itself.
 *
 * The keeper and indexer alert from inside their own loops (ticks failing, wallet low, indexer failing). If the container is
 * gone, stuck in a crash loop or cannot start at all, nobody is left to send that alert, so stop-losses stop executing in silence.
 * This watchdog runs in the API process, reads what the workers publish through Redis, and sends the alert on their behalf.
 *
 * What it watches (each rule has its own alert key, so testnet and mainnet alert separately):
 *   - a worker that is not reporting: no heartbeat although the network has an order contract and nobody paused it
 *   - a worker that reports but cannot run: the leader has no key, no address or is switched off
 *   - a worker that keeps restarting: three or more different process start times in 15 minutes
 *   - the indexer far behind the chain
 *   - orders or DCA plans that keep failing and pile up (`attention`)
 *   - the gasless relayer low on gas money, or close to its daily limit
 *   - every endpoint of an RPC pool failing at once
 *   - Redis or the database not answering
 *
 * A condition must hold for a short time before it alerts (a restart or a Redis blip is not an incident), and it is announced as
 * resolved when it clears. With several API replicas only the holder of a Redis lock runs it.
 */
import { alerter as defaultAlerter, type Alerter } from './alerts'
import { NETS, NET_KEYS, scoped, type NetKey } from './networks'

/** The indexer is called "behind" past this many blocks. The admin overview uses the same number. */
export const LAG_BLOCKS_WARN = 200

export interface WorkerFacts {
  /** A heartbeat is present: the worker published within the last 30 seconds. */
  reporting: boolean
  paused: boolean
  leader: boolean
  running: boolean
  /** Start time of the worker process, from its heartbeat. */
  bootedAt: number | null
  lastError: string | null
  startError: string | null
  lagBlocks: number | null
  /** Orders and DCA plans the keeper keeps failing on. */
  attention: number
}

export interface NetworkFacts {
  key: NetKey
  label: string
  contract: string | null
  keeper: WorkerFacts
  indexer: WorkerFacts
}

export interface RelayerFacts {
  net: NetKey
  label: string
  balanceUsdc: number | null
  usedToday: number
  dailyCap: number
}

export interface PoolFacts {
  name: string
  endpoints: { host: string; failures: number; lastFailAt: number }[]
}

export interface WatchFacts {
  now: number
  /** Workers run in their own containers (ROLE=api). In one process there are no heartbeats to read. */
  distributed: boolean
  redis: { configured: boolean; ok: boolean }
  database: { ok: boolean } | null
  networks: NetworkFacts[]
  relayers: RelayerFacts[]
  pools: PoolFacts[]
}

export interface WatchConfig {
  lagBlocks: number
  attentionMin: number
  relayerMinUsdc: number
  /** Restarts inside the window that make a crash loop. */
  crashRestarts: number
  crashWindowMs: number
  /** A pool counts as down when every endpoint failed within this time. */
  rpcWindowMs: number
  /** Share of the daily gasless limit that raises the warning. */
  capShare: number
}

export const DEFAULT_WATCH: WatchConfig = {
  lagBlocks: LAG_BLOCKS_WARN,
  attentionMin: 5,
  relayerMinUsdc: 1,
  crashRestarts: 3,
  crashWindowMs: 15 * 60_000,
  rpcWindowMs: 120_000,
  capShare: 0.8,
}

/** How long a condition must hold before it alerts. */
const HOLD = { quick: 0, short: 40_000, lag: 120_000, attention: 300_000 } as const

export interface Condition {
  key: string
  /** `null`: cannot be told right now (Redis is down, so the heartbeats are unreadable). The alert stays as it is. */
  bad: boolean | null
  message: string
  holdMs: number
}

const num = (v: unknown, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER) => {
  if (v === undefined || v === null || String(v).trim() === '') return fallback
  const n = Number(v)
  return Number.isFinite(n) && n >= min ? Math.min(n, max) : fallback
}

/** Settings from the environment, each clamped to a sensible range. */
export function watchConfigFromEnv(env: Record<string, string | undefined> = process.env): WatchConfig {
  return {
    ...DEFAULT_WATCH,
    lagBlocks: num(env.WATCHDOG_LAG_BLOCKS, DEFAULT_WATCH.lagBlocks, 1),
    attentionMin: num(env.WATCHDOG_ATTENTION_MIN, DEFAULT_WATCH.attentionMin, 1),
    relayerMinUsdc: num(env.RELAYER_MIN_BALANCE_USDC, DEFAULT_WATCH.relayerMinUsdc, 0),
  }
}

const SERVICE = (kind: 'keeper' | 'indexer', net: NetKey) => `${kind}-${net === 'arc' ? 'mainnet' : 'testnet'}`

/**
 * The conditions that should alert right now, as a list of "is it bad, and what to say". `restarts` is how many process starts the
 * watchdog saw per worker name inside the crash window (see `Watchdog.noteBoots`).
 */
export function evaluate(f: WatchFacts, cfg: WatchConfig = DEFAULT_WATCH, restarts: ReadonlyMap<string, number> = new Map()): Condition[] {
  const out: Condition[] = []
  const redisBad = f.redis.configured && !f.redis.ok
  out.push({
    key: 'redis',
    bad: redisBad,
    message: 'Redis is not answering. Leader locks, worker control, sessions and rate limits are degraded, and worker alerts are paused until it is back.',
    holdMs: HOLD.short,
  })
  if (f.database) out.push({ key: 'database', bad: !f.database.ok, message: 'The database is not answering, so history, statistics and saved chats are failing.', holdMs: HOLD.short })

  // Heartbeats are only meaningful when workers run apart from the API and Redis can be read. While Redis is down they cannot be
  // read at all, so the worker rules say "unknown" (null) and neither raise nor clear anything.
  const separate = f.distributed && f.redis.configured
  const unreadable = separate && !f.redis.ok
  const heartbeats = separate && f.redis.ok
  const ruling = (bad: boolean): boolean | null => (unreadable ? null : bad)
  for (const n of f.networks) {
    for (const kind of ['keeper', 'indexer'] as const) {
      const w = n[kind]
      const id = scoped(kind, n.key)
      const expected = heartbeats && n.contract !== null && !w.paused
      const impact = kind === 'keeper' ? 'Orders and DCA plans are not being executed' : 'History and statistics are going stale'
      out.push({
        key: `worker:${id}:missing`,
        bad: ruling(expected && !w.reporting),
        message: `${n.label}: the ${kind} is not reporting (no heartbeat for 30 s or more). ${impact}. Check the ${SERVICE(kind, n.key)} container and its logs.`,
        holdMs: HOLD.short,
      })
      const why = w.startError ?? w.lastError
      out.push({
        key: `worker:${id}:stuck`,
        bad: ruling(expected && w.reporting && w.leader && !w.running),
        message: `${n.label}: the ${kind} is running as leader but cannot do its work${why ? ` (${why})` : ''}. ${impact}. ${why ? 'Fix that' : `Read the logs of ${SERVICE(kind, n.key)}`}, then redeploy it.`,
        holdMs: HOLD.short,
      })
      const starts = restarts.get(id) ?? 0
      out.push({
        key: `worker:${id}:restarts`,
        bad: ruling(heartbeats && starts >= cfg.crashRestarts),
        message: `${n.label}: the ${kind} started ${starts} times in the last ${Math.round(cfg.crashWindowMs / 60_000)} minutes. It is probably crashing or being stopped by its stall check. Read the logs of ${SERVICE(kind, n.key)}.`,
        holdMs: HOLD.quick,
      })
    }
    const lag = n.indexer.lagBlocks
    out.push({
      key: `lag:${n.key}`,
      bad: ruling(heartbeats && n.indexer.running && lag !== null && lag > cfg.lagBlocks),
      message: `${n.label}: the indexer is ${lag} blocks behind the chain, so history and statistics are stale. Check the RPC endpoints and the database.`,
      holdMs: HOLD.lag,
    })
    out.push({
      key: `attention:${n.key}`,
      bad: ruling(heartbeats && n.keeper.running && n.keeper.attention >= cfg.attentionMin),
      message: `${n.label}: ${n.keeper.attention} orders or DCA plans keep failing and are being skipped (stale oracle, slippage, balance or no route). Open Admin, Workers for the list.`,
      holdMs: HOLD.attention,
    })
  }

  for (const r of f.relayers) {
    out.push({
      key: `relayer-gas:${r.net}`,
      bad: r.balanceUsdc !== null && r.balanceUsdc < cfg.relayerMinUsdc,
      message: `${r.label}: the gasless relayer wallet holds ${r.balanceUsdc?.toFixed(2)} USDC (minimum ${cfg.relayerMinUsdc}). Below 0.05 USDC gasless orders and bridge mints stop. Fund the relayer address.`,
      holdMs: HOLD.quick,
    })
    out.push({
      key: `relayer-cap:${r.net}`,
      bad: r.dailyCap > 0 && r.usedToday >= r.dailyCap * cfg.capShare,
      message: `${r.label}: the gasless relayer used ${r.usedToday} of ${r.dailyCap} transactions today. At the limit gasless orders stop until midnight UTC (RELAY_DAILY_TX).`,
      holdMs: HOLD.quick,
    })
  }

  for (const p of f.pools) {
    const down = p.endpoints.length > 0 && p.endpoints.every((e) => e.failures > 0 && f.now - e.lastFailAt < cfg.rpcWindowMs)
    out.push({
      key: `rpc:${p.name}`,
      bad: down,
      message: `Every RPC endpoint of ${p.name} is failing (${p.endpoints.map((e) => e.host).join(', ')}). Reads and sends through it fail. Check the providers or add another to RPC_URL_*.`,
      holdMs: HOLD.short,
    })
  }
  return out
}

/**
 * Keeps what has to be remembered between looks (since when a condition has been bad, which process start times were seen) and
 * sends the alerts. `alerts` is the shared Alerter, so the webhook, the cooldown between reminders and the secret redaction apply.
 */
export class Watchdog {
  private badSince = new Map<string, number>()
  private known = new Set<string>()
  private boots = new Map<string, { last: number | null; seen: number[] }>()

  constructor(
    private cfg: WatchConfig = DEFAULT_WATCH,
    private alerts: Pick<Alerter, 'set' | 'resolve'> = defaultAlerter,
  ) {}

  /**
   * Records a new process start time per worker and returns the starts inside the window. Only the leader's heartbeat counts:
   * replicas share one heartbeat key, so a standby's would otherwise look like a restart on every look.
   */
  noteBoots(f: WatchFacts): Map<string, number> {
    const counts = new Map<string, number>()
    for (const n of f.networks) {
      for (const kind of ['keeper', 'indexer'] as const) {
        const id = scoped(kind, n.key)
        const w = n[kind]
        const entry = this.boots.get(id) ?? { last: null, seen: [] }
        // The first start time seen is the baseline, not a restart.
        if (w.reporting && w.leader && w.bootedAt !== null && w.bootedAt !== entry.last) {
          if (entry.last !== null) entry.seen.push(f.now)
          entry.last = w.bootedAt
        }
        entry.seen = entry.seen.filter((t) => f.now - t <= this.cfg.crashWindowMs)
        this.boots.set(id, entry)
        counts.set(id, entry.seen.length)
      }
    }
    return counts
  }

  /** One look. Returns each condition with whether it is bad and whether it has held long enough to alert. */
  async check(f: WatchFacts): Promise<(Condition & { alerting: boolean })[]> {
    const list = evaluate(f, this.cfg, this.noteBoots(f))
    const result: (Condition & { alerting: boolean })[] = []
    const present = new Set<string>()
    for (const c of list) {
      present.add(c.key)
      this.known.add(c.key)
      let alerting = false
      if (c.bad === null) {
        // Unknown right now: keep the clock and the alert exactly as they are.
        alerting = this.badSince.has(c.key) && f.now - (this.badSince.get(c.key) as number) >= c.holdMs
      } else if (c.bad) {
        const since = this.badSince.get(c.key) ?? f.now
        this.badSince.set(c.key, since)
        alerting = f.now - since >= c.holdMs
        if (alerting) await this.alerts.set(c.key, true, c.message, f.now)
      } else {
        this.badSince.delete(c.key)
        await this.alerts.resolve(c.key)
      }
      result.push({ ...c, alerting })
    }
    // A pool or network that is no longer listed cannot clear itself: close its alert.
    for (const key of [...this.known]) {
      if (present.has(key)) continue
      this.known.delete(key)
      this.badSince.delete(key)
      await this.alerts.resolve(key, 'no longer monitored')
    }
    return result
  }
}

// ---------- turning what the API already knows into facts ----------

type Rec = Record<string, unknown>
const asNum = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const asStr = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** One worker's view from the system view (the heartbeat merged over the API's own defaults). */
export function workerFacts(v: Rec | undefined): WorkerFacts {
  const w = v ?? {}
  return {
    reporting: w.worker === true,
    paused: w.paused === true,
    leader: w.leader === true,
    running: w.running === true,
    bootedAt: asNum(w.bootedAt),
    lastError: asStr(w.lastError),
    startError: asStr(w.startError),
    lagBlocks: asNum(w.lagBlocks),
    attention: Array.isArray(w.attention) ? w.attention.length : 0,
  }
}

export interface SystemShape {
  distributed?: boolean
  redis?: { configured: boolean; ok: boolean }
  database?: { ok: boolean; open?: boolean }
  networks?: Record<string, { label: string; contract?: string | null; keeper?: Rec; indexer?: Rec }>
}

export function factsFrom(system: SystemShape, relayers: RelayerFacts[], pools: { name: string; endpoints: { url: string; failures: number; lastFailAt: number }[] }[], now = Date.now()): WatchFacts {
  const networks: NetworkFacts[] = []
  for (const key of NET_KEYS) {
    const n = system.networks?.[key]
    if (!n) continue
    networks.push({ key, label: n.label || NETS[key].label, contract: n.contract ?? null, keeper: workerFacts(n.keeper), indexer: workerFacts(n.indexer) })
  }
  return {
    now,
    distributed: system.distributed === true,
    redis: system.redis ?? { configured: false, ok: true },
    // A database this process never opened (the indexer switched off, no contract yet) is a setup state, not an outage: only a
    // connection that is open and then stops answering counts.
    database: system.database && system.database.open !== false && networks.some((n) => n.contract) ? { ok: system.database.ok } : null,
    networks,
    relayers,
    pools: pools.map((p) => ({ name: p.name || 'rpc', endpoints: p.endpoints.map((e) => ({ host: e.url.replace(/^https?:\/\//, ''), failures: e.failures, lastFailAt: e.lastFailAt })) })),
  }
}

export interface WatchdogDeps {
  collect: () => Promise<WatchFacts>
  /** With several API replicas only one should look. True when this process may. Omitted: always. */
  mayRun?: () => Promise<boolean>
  intervalMs?: number
  config?: WatchConfig
  alerts?: Pick<Alerter, 'set' | 'resolve'>
  log?: (line: string) => void
}

/** Starts the loop. A failed look is logged and tried again; the watchdog never takes the API down. Returns a stop function. */
export function startWatchdog(deps: WatchdogDeps): () => void {
  const dog = new Watchdog(deps.config ?? watchConfigFromEnv(), deps.alerts ?? defaultAlerter)
  const log = deps.log ?? ((line: string) => console.warn(line))
  let busy = false
  const look = async () => {
    if (busy) return
    busy = true
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      if (deps.mayRun && !(await deps.mayRun())) return
      // A hung read (a dead RPC, a stuck Redis call) must not freeze the watchdog for good.
      const facts = await Promise.race([deps.collect(), new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('collecting facts timed out')), 15_000)))])
      await dog.check(facts)
    } catch (e) {
      log(`[watchdog] look failed: ${e instanceof Error ? e.message.slice(0, 200) : 'unknown error'}`)
    } finally {
      if (timer) clearTimeout(timer)
      busy = false
    }
  }
  const loop = setInterval(() => void look(), Math.max(1, deps.intervalMs ?? 20_000))
  loop.unref?.()
  return () => clearInterval(loop)
}
