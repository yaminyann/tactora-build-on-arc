/**
 * Background worker: runs the keeper or the indexer as its own process, apart from the API.
 *
 *   ROLE=keeper   KEEPER_NETWORK=arc|arc-testnet    bun run server/worker.ts     sends the order executions
 *   ROLE=indexer  INDEXER_NETWORK=arc|arc-testnet   bun run server/worker.ts     writes chain events to the database
 *
 * One worker serves one network. Run one keeper and one indexer per network: their locks, heartbeats, commands and
 * claims are named after the network, so testnet and mainnet cannot affect each other.
 *
 * Run as many copies as you like. With REDIS_URL set, the copies elect a leader: only the holder of the lock works,
 * the others wait and take over within the lock TTL if it stops (a crash, a lost network, a restart). A keeper also
 * claims each order for the moment it executes it, so two keepers can never send the same fill.
 *
 * Staying alive (a keeper that quietly stops is worse than one that crashes):
 *   - starting the work is retried with a growing, jittered pause when it fails or is not configured yet
 *   - a Redis outage does not stop a leader before its lock would have expired, and item claims fall back to this process
 *   - the process exits (and Docker restarts it) when the keeper loop is stalled: no tick finished for a long time, or one
 *     tick has been running far too long
 *   - SIGTERM and SIGINT stop the work, give the leader lock back and exit, so a standby takes over at once
 *   - an uncaught exception ends the process (restart policy), an unhandled rejection is logged and the worker goes on
 *
 * Every 5 seconds the worker publishes a heartbeat (status, leader flag, instance) that the API and the admin page
 * read. The admin page can pause a component or ask the leader to restart it. A small HTTP endpoint on
 * WORKER_HEALTH_PORT (default 3002) serves /healthz for the container health check.
 */
import { keeperStatus, startKeeper } from './keeper'
import { indexerStatus, startIndexer } from './indexer/runtime'
import { LeaderElection } from './leader'
import { isPaused, popCommand, publishHeartbeat, redis, redisConfigured, redisHealthy, releaseLock, tryLock } from './redis'
import { parseNetKey, scoped } from './networks'
import { redactSecrets } from './security'
import { retryDelay } from './scale'

interface Runnable {
  stop: () => void
}

interface Spec {
  name: string
  start: () => Promise<Runnable | null> | Runnable | null
  status: () => Record<string, unknown>
}

const HEARTBEAT_MS = 5_000
const POLL_MS = 2_000
const RETRY_BASE_MS = Number(process.env.WORKER_START_RETRY_MS) > 0 ? Number(process.env.WORKER_START_RETRY_MS) : 15_000
const RETRY_MAX_MS = 5 * 60_000
let lastHeartbeatOk = Date.now()

const safe = (e: unknown) => (e instanceof Error ? redactSecrets(e.message).slice(0, 200) : 'unknown error')

interface Worker {
  health: () => Record<string, unknown>
  shutdown: () => Promise<void>
}

async function run(spec: Spec): Promise<Worker> {
  let handle: Runnable | null = null
  let starting = false
  let paused = false
  let attempts = 0
  let startError: string | null = null
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let closing = false

  const clearRetry = () => {
    if (retryTimer) clearTimeout(retryTimer)
    retryTimer = null
  }

  const begin = async (): Promise<void> => {
    if (handle || starting || paused || closing) return
    starting = true
    clearRetry()
    try {
      handle = await spec.start()
      if (handle) {
        attempts = 0
        startError = null
      } else {
        // Disabled, or a key or address is missing: the status says why. Look again later, because settings can arrive after the start.
        startError = String(spec.status().lastError ?? (spec.status().notes as string[] | undefined)?.[0] ?? 'did not start')
      }
    } catch (e) {
      handle = null
      startError = safe(e)
      console.error(`[worker:${spec.name}] start failed: ${startError}`)
    } finally {
      starting = false
    }
    // Still leader and still not running: try again with a growing pause.
    if (!handle && !closing && !paused && election.isLeader) {
      attempts += 1
      const wait = retryDelay(attempts, RETRY_BASE_MS, RETRY_MAX_MS)
      console.warn(`[worker:${spec.name}] not running (${startError}); trying again in ${Math.round(wait / 1000)} s`)
      retryTimer = setTimeout(() => void begin(), wait)
      retryTimer.unref?.()
    }
  }
  const end = () => {
    clearRetry()
    attempts = 0
    try {
      handle?.stop()
    } catch (e) {
      console.error(`[worker:${spec.name}] stop failed: ${safe(e)}`)
    }
    handle = null
  }

  const election: LeaderElection = new LeaderElection(spec.name, (leader) => {
    console.log(`[worker:${spec.name}] ${leader ? 'became leader' : 'is standing by'}`)
    if (leader) void begin()
    else end()
  })

  const heartbeat = async () => {
    const leader = election.isLeader
    await publishHeartbeat(spec.name, { leader, paused, status: { ...spec.status(), running: leader && handle !== null && Boolean(spec.status().running), startError, startAttempts: attempts } })
    lastHeartbeatOk = Date.now()
  }

  const poll = async () => {
    const flag = await isPaused(spec.name)
    if (flag !== paused) {
      paused = flag
      console.log(`[worker:${spec.name}] ${paused ? 'paused by an operator' : 'resumed by an operator'}`)
      if (paused) {
        end()
        await election.yieldNow()
      }
    }
    if (paused || !election.isLeader) return
    const command = await popCommand(spec.name)
    if (command === 'restart') {
      console.log(`[worker:${spec.name}] restart requested`)
      end()
      await begin()
    }
  }

  election.start()
  const timers = [setInterval(() => void heartbeat().catch(() => undefined), HEARTBEAT_MS), setInterval(() => void poll().catch(() => undefined), POLL_MS)]
  for (const t of timers) t.unref()
  void heartbeat().catch(() => undefined)

  return {
    health: () => ({ component: spec.name, leader: election.isLeader, paused, running: handle !== null, startError, startAttempts: attempts, status: spec.status() }),
    shutdown: async () => {
      closing = true
      for (const t of timers) clearInterval(t)
      end()
      await election.stop().catch(() => undefined)
    },
  }
}

const role = process.env.ROLE
const lockOwner = `${process.env.HOSTNAME ?? 'local'}:${process.pid}`

if (role !== 'keeper' && role !== 'indexer') {
  console.error('[worker] Set ROLE=keeper or ROLE=indexer.')
  process.exit(1)
}

const net = parseNetKey(role === 'keeper' ? process.env.KEEPER_NETWORK : process.env.INDEXER_NETWORK)

// Item claims: Redis when it answers. While Redis is unreachable this process is the only leader that can be working, so it claims
// items in its own memory instead of freezing every execution until Redis is back.
const localClaims = new Set<string>()
const claimItem = async (key: string): Promise<boolean> => {
  if (redisConfigured() && (await redis()) !== null) return tryLock(`item:${net}:${key}`, lockOwner, 90_000)
  if (localClaims.has(key)) return false
  localClaims.add(key)
  return true
}
const releaseItem = async (key: string): Promise<void> => {
  localClaims.delete(key)
  if (redisConfigured()) await releaseLock(`item:${net}:${key}`, lockOwner)
}

const spec: Spec =
  role === 'keeper'
    ? {
        name: scoped('keeper', net),
        start: () => startKeeper(redisConfigured() ? { lockItem: claimItem, unlockItem: releaseItem } : {}),
        status: () => ({ ...keeperStatus(), network: net }),
      }
    : { name: scoped('indexer', net), start: () => startIndexer(), status: () => ({ ...indexerStatus(), network: net }) }

// ---------------------------------------------------------------- process-level safety
process.on('unhandledRejection', (reason) => console.error(`[worker:${role}@${net}] unhandled rejection: ${safe(reason)}`))
process.on('uncaughtException', (e) => {
  console.error(`[worker:${role}@${net}] uncaught exception, exiting so the container restarts: ${safe(e)}`)
  process.exit(1)
})

if (!redisConfigured()) console.warn(`[worker:${role}] REDIS_URL is not set: this worker runs alone, with no leader election and no admin heartbeat.`)
const worker = await run(spec)

/**
 * Whether the loop of this worker is stuck (a restart can fix it). Not stuck: a standby, a paused or disabled worker, one that is
 * still starting, one waiting for configuration.
 */
const STALL_MS = Math.max(60_000, Number(process.env.WORKER_STALL_MS) || 3 * 60_000)
const bootedAt = Date.now()
function stalled(): string | null {
  if (role !== 'keeper') return null
  const k = keeperStatus()
  if (!k.running) return null
  const now = Date.now()
  if (k.tickStartedAt && now - k.tickStartedAt > STALL_MS) return `a keeper tick has been running for ${Math.round((now - k.tickStartedAt) / 1000)} s`
  const last = k.lastTick ?? bootedAt
  if (now - last > STALL_MS) return `no keeper tick finished for ${Math.round((now - last) / 1000)} s`
  return null
}

// A stalled loop cannot be fixed from inside the process, so after three looks in a row the process ends and Docker starts a fresh one.
let stallStrikes = 0
setInterval(() => {
  const why = stalled()
  stallStrikes = why ? stallStrikes + 1 : 0
  if (why && stallStrikes >= 3) {
    console.error(`[worker:${role}@${net}] stalled (${why}); exiting so the container restarts`)
    process.exit(1)
  }
}, 20_000).unref()

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3002)
const server = Bun.serve({
  port,
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname !== '/healthz') return new Response('not found', { status: 404 })
    const stuck = stalled()
    const h = worker.health()
    // Leader but not running: a missing key or contract address, or the work switched off. A restart does not fix that, so it is reported, not failed.
    const degraded = h.leader === true && h.running !== true && !h.paused ? (h.startError ?? 'not running') : null
    const body = { ...h, degraded, stalled: stuck, uptimeSec: Math.round(process.uptime()) }
    const json = (ok: boolean, extra: Record<string, unknown>, status: number) => new Response(JSON.stringify({ ok, ...extra, ...body }), { status, headers: { 'content-type': 'application/json' } })
    // Healthy while the process loop is alive and, with Redis configured, Redis answers. A keeper that is switched off or misconfigured
    // is still healthy here (restarting would not fix it; `startError` says why). A stalled loop is not.
    if (stuck) return json(false, { reason: stuck }, 503)
    return redisConfigured() ? redisHealthy().then((ok) => json(ok, ok ? {} : { reason: 'redis does not answer' }, ok ? 200 : 503)) : json(true, {}, 200)
  },
})
console.log(`[worker:${role}@${net}] started (health on :${port}, redis ${redisConfigured() ? 'on' : 'off'}, heartbeat age ${Math.round((Date.now() - lastHeartbeatOk) / 1000)}s)`)

// ---------------------------------------------------------------- graceful shutdown
let shuttingDown = false
async function shutdown(signal: string) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`[worker:${role}@${net}] ${signal}: stopping, giving the leader lock back`)
  const force = setTimeout(() => process.exit(0), 10_000)
  force.unref?.()
  try {
    await worker.shutdown()
    await server.stop()
  } catch (e) {
    console.error(`[worker:${role}@${net}] shutdown error: ${safe(e)}`)
  }
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
