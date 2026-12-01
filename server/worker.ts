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
 * Every 5 seconds the worker publishes a heartbeat (status, leader flag, instance) that the API and the admin page
 * read. The admin page can pause a component or ask the leader to restart it. A small HTTP endpoint on
 * WORKER_HEALTH_PORT (default 3002) serves /healthz for the container health check.
 */
import { keeperStatus, startKeeper } from './keeper'
import { indexerStatus, startIndexer } from './indexer/runtime'
import { LeaderElection } from './leader'
import { isPaused, popCommand, publishHeartbeat, redisConfigured, redisHealthy, releaseLock, tryLock } from './redis'
import { parseNetKey, scoped } from './networks'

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
let lastHeartbeatOk = Date.now()

async function run(spec: Spec): Promise<{ health: () => Record<string, unknown> }> {
  let handle: Runnable | null = null
  let starting = false
  let paused = false

  const begin = async () => {
    if (handle || starting || paused) return
    starting = true
    try {
      handle = await spec.start()
    } finally {
      starting = false
    }
  }
  const end = () => {
    handle?.stop()
    handle = null
  }

  const election = new LeaderElection(spec.name, (leader) => {
    console.log(`[worker:${spec.name}] ${leader ? 'became leader' : 'is standing by'}`)
    if (leader) void begin()
    else end()
  })

  // Item locks only matter to the keeper; they live in the same Redis as the leader lock.
  const heartbeat = async () => {
    const leader = election.isLeader
    await publishHeartbeat(spec.name, { leader, paused, status: { ...spec.status(), running: leader && handle !== null && Boolean(spec.status().running) } })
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
  setInterval(() => void heartbeat().catch(() => undefined), HEARTBEAT_MS).unref()
  setInterval(() => void poll().catch(() => undefined), POLL_MS).unref()
  void heartbeat()

  return {
    health: () => ({ component: spec.name, leader: election.isLeader, paused, running: handle !== null, status: spec.status() }),
  }
}

const role = process.env.ROLE
const lockOwner = `${process.env.HOSTNAME ?? 'local'}:${process.pid}`

if (role !== 'keeper' && role !== 'indexer') {
  console.error('[worker] Set ROLE=keeper or ROLE=indexer.')
  process.exit(1)
}

const net = parseNetKey(role === 'keeper' ? process.env.KEEPER_NETWORK : process.env.INDEXER_NETWORK)

const spec: Spec =
  role === 'keeper'
    ? {
        name: scoped('keeper', net),
        start: () =>
          startKeeper(
            redisConfigured()
              ? {
                  lockItem: (key) => tryLock(`item:${net}:${key}`, lockOwner, 90_000),
                  unlockItem: (key) => releaseLock(`item:${net}:${key}`, lockOwner),
                }
              : {},
          ),
        status: () => ({ ...keeperStatus(), network: net }),
      }
    : { name: scoped('indexer', net), start: () => startIndexer(), status: () => ({ ...indexerStatus(), network: net }) }

if (!redisConfigured()) console.warn(`[worker:${role}] REDIS_URL is not set: this worker runs alone, with no leader election and no admin heartbeat.`)
const worker = await run(spec)

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3002)
Bun.serve({
  port,
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname !== '/healthz') return new Response('not found', { status: 404 })
    // Healthy while the process loop is alive and, with Redis configured, Redis answers. A keeper that is switched off
    // or misconfigured is still healthy here: restarting the container would not fix it, the admin page shows why.
    return redisConfigured()
      ? redisHealthy().then((ok) => new Response(JSON.stringify({ ok, ...worker.health() }), { status: ok ? 200 : 503, headers: { 'content-type': 'application/json' } }))
      : new Response(JSON.stringify({ ok: true, ...worker.health() }), { headers: { 'content-type': 'application/json' } })
  },
})
console.log(`[worker:${role}@${net}] started (health on :${port}, redis ${redisConfigured() ? 'on' : 'off'}, heartbeat age ${Math.round((Date.now() - lastHeartbeatOk) / 1000)}s)`)
