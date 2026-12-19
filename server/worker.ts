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
import { indexerStallView, indexerStatus, startIndexer } from './indexer/runtime'
import { redisConfigured, redisHealthy } from './redis'
import { parseNetKey, scoped } from './networks'
import { healthResponse, makeItemClaims, run, safe, StallStrikes, stalledReason, stallLimitMs, type Spec } from './worker-run'

const role = process.env.ROLE
const lockOwner = `${process.env.HOSTNAME ?? 'local'}:${process.pid}`

if (role !== 'keeper' && role !== 'indexer') {
  console.error('[worker] Set ROLE=keeper or ROLE=indexer.')
  process.exit(1)
}

const net = parseNetKey(role === 'keeper' ? process.env.KEEPER_NETWORK : process.env.INDEXER_NETWORK)

const { claimItem, releaseItem } = makeItemClaims(net, lockOwner)

const spec: Spec =
  role === 'keeper'
    ? {
        name: scoped('keeper', net),
        start: () => startKeeper({ singleLeader: true, ...(redisConfigured() ? { lockItem: claimItem, unlockItem: releaseItem } : {}) }),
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

const STALL_MS = stallLimitMs()
const bootedAt = Date.now()
const stalled = (): string | null => stalledReason(role, role === 'keeper' ? { ...keeperStatus() } : indexerStallView(), Date.now(), STALL_MS, bootedAt)

// A stalled loop cannot be fixed from inside the process, so after three looks in a row the process ends and Docker starts a fresh one.
const strikes = new StallStrikes(3)
setInterval(() => {
  const why = stalled()
  if (strikes.observe(why)) {
    console.error(`[worker:${role}@${net}] stalled (${why}); exiting so the container restarts`)
    process.exit(1)
  }
}, 20_000).unref()

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3002)
const server = Bun.serve({
  port,
  fetch: (req) => healthResponse(req, { worker, stalled, uptimeSec: () => Math.round(process.uptime()), redisHealthy }),
})
console.log(`[worker:${role}@${net}] started (health on :${port}, redis ${redisConfigured() ? 'on' : 'off'}, heartbeat age ${Math.round((Date.now() - worker.heartbeatAt()) / 1000)}s)`)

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
