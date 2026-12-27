/**
 * Small, dependency-free building blocks used to keep the backend cheap under load:
 * a TTL cache with request coalescing, a fixed-window rate limiter, keeper sharding,
 * per-item exponential backoff, and batching helpers.
 */
import { getJson, redisConfigured, rkey, setJson } from './redis'

/** Caches successful loads for `ttlMs` and shares one in-flight load between concurrent callers. */
export class TtlCache<T> {
  private entries = new Map<string, { value: T; expires: number }>()
  private inflight = new Map<string, Promise<T>>()

  /**
   * `sharedName` adds a Redis tier (only when REDIS_URL is set): a value fetched by one API replica is reused by the
   * others and survives a restart. The value must be JSON-serialisable. Without Redis it is plain in-memory caching.
   */
  constructor(
    private ttlMs: number,
    private maxEntries = 500,
    private sharedName?: string,
  ) {}

  async get(key: string, loader: () => Promise<T>, now = Date.now()): Promise<T> {
    const hit = this.entries.get(key)
    if (hit && hit.expires > now) return hit.value
    const pending = this.inflight.get(key)
    if (pending) return pending
    const sharedKey = this.sharedName && redisConfigured() ? rkey('cache', this.sharedName, key) : null
    const p = (async () => {
      if (sharedKey) {
        const shared = await getJson<T>(sharedKey)
        if (shared !== null) return { value: shared, fromShared: true }
      }
      return { value: await loader(), fromShared: false }
    })()
      .then(({ value, fromShared }) => {
        this.entries.set(key, { value, expires: Date.now() + this.ttlMs })
        if (sharedKey && !fromShared) void setJson(sharedKey, value, this.ttlMs)
        this.evict()
        return value
      })
      .finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  get size(): number {
    return this.entries.size
  }

  /** Forgets everything held in memory (the shared tier expires on its own within seconds). Returns how many entries went. */
  clear(): number {
    const n = this.entries.size
    this.entries.clear()
    return n
  }

  private evict() {
    if (this.entries.size <= this.maxEntries) return
    const now = Date.now()
    for (const [k, v] of this.entries) if (v.expires <= now) this.entries.delete(k)
    // Still over the cap: drop the oldest insertions.
    while (this.entries.size > this.maxEntries) {
      const first = this.entries.keys().next().value
      if (first === undefined) break
      this.entries.delete(first)
    }
  }
}

/**
 * Answers at once from memory while one refresh runs behind it, so a thousand visitors asking for the same thing cost one
 * load. Younger than `freshMs`: served as it is. Older, up to `staleMs`: served at once and refreshed in the background.
 * Older still, or never loaded: the callers wait for one shared load, and the old answer stands in if that load fails.
 * A failed load is not repeated for two seconds, so a source that is down is not asked once per visitor.
 */
export class SwrCache {
  private readonly entries = new Map<string, { value: unknown; at: number }>()
  private readonly inflight = new Map<string, Promise<unknown>>()
  private readonly failed = new Map<string, { at: number; error: unknown }>()

  constructor(
    private readonly maxEntries = 2_000,
    private readonly now: () => number = Date.now,
  ) {}

  async get<T>(key: string, ttl: { freshMs: number; staleMs: number }, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key) as { value: T; at: number } | undefined
    const age = hit ? this.now() - hit.at : Number.POSITIVE_INFINITY
    if (hit && age < ttl.freshMs) return hit.value
    const failure = this.failed.get(key)
    if (failure && this.now() - failure.at < 2_000) {
      if (hit) return hit.value
      throw failure.error
    }
    if (hit && age < ttl.staleMs) {
      this.refresh(key, load).catch(() => undefined)
      return hit.value
    }
    try {
      return await this.refresh(key, load)
    } catch (e) {
      if (hit) return hit.value
      throw e
    }
  }

  get size(): number {
    return this.entries.size
  }

  private refresh<T>(key: string, load: () => Promise<T>): Promise<T> {
    const running = this.inflight.get(key) as Promise<T> | undefined
    if (running) return running
    const p = load()
      .then((value) => {
        this.failed.delete(key)
        this.entries.delete(key)
        this.entries.set(key, { value, at: this.now() })
        while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value as string)
        return value
      })
      .catch((error: unknown) => {
        if (this.failed.size > this.maxEntries) this.failed.clear()
        this.failed.set(key, { at: this.now(), error })
        throw error
      })
      .finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }
}

/** Fixed-window limiter: at most `limit` requests per `windowMs` per key. */
export class RateLimiter {
  private windows = new Map<string, { start: number; count: number }>()

  constructor(
    private limit: number,
    private windowMs: number,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const w = this.windows.get(key)
    if (!w || now - w.start >= this.windowMs) {
      this.windows.set(key, { start: now, count: 1 })
      this.sweep(now)
      return true
    }
    if (w.count >= this.limit) return false
    w.count += 1
    return true
  }

  /** Seconds until the key's window resets (for Retry-After). */
  retryAfter(key: string, now = Date.now()): number {
    const w = this.windows.get(key)
    return w ? Math.max(1, Math.ceil((w.start + this.windowMs - now) / 1000)) : 1
  }

  private sweep(now: number) {
    if (this.windows.size < 5000) return
    for (const [k, w] of this.windows) if (now - w.start >= this.windowMs) this.windows.delete(k)
    // Hard cap so a flood of distinct keys cannot grow memory without bound.
    while (this.windows.size > 50_000) {
      const oldest = this.windows.keys().next().value
      if (oldest === undefined) break
      this.windows.delete(oldest)
    }
  }
}

/** Deterministic split of work across keeper instances: each id belongs to exactly one shard. */
export function inShard(id: bigint, shardIndex: number, shardCount: number): boolean {
  if (shardCount <= 1) return true
  return Number(id % BigInt(shardCount)) === shardIndex
}

/** Exponential backoff per key. A key is skipped until its `until` time passes. */
/** Growing pause with jitter (attempt 1 waits about `base`, doubling to `max`), so restarting workers do not hit an RPC in the same instant. */
export function retryDelay(attempt: number, base = 1_000, max = 60_000, rand: () => number = Math.random): number {
  return Math.min(max, base * 2 ** Math.max(0, attempt - 1)) + Math.floor(rand() * Math.min(base, 5_000))
}

export class Backoff {
  private state = new Map<string, { fails: number; until: number }>()

  constructor(
    private baseMs = 30_000,
    private maxMs = 10 * 60_000,
  ) {}

  ready(key: string, now = Date.now()): boolean {
    const s = this.state.get(key)
    return !s || s.until <= now
  }

  fail(key: string, now = Date.now()): number {
    const fails = (this.state.get(key)?.fails ?? 0) + 1
    const delay = Math.min(this.maxMs, this.baseMs * 2 ** (fails - 1))
    this.state.set(key, { fails, until: now + delay })
    return delay
  }

  clear(key: string) {
    this.state.delete(key)
  }

  get size(): number {
    return this.state.size
  }

  /** Items that keep failing, worst first: what an operator should look at ("Attention needed"). */
  stuck(minFails = 3, now = Date.now(), limit = 20): { key: string; fails: number; retryInMs: number }[] {
    const out: { key: string; fails: number; retryInMs: number }[] = []
    for (const [key, v] of this.state) if (v.fails >= minFails) out.push({ key, fails: v.fails, retryInMs: Math.max(0, v.until - now) })
    return out.sort((a, b) => b.fails - a.fails).slice(0, limit)
  }
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/** Runs `fn` over `items` with at most `limit` in flight, preserving result order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++
      if (i >= items.length) return
      results[i] = await fn(items[i])
    }
  })
  await Promise.all(workers)
  return results
}

/** Rolling counters exposed on /metrics. */
export const metrics = {
  startedAt: Date.now(),
  http: { requests: 0, rateLimited: 0, cacheHits: 0, cacheMisses: 0, upstreamErrors: 0 },
  keeper: {
    ticks: 0,
    lastTickMs: 0,
    openOrders: 0,
    openDcas: 0,
    rpcMulticalls: 0,
    executed: 0,
    failedExecutions: 0,
    skippedBackoff: 0,
    maintenanceCalls: 0,
    skippedUnprofitable: 0,
    standbyWaiting: 0,
    txSent: 0,
    wakeups: 0,
    batches: 0,
    providerFallbacks: 0,
    txFailed: 0,
    /** Transactions sent again with a higher fee because the first was not mined in time. */
    txReplaced: 0,
    /** Open orders and plans not read in a tick because their trigger or due time is far off (keeper-prefilter.ts). */
    prefilterSkipped: 0,
    consecutiveTickErrors: 0,
    /** Keeper wallet balance in whole USDC, or -1 until first read. */
    balanceUsdc: -1,
    /** Unix ms of the last tick that finished without throwing, 0 if none yet. */
    lastOkTickAt: 0,
  },
}
