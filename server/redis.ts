/**
 * Optional Redis, through Bun's built-in client (no package). Off unless REDIS_URL is set. Every helper degrades to a
 * harmless answer when Redis is missing or down, so a single-node setup and a Redis outage both keep working:
 *   - shared cache and rate limits fall back to this process's memory,
 *   - a lock is "won" when there is nothing to coordinate with (one process cannot double-run),
 *   - status heartbeats and admin commands simply report "no worker data".
 *
 * What Redis is used for here:
 *   leader locks      only one keeper (and one indexer) works at a time; a standby takes over within the lock TTL
 *   item locks        one keeper holds an order while it executes it, so two keepers never send the same fill
 *   heartbeats        workers publish status; the API and the admin page read it
 *   commands          the admin page asks a worker to restart or pause
 *   shared state      admin sessions, rate limits and a response cache that survive restarts and span API replicas
 */
import { RedisClient } from 'bun'
import { redactSecrets } from './security'

const PREFIX = process.env.REDIS_PREFIX ?? 'tactora'
export const rkey = (...parts: string[]) => [PREFIX, ...parts].join(':')

let client: RedisClient | null = null
let connecting: Promise<RedisClient | null> | null = null
let lastFailure = 0
let lastError: string | null = null

export function redisConfigured(): boolean {
  return Boolean(process.env.REDIS_URL)
}

export function redisLastError(): string | null {
  return lastError
}

/** Closes the connection and forgets every failure. For tests, which point the client at different servers in one process. */
export function resetRedis(): void {
  try {
    client?.close()
  } catch {
    /* already closed */
  }
  client = null
  connecting = null
  lastFailure = 0
  lastError = null
}

/** The connected client, or null when Redis is not configured or cannot be reached (retried every 10 seconds). */
export async function redis(): Promise<RedisClient | null> {
  const url = process.env.REDIS_URL
  if (!url) return null
  if (client?.connected) return client
  if (connecting) return connecting
  if (Date.now() - lastFailure < 10_000) return null
  connecting = (async () => {
    try {
      const c = new RedisClient(url, { connectionTimeout: 5000, autoReconnect: true, maxRetries: 5 })
      await c.connect()
      client = c
      lastError = null
      return c
    } catch (e) {
      lastFailure = Date.now()
      lastError = e instanceof Error ? redactSecrets(e.message).slice(0, 200) : 'could not connect'
      return null
    } finally {
      connecting = null
    }
  })()
  return connecting
}

const TIMED_OUT = 'Redis did not answer in time'

/** How long one command may take (REDIS_COMMAND_TIMEOUT_MS, default 3 s) before Redis counts as not answering. */
const commandTimeoutMs = (): number => Math.max(50, Number(process.env.REDIS_COMMAND_TIMEOUT_MS) || 3000)

/**
 * One command with a deadline. A Redis that is frozen (a stopped container, a network that drops packets without refusing them) keeps
 * the connection open and never answers, so without a deadline every caller waits for ever: the election, the rate limiter, a health
 * check. On a timeout the connection is dropped, so the next call reconnects (after the usual short pause) instead of queueing behind it.
 */
async function sendWithDeadline(c: RedisClient, command: string, args: string[]): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      c.send(command, args),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(TIMED_OUT)), commandTimeoutMs())
      }),
    ])
  } catch (e) {
    if (e instanceof Error && e.message === TIMED_OUT && client === c) {
      client = null
      lastFailure = Date.now()
      try {
        c.close()
      } catch {
        /* already closed */
      }
    }
    throw e
  } finally {
    clearTimeout(timer)
  }
}

/** True when Redis answers a PING. */
export async function redisHealthy(): Promise<boolean> {
  const c = await redis()
  if (!c) return false
  try {
    return (await sendWithDeadline(c, 'PING', [])) === 'PONG'
  } catch (e) {
    lastError = e instanceof Error ? redactSecrets(e.message).slice(0, 200) : 'command failed'
    return false
  }
}

async function cmd(command: string, args: (string | number)[]): Promise<unknown> {
  const c = await redis()
  if (!c) return null
  try {
    return await sendWithDeadline(c, command, args.map(String))
  } catch (e) {
    lastError = e instanceof Error ? redactSecrets(e.message).slice(0, 200) : 'command failed'
    return null
  }
}

export async function getJson<T>(key: string): Promise<T | null> {
  const raw = await cmd('GET', [key])
  if (typeof raw !== 'string') return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

export async function setJson(key: string, value: unknown, ttlMs: number): Promise<void> {
  await cmd('SET', [key, JSON.stringify(value), 'PX', Math.max(1, Math.floor(ttlMs))])
}

export async function delKey(key: string): Promise<void> {
  await cmd('DEL', [key])
}

/** Atomically reads and removes a key (single-use values such as sign-in challenges). */
export async function takeJson<T>(key: string): Promise<T | null> {
  const raw = await cmd('GETDEL', [key])
  if (typeof raw !== 'string') return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

// ---------- locks ----------

/** Takes the lock if it is free. Without Redis there is nothing to coordinate with, so the answer is yes. */
export async function tryLock(name: string, owner: string, ttlMs: number): Promise<boolean> {
  if (!redisConfigured()) return true
  const res = await cmd('SET', [rkey('lock', name), owner, 'NX', 'PX', Math.floor(ttlMs)])
  return res === 'OK'
}

const RENEW = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end"
const RELEASE = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end"

/** Extends a lock this owner still holds. False means it was lost (expired or taken). */
export async function renewLock(name: string, owner: string, ttlMs: number): Promise<boolean> {
  if (!redisConfigured()) return true
  const res = await cmd('EVAL', [RENEW, 1, rkey('lock', name), owner, Math.floor(ttlMs)])
  return Number(res) === 1
}

export async function releaseLock(name: string, owner: string): Promise<void> {
  if (!redisConfigured()) return
  await cmd('EVAL', [RELEASE, 1, rkey('lock', name), owner])
}

/** Who holds a lock right now, or null. */
export async function lockHolder(name: string): Promise<string | null> {
  const raw = await cmd('GET', [rkey('lock', name)])
  return typeof raw === 'string' ? raw : null
}

// ---------- rate limit ----------

/** Fixed-window counter shared by every API replica. Returns null when Redis cannot decide, so the caller uses its own. */
export async function sharedAllow(bucket: string, who: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfter: number } | null> {
  const key = rkey('rl', bucket, who)
  const n = await cmd('INCR', [key])
  if (typeof n !== 'number') return null
  if (n === 1) await cmd('PEXPIRE', [key, Math.floor(windowMs)])
  if (n <= limit) return { allowed: true, retryAfter: 0 }
  const ttl = await cmd('PTTL', [key])
  return { allowed: false, retryAfter: Math.max(1, Math.ceil((typeof ttl === 'number' && ttl > 0 ? ttl : windowMs) / 1000)) }
}

// ---------- heartbeats and commands ----------

export type Component = 'keeper' | 'indexer'
/** A worker is named by kind and network (for example keeper@arc), so testnet and mainnet never share a lock, a heartbeat or a command. */
export type WorkerId = string
export const WORKER_INSTANCE = `${process.env.HOSTNAME ?? 'local'}:${process.pid}`
/** When this process started, to the second. A container restart keeps its hostname and often its pid, so only this tells two runs apart (the watchdog counts them). */
export const BOOTED_AT = Math.round((Date.now() - process.uptime() * 1000) / 1000) * 1000

export interface Heartbeat<T = Record<string, unknown>> {
  at: number
  instance: string
  /** Start time of the publishing process. Absent in heartbeats written before this field existed. */
  bootedAt?: number
  leader: boolean
  paused: boolean
  status: T
}

/** A worker publishes its status; it expires after 30 seconds, so a dead worker shows as missing, never as healthy. */
export async function publishHeartbeat(component: WorkerId, hb: Omit<Heartbeat, 'at' | 'instance' | 'bootedAt'>): Promise<void> {
  await setJson(rkey('hb', component), { ...hb, at: Date.now(), instance: WORKER_INSTANCE, bootedAt: BOOTED_AT }, 30_000)
}

export async function readHeartbeat(component: WorkerId): Promise<(Heartbeat & { ageSec: number }) | null> {
  const hb = await getJson<Heartbeat>(rkey('hb', component))
  return hb ? { ...hb, ageSec: Math.max(0, Math.round((Date.now() - hb.at) / 1000)) } : null
}

export type WorkerCommand = 'restart' | 'pause' | 'resume'
export const COMMANDS: readonly WorkerCommand[] = ['restart', 'pause', 'resume']

export async function pushCommand(component: WorkerId, command: WorkerCommand): Promise<boolean> {
  const res = await cmd('LPUSH', [rkey('cmd', component), command])
  await cmd('EXPIRE', [rkey('cmd', component), 300])
  return typeof res === 'number'
}

/** The next command for this component, or null. Only the leader should call it. */
export async function popCommand(component: WorkerId): Promise<WorkerCommand | null> {
  const raw = await cmd('RPOP', [rkey('cmd', component)])
  return typeof raw === 'string' && (COMMANDS as readonly string[]).includes(raw) ? (raw as WorkerCommand) : null
}

// ---------- operator flags ----------

/** A component an operator paused from the admin page. Every worker of that kind reads it, so a pause holds across restarts. */
export async function setPaused(component: WorkerId, paused: boolean): Promise<void> {
  if (paused) await cmd('SET', [rkey('flag', 'paused', component), '1'])
  else await cmd('DEL', [rkey('flag', 'paused', component)])
}

export async function isPaused(component: WorkerId): Promise<boolean> {
  const raw = await cmd('GET', [rkey('flag', 'paused', component)])
  return raw === '1'
}
