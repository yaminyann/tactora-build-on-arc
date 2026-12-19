/**
 * The logic of a background worker (`server/worker.ts` wires it to the process): leader election, start retries, the
 * heartbeat, operator pause and restart, the stall check, item claims and the health answer. Everything that touches the
 * outside (Redis, the election, timers, the keeper status) can be replaced, so tests run it without a process, a port or Redis.
 */
import { LeaderElection } from './leader'
import { isPaused, popCommand, publishHeartbeat, redis, redisConfigured, releaseLock, tryLock } from './redis'
import { redactSecrets } from './security'
import { retryDelay } from './scale'

export interface Runnable {
  stop: () => void
}

export interface Spec {
  name: string
  start: () => Promise<Runnable | null> | Runnable | null
  status: () => Record<string, unknown>
}

export interface ElectionLike {
  readonly isLeader: boolean
  start: () => void
  stop: () => Promise<void>
  yieldNow: () => Promise<void>
}

export interface Worker {
  health: () => Record<string, unknown>
  shutdown: () => Promise<void>
  /** When the last heartbeat was published. */
  heartbeatAt: () => number
  /** One heartbeat or one poll of the operator flag and command queue, now. The timers call these; tests call them directly. */
  heartbeatNow: () => Promise<void>
  pollNow: () => Promise<void>
}

export interface RunDeps {
  election?: (name: string, onChange: (leader: boolean) => void) => ElectionLike
  publishHeartbeat?: typeof publishHeartbeat
  isPaused?: typeof isPaused
  popCommand?: typeof popCommand
  /** False: no interval timers, the caller drives `heartbeatNow` and `pollNow`. */
  autoTimers?: boolean
  heartbeatMs?: number
  pollMs?: number
  retryBaseMs?: number
  retryMaxMs?: number
  /** Runs `fn` after `ms` and returns a function that cancels it. */
  schedule?: (fn: () => void, ms: number) => () => void
  rand?: () => number
  log?: Pick<Console, 'log' | 'warn' | 'error'>
}

export const HEARTBEAT_MS = 5_000
export const POLL_MS = 2_000
export const RETRY_MAX_MS = 5 * 60_000
export const retryBaseFromEnv = (env: NodeJS.ProcessEnv = process.env): number => (Number(env.WORKER_START_RETRY_MS) > 0 ? Number(env.WORKER_START_RETRY_MS) : 15_000)

export const safe = (e: unknown): string => (e instanceof Error ? redactSecrets(e.message).slice(0, 200) : 'unknown error')

const defaultSchedule = (fn: () => void, ms: number): (() => void) => {
  const t = setTimeout(fn, ms)
  t.unref?.()
  return () => clearTimeout(t)
}

export async function run(spec: Spec, deps: RunDeps = {}): Promise<Worker> {
  const log = deps.log ?? console
  const publish = deps.publishHeartbeat ?? publishHeartbeat
  const pausedFlag = deps.isPaused ?? isPaused
  const nextCommand = deps.popCommand ?? popCommand
  const schedule = deps.schedule ?? defaultSchedule
  const retryBase = deps.retryBaseMs ?? retryBaseFromEnv()
  const retryMax = deps.retryMaxMs ?? RETRY_MAX_MS

  let handle: Runnable | null = null
  let starting = false
  let paused = false
  let attempts = 0
  let startError: string | null = null
  let cancelRetry: (() => void) | null = null
  let closing = false
  let lastHeartbeatOk = Date.now()

  const clearRetry = () => {
    cancelRetry?.()
    cancelRetry = null
  }

  const begin = async (): Promise<void> => {
    if (handle || starting || paused || closing) return
    starting = true
    clearRetry()
    try {
      handle = await spec.start()
      if (handle && (closing || paused || !election.isLeader)) {
        // Leadership was lost, or a pause or shutdown came, while it was starting: a standby must not keep the work running.
        try {
          handle.stop()
        } catch (e) {
          log.error(`[worker:${spec.name}] stop failed: ${safe(e)}`)
        }
        handle = null
      } else if (handle) {
        attempts = 0
        startError = null
      } else {
        // Disabled, or a key or address is missing: the status says why. Look again later, because settings can arrive after the start.
        startError = String(spec.status().lastError ?? (spec.status().notes as string[] | undefined)?.[0] ?? 'did not start')
      }
    } catch (e) {
      handle = null
      startError = safe(e)
      log.error(`[worker:${spec.name}] start failed: ${startError}`)
    } finally {
      starting = false
    }
    // Still leader and still not running: try again with a growing pause.
    if (!handle && !closing && !paused && election.isLeader) {
      attempts += 1
      const wait = retryDelay(attempts, retryBase, retryMax, deps.rand)
      log.warn(`[worker:${spec.name}] not running (${startError}); trying again in ${Math.round(wait / 1000)} s`)
      cancelRetry = schedule(() => void begin(), wait)
    }
  }
  const end = () => {
    clearRetry()
    attempts = 0
    try {
      handle?.stop()
    } catch (e) {
      log.error(`[worker:${spec.name}] stop failed: ${safe(e)}`)
    }
    handle = null
  }

  const onChange = (leader: boolean) => {
    log.log(`[worker:${spec.name}] ${leader ? 'became leader' : 'is standing by'}`)
    if (leader) void begin()
    else end()
  }
  const election: ElectionLike = deps.election ? deps.election(spec.name, onChange) : new LeaderElection(spec.name, onChange)

  const heartbeatNow = async () => {
    const leader = election.isLeader
    await publish(spec.name, { leader, paused, status: { ...spec.status(), running: leader && handle !== null && Boolean(spec.status().running), startError, startAttempts: attempts } })
    lastHeartbeatOk = Date.now()
  }

  const pollNow = async () => {
    const flag = await pausedFlag(spec.name)
    if (flag !== paused) {
      paused = flag
      log.log(`[worker:${spec.name}] ${paused ? 'paused by an operator' : 'resumed by an operator'}`)
      if (paused) {
        end()
        await election.yieldNow()
      } else if (election.isLeader) {
        // Resumed while still the leader (a pause that did not give the lock up): start again at once rather than wait for a new election.
        await begin()
      }
    }
    if (paused || !election.isLeader) return
    const command = await nextCommand(spec.name)
    if (command === 'restart') {
      log.log(`[worker:${spec.name}] restart requested`)
      end()
      await begin()
    }
  }

  election.start()
  const timers = deps.autoTimers === false ? [] : [setInterval(() => void heartbeatNow().catch(() => undefined), deps.heartbeatMs ?? HEARTBEAT_MS), setInterval(() => void pollNow().catch(() => undefined), deps.pollMs ?? POLL_MS)]
  for (const t of timers) t.unref()
  void heartbeatNow().catch(() => undefined)

  return {
    health: () => ({ component: spec.name, leader: election.isLeader, paused, running: handle !== null, startError, startAttempts: attempts, status: spec.status() }),
    heartbeatAt: () => lastHeartbeatOk,
    heartbeatNow,
    pollNow,
    shutdown: async () => {
      closing = true
      for (const t of timers) clearInterval(t)
      end()
      await election.stop().catch(() => undefined)
    },
  }
}

// ---------------------------------------------------------------- stall check

/** Seconds a keeper loop may go without finishing a tick (or one tick may run) before it counts as stuck. At least a minute. */
export const stallLimitMs = (env: NodeJS.ProcessEnv = process.env): number => Math.max(60_000, Number(env.WORKER_STALL_MS) || 3 * 60_000)

export interface StallInput {
  running?: unknown
  /** Keeper only: when the tick in progress began. An indexer has no such limit, because a long catch-up is one long pass. */
  tickStartedAt?: number | null
  /** When a tick or pass last ended, or the indexer last moved. */
  lastTick?: number | null
  /** When this run of the work started (a standby that was just elected, a resume or a restart), so old timestamps do not count against it. */
  startedAt?: number | null
}

/**
 * Whether the loop of this worker is stuck (a restart can fix it). Not stuck: a standby, a paused or disabled worker,
 * one that is still starting, one waiting for configuration.
 */
export function stalledReason(role: string, k: StallInput, now: number, limitMs: number, bootedAt: number): string | null {
  if (role !== 'keeper' && role !== 'indexer') return null
  if (!k.running) return null
  if (k.tickStartedAt && now - k.tickStartedAt > limitMs) return `a keeper tick has been running for ${Math.round((now - k.tickStartedAt) / 1000)} s`
  // The newest sign of life: the last finished tick or pass, or the start of this run (which may be long after the process started).
  const last = Math.max(k.lastTick ?? 0, k.startedAt ?? 0) || bootedAt
  if (now - last > limitMs) return role === 'keeper' ? `no keeper tick finished for ${Math.round((now - last) / 1000)} s` : `the indexer has not moved for ${Math.round((now - last) / 1000)} s`
  return null
}

/** A stalled loop cannot be fixed from inside the process, so only a run of looks in a row ends it (and Docker starts a fresh one). */
export class StallStrikes {
  private strikes = 0
  constructor(private readonly limit = 3) {}

  /** Record one look. True when the process should exit now. */
  observe(reason: string | null): boolean {
    this.strikes = reason ? this.strikes + 1 : 0
    return reason !== null && this.strikes >= this.limit
  }
}

// ---------------------------------------------------------------- item claims

export interface ClaimDeps {
  configured?: () => boolean
  reachable?: () => Promise<boolean>
  tryLock?: typeof tryLock
  releaseLock?: typeof releaseLock
  ttlMs?: number
}

/**
 * Item claims for a keeper: Redis when it answers. While Redis is unreachable this process is the only leader that can be working,
 * so it claims items in its own memory instead of freezing every execution until Redis is back.
 */
export function makeItemClaims(net: string, owner: string, deps: ClaimDeps = {}) {
  const configured = deps.configured ?? redisConfigured
  const reachable = deps.reachable ?? (async () => (await redis()) !== null)
  const lock = deps.tryLock ?? tryLock
  const unlock = deps.releaseLock ?? releaseLock
  const localClaims = new Set<string>()
  return {
    claimItem: async (key: string): Promise<boolean> => {
      if (configured() && (await reachable())) return lock(`item:${net}:${key}`, owner, deps.ttlMs ?? 90_000)
      if (localClaims.has(key)) return false
      localClaims.add(key)
      return true
    },
    releaseItem: async (key: string): Promise<void> => {
      localClaims.delete(key)
      if (configured()) await unlock(`item:${net}:${key}`, owner)
    },
  }
}

// ---------------------------------------------------------------- health answer

export interface HealthDeps {
  worker: Pick<Worker, 'health'>
  stalled: () => string | null
  uptimeSec: () => number
  redisConfigured?: () => boolean
  redisHealthy: () => Promise<boolean>
}

/** The /healthz answer. A stalled loop or a Redis that does not answer is a 503; a keeper that is switched off or misconfigured is healthy but `degraded`. */
export function healthResponse(req: Request, d: HealthDeps): Response | Promise<Response> {
  const url = new URL(req.url)
  if (url.pathname !== '/healthz') return new Response('not found', { status: 404 })
  const stuck = d.stalled()
  const h = d.worker.health()
  // Leader but not running: a missing key or contract address, or the work switched off. A restart does not fix that, so it is reported, not failed.
  const degraded = h.leader === true && h.running !== true && !h.paused ? (h.startError ?? 'not running') : null
  const body = { ...h, degraded, stalled: stuck, uptimeSec: d.uptimeSec() }
  const json = (ok: boolean, extra: Record<string, unknown>, status: number) => new Response(JSON.stringify({ ok, ...extra, ...body }), { status, headers: { 'content-type': 'application/json' } })
  // Healthy while the process loop is alive and, with Redis configured, Redis answers.
  if (stuck) return json(false, { reason: stuck }, 503)
  return (d.redisConfigured ?? redisConfigured)() ? d.redisHealthy().then((ok) => json(ok, ok ? {} : { reason: 'redis does not answer' }, ok ? 200 : 503)) : json(true, {}, 200)
}
