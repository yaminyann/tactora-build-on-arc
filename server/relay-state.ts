/**
 * What the relayer has to agree on when more than one API process runs it (server/relay.ts).
 *
 * One relayer wallet means one nonce sequence, one gas budget and one daily cap, however many API replicas serve requests. Kept in each
 * process's memory (the first version), two replicas hand out the same nonce, double the daily cap and let one client use each replica's
 * share of a limit. This module holds those four things behind one interface:
 *
 *   counters   a use counted in a window (the daily cap, a trader's hourly share, a client network's daily share), exact under load:
 *              the check and the count are one step, and a use that was never sent is given back
 *   sending    one sender at a time across every process, and the next nonce they share
 *   claims     "I am on this one" for a short time (a deposit being minted), so two replicas never submit the same one
 *
 * Two implementations. MemoryRelayState is this process alone (no REDIS_URL: one process cannot disagree with itself, and it is exactly
 * what the relayer did before). RedisRelayState keeps all of it in Redis and falls back to the memory one for any single call Redis cannot
 * answer, so a Redis outage degrades to "each replica on its own" instead of switching gasless off.
 */
import { randomUUID } from 'node:crypto'
import { claimKey, countDown, countOf, countUp, numberOf, raiseTo, redisConfigured, rkey, unclaimKey, WORKER_INSTANCE } from './redis'

/** One use taken from a counter. `release()` gives it back (once); it does nothing when the use was refused. */
export interface Reservation {
  ok: boolean
  /** Uses in the window including this one when it was granted, the full count when it was refused. */
  used: number
  /** When refused: seconds until the window resets. */
  retryAfterSec: number
  release(): Promise<void>
}

/** The relayer wallet's next nonce as the senders know it. Only ever read and written while holding the send turn. */
export interface NonceBook {
  /** The next nonce the senders expect, or null when none has been recorded (a fresh start: ask the chain). */
  peek(): Promise<number | null>
  /** `nonce` was used: the next sender starts above it. Never moves backwards. */
  used(nonce: number): Promise<void>
}

export interface RelayState {
  /** Takes one use of `bucket`/`who` in a fixed window, unless `limit` is already reached (then nothing is taken). */
  reserve(bucket: string, who: string, limit: number, windowMs: number): Promise<Reservation>
  /** Uses taken so far in the current window. */
  count(bucket: string, who: string): Promise<number>
  /** Runs `job` as the only sender. Throws RelayBusyError when the turn did not come in time. */
  exclusive<T>(job: (nonces: NonceBook) => Promise<T>): Promise<T>
  /** Takes `name` for `ttlMs`, or null when someone else holds it. The returned function lets it go. */
  claim(name: string, ttlMs: number): Promise<(() => Promise<void>) | null>
}

export class RelayBusyError extends Error {
  constructor() {
    super('the relayer is busy')
    this.name = 'RelayBusyError'
  }
}

const once = (fn: () => Promise<void>): (() => Promise<void>) => {
  let done = false
  return async () => {
    if (done) return
    done = true
    await fn()
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

// ---------------------------------------------------------------- this process only

interface Window {
  start: number
  windowMs: number
  count: number
}

const MAX_WINDOWS = 50_000

export class MemoryRelayState implements RelayState {
  private windows = new Map<string, Window>()
  private tail: Promise<unknown> = Promise.resolve()
  private next: number | null = null
  private claims = new Map<string, number>()
  private sweepAt = 0
  private readonly book: NonceBook = {
    peek: async () => this.next,
    used: async (nonce) => {
      this.next = Math.max(this.next ?? 0, nonce + 1)
    },
  }

  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string, windowMs: number, t: number): Window {
    const w = this.windows.get(key)
    if (w && t - w.start < w.windowMs) return w
    const fresh = { start: t, windowMs, count: 0 }
    this.windows.set(key, fresh)
    if (this.windows.size > 5000 && t >= this.sweepAt) {
      this.sweepAt = t + 30_000
      for (const [k, w] of this.windows) if (t - w.start >= w.windowMs) this.windows.delete(k)
    }
    // A flood of distinct keys cannot grow memory without bound: the oldest go first.
    while (this.windows.size > MAX_WINDOWS) {
      const oldest = this.windows.keys().next()
      if (oldest.done) break
      this.windows.delete(oldest.value)
    }
    return fresh
  }

  async reserve(bucket: string, who: string, limit: number, windowMs: number): Promise<Reservation> {
    const t = this.now()
    const key = `${bucket}:${who}`
    const w = this.live(key, windowMs, t)
    if (w.count >= limit) return { ok: false, used: w.count, retryAfterSec: Math.max(1, Math.ceil((w.start + w.windowMs - t) / 1000)), release: async () => {} }
    w.count += 1
    return {
      ok: true,
      used: w.count,
      retryAfterSec: 0,
      // `w` is the window the use was taken in: a use from an earlier window lowers only that one, never the count of the next.
      release: once(async () => {
        if (w.count > 0) w.count -= 1
      }),
    }
  }

  async count(bucket: string, who: string): Promise<number> {
    const w = this.windows.get(`${bucket}:${who}`)
    return w && this.now() - w.start < w.windowMs ? w.count : 0
  }

  exclusive<T>(job: (nonces: NonceBook) => Promise<T>): Promise<T> {
    const run = this.tail.then(() => job(this.book))
    this.tail = run.catch(() => undefined)
    return run
  }

  async claim(name: string, ttlMs: number): Promise<(() => Promise<void>) | null> {
    const t = this.now()
    const until = this.claims.get(name)
    if (until !== undefined && until > t) return null
    const mine = t + ttlMs
    this.claims.set(name, mine)
    if (this.claims.size > 5000) for (const [k, v] of this.claims) if (v <= t) this.claims.delete(k)
    return once(async () => {
      if (this.claims.get(name) === mine) this.claims.delete(name)
    })
  }
}

// ---------------------------------------------------------------- shared through Redis

/** The Redis operations the relayer needs. Each answers null when Redis cannot decide. Faked in tests; redisKv is the real one. */
export interface RelayKv {
  countUp(key: string, limit: number, windowMs: number): Promise<{ ok: boolean; used: number; ttlMs: number } | null>
  countDown(key: string): Promise<void>
  countOf(key: string): Promise<number | null>
  claim(key: string, owner: string, ttlMs: number): Promise<boolean | null>
  unclaim(key: string, owner: string): Promise<void>
  raiseTo(key: string, value: number, ttlMs: number): Promise<void>
  /** -1 when there is no number under the key. */
  numberOf(key: string): Promise<number | null>
}

export const redisKv: RelayKv = { countUp, countDown, countOf, claim: claimKey, unclaim: unclaimKey, raiseTo, numberOf }

/** How long the send turn may be held before another process may take it (a send is two or three RPC calls), and how long to wait for it. */
export const SEND_LOCK_TTL_MS = 30_000
export const SEND_LOCK_WAIT_MS = 20_000
/** The shared next nonce is a hint, not the truth (the chain is): it may expire, the senders then ask the chain. */
const NONCE_TTL_MS = 600_000

export interface RedisRelayOptions {
  lockTtlMs?: number
  lockWaitMs?: number
  pollMs?: number
}

export class RedisRelayState implements RelayState {
  private readonly local: MemoryRelayState
  private readonly lockTtlMs: number
  private readonly lockWaitMs: number
  private readonly pollMs: number

  constructor(
    private readonly net: string,
    private readonly kv: RelayKv = redisKv,
    now: () => number = Date.now,
    opts: RedisRelayOptions = {},
  ) {
    this.local = new MemoryRelayState(now)
    this.lockTtlMs = opts.lockTtlMs ?? SEND_LOCK_TTL_MS
    this.lockWaitMs = opts.lockWaitMs ?? SEND_LOCK_WAIT_MS
    this.pollMs = opts.pollMs ?? 40
  }

  private key(...parts: string[]): string {
    return rkey('relay', this.net, ...parts)
  }

  async reserve(bucket: string, who: string, limit: number, windowMs: number): Promise<Reservation> {
    const key = this.key(bucket, who)
    const r = await this.kv.countUp(key, limit, windowMs)
    if (!r) return this.local.reserve(bucket, who, limit, windowMs)
    return {
      ok: r.ok,
      used: r.used,
      retryAfterSec: r.ok ? 0 : Math.max(1, Math.ceil(r.ttlMs / 1000)),
      release: once(async () => {
        if (r.ok) await this.kv.countDown(key)
      }),
    }
  }

  async count(bucket: string, who: string): Promise<number> {
    return (await this.kv.countOf(this.key(bucket, who))) ?? this.local.count(bucket, who)
  }

  exclusive<T>(job: (nonces: NonceBook) => Promise<T>): Promise<T> {
    // This process takes its turn first, so only one request per process waits on Redis at a time.
    return this.local.exclusive(async (localBook) => {
      const lock = this.key('send-lock')
      const owner = `${WORKER_INSTANCE}:${randomUUID()}`
      const giveUp = Date.now() + this.lockWaitMs
      let held: boolean | null
      for (;;) {
        held = await this.kv.claim(lock, owner, this.lockTtlMs)
        if (held !== false) break
        if (Date.now() >= giveUp) throw new RelayBusyError()
        await sleep(this.pollMs + Math.random() * this.pollMs)
      }
      // Redis could not say: this process still sends one at a time, the chain settles any clash with another replica.
      if (held === null) return job(localBook)
      const nonceKey = this.key('nonce')
      const book: NonceBook = {
        peek: async () => {
          const shared = await this.kv.numberOf(nonceKey)
          const mine = await localBook.peek()
          const known = Math.max(shared !== null && shared >= 0 ? shared : -1, mine ?? -1)
          return known >= 0 ? known : null
        },
        used: async (nonce) => {
          await localBook.used(nonce)
          await this.kv.raiseTo(nonceKey, nonce + 1, NONCE_TTL_MS)
        },
      }
      try {
        return await job(book)
      } finally {
        await this.kv.unclaim(lock, owner)
      }
    })
  }

  async claim(name: string, ttlMs: number): Promise<(() => Promise<void>) | null> {
    const key = this.key('claim', name)
    const owner = `${WORKER_INSTANCE}:${randomUUID()}`
    const got = await this.kv.claim(key, owner, ttlMs)
    if (got === null) return this.local.claim(name, ttlMs)
    if (!got) return null
    return once(() => this.kv.unclaim(key, owner))
  }
}

/** The state for one network: shared through Redis when REDIS_URL is set, this process's own otherwise. */
export function relayStateFor(net: string, now?: () => number): RelayState {
  return redisConfigured() ? new RedisRelayState(net, redisKv, now) : new MemoryRelayState(now)
}
