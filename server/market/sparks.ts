/**
 * The day line, high and low of the listed markets, kept ready for the Markets page, the Trade header and the Agent.
 *
 * One token's candles are one GeckoTerminal call, and without a key only about 5 calls a minute are answered. Asking when a
 * page was opened left most rows blank. So the API reads the markets one at a time in the background, the longest waiting
 * first, keeps the last hourly candles of each (on disk, and in Redis for several replicas) and works the numbers out when
 * asked. A chart somebody opens fills its market too. Real pool candles only: a market that was never read has no numbers,
 * and one read too long ago is not shown.
 */
import fs from 'node:fs'
import path from 'node:path'
import { dayStats, type DayCandle, type DayStats } from '../../src/lib/dayStats'
import { claimKey, getJson, redisConfigured, renewLock, rkey, setJson, WORKER_INSTANCE } from '../redis'
import { CHART_RESERVE } from './board'
import { bucketCandles, ChartBusyError, type DexCandle, type DexData, type Timeframe } from './dex'

/** A market is read again after this long while pages ask for markets, and after the longer time when nobody does. */
const FRESH_MS = 20 * 60_000
const IDLE_FRESH_MS = 60 * 60_000
const DEMAND_MS = 15 * 60_000
/** Candles older than this give no numbers. */
const MAX_AGE_MS = 6 * 60 * 60_000
/** A market whose candles could not be had (no pool, an upstream error) waits this long before the next try. */
const RETRY_MS = 10 * 60_000
/** How often the chain's pool list (the volume figure) gets a turn in the same budget. */
const NETWORK_EVERY_MS = 15 * 60_000
/** Hourly bars kept per market: the day, the bar before it, and room for a pool that trades rarely. */
const KEEP_BARS = 48
/** A bound on memory and on the file: far more than the listed markets, so only charts of odd tokens are ever dropped. */
const MAX_RECORDS = 1_000
const TICK_MS = 5_000
const LOCK_MS = 30_000
const LOCK = 'spark-warmer'

export interface SparkRecord {
  /** When the candles were read (ms). */
  at: number
  candles: DayCandle[]
}

export interface SparkMarket {
  token: string
  priceUsd: number
}

/** What several API replicas share through Redis, so only one of them spends the budget and all of them can answer. */
export interface SparkShared {
  get(key: string): Promise<SparkRecord | null>
  set(key: string, record: SparkRecord, ttlMs: number): Promise<void>
  /** Whether this process should do the background reading now. */
  lead(): Promise<boolean>
}

export function redisSparkShared(): SparkShared | undefined {
  if (!redisConfigured()) return undefined
  let held = false
  return {
    get: (key) => getJson<SparkRecord>(rkey('spark', key)),
    set: (key, record, ttlMs) => setJson(rkey('spark', key), record, ttlMs),
    async lead() {
      if (held && (await renewLock(LOCK, WORKER_INSTANCE, LOCK_MS))) return true
      const got = await claimKey(rkey('lock', LOCK), WORKER_INSTANCE, LOCK_MS)
      held = got === true
      // `null` means Redis cannot say: read anyway, one process is the usual case.
      return got !== false
    },
  }
}

type SparkDex = Pick<DexData, 'candles' | 'pool' | 'networkPools' | 'hasFreeCall'>

export interface SparkStoreOptions {
  /** Where the candles are kept between restarts. */
  file?: string
  shared?: SparkShared
  now?: () => number
}

const EMPTY: DayStats = { points: [], high: null, low: null }
const keyOf = (chainId: number, token: string) => `${chainId}:${token.toLowerCase()}`

const usable = (r: SparkRecord | null | undefined): r is SparkRecord =>
  typeof r?.at === 'number' && Array.isArray(r.candles) && r.candles.every((c) => [c?.time, c?.high, c?.low, c?.close].every((v) => typeof v === 'number' && Number.isFinite(v)))

export class SparkStore {
  private records = new Map<string, SparkRecord>()
  private retryAt = new Map<string, number>()
  private askedShared = new Map<string, number>()
  private demandAt = 0
  private networkAt = 0
  private stepping = false
  private timer: ReturnType<typeof setInterval> | undefined
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private readonly now: () => number
  private readonly file: string | undefined
  private readonly shared: SparkShared | undefined

  constructor(
    private readonly dex: SparkDex,
    opts: SparkStoreOptions = {},
  ) {
    this.now = opts.now ?? (() => Date.now())
    this.file = opts.file
    this.shared = opts.shared
    this.load()
  }

  /** Every candle list DexData reads, for any page, ends up here, so a chart somebody opened fills its market too. */
  offer(chainId: number, token: string, tf: Timeframe, candles: DexCandle[]): void {
    // Only bars of an hour or finer tell a day's high and low. 300 one-minute bars may not even reach back a whole day.
    if (tf !== '5m' && tf !== '15m' && tf !== '1h') return
    const hourly = tf === '1h' ? candles : bucketCandles(candles, 3600)
    const record: SparkRecord = { at: this.now(), candles: hourly.slice(-KEEP_BARS).map(({ time, high, low, close }) => ({ time, high, low, close })) }
    const key = keyOf(chainId, token)
    this.records.set(key, record)
    if (this.records.size > MAX_RECORDS) this.records.delete(this.records.keys().next().value as string)
    this.retryAt.delete(key)
    this.scheduleSave()
    void this.shared?.set(key, record, MAX_AGE_MS).catch(() => undefined)
  }

  /** The day's line and range of one market, or null when it has not been read recently enough (or has no candles). */
  async read(chainId: number, token: string, price?: number | null): Promise<DayStats | null> {
    const record = await this.lookup(keyOf(chainId, token))
    if (!record || this.now() - record.at > MAX_AGE_MS) return null
    const stats = dayStats(record.candles, this.now() / 1000, price)
    return stats.high === null ? null : stats
  }

  /** All the listed markets at once (the Markets page). `waiting` are not read yet: the background will get to them. */
  async many(chainId: number, markets: SparkMarket[]): Promise<{ sparks: Record<string, DayStats>; waiting: string[] }> {
    this.demandAt = this.now()
    const found = await Promise.all(markets.map(async (m) => ({ token: m.token.toLowerCase(), stats: await this.read(chainId, m.token, m.priceUsd) })))
    const sparks: Record<string, DayStats> = {}
    const waiting: string[] = []
    for (const { token, stats } of found) {
      if (stats) sparks[token] = stats
      else if (this.unread(keyOf(chainId, token))) waiting.push(token)
    }
    return { sparks, waiting }
  }

  /** One market: what is kept, else read now if a call is free. `busy` means: ask again in a while. */
  async one(chainId: number, token: string): Promise<DayStats & { busy?: boolean }> {
    this.demandAt = this.now()
    const price = await this.dex.pool(chainId, token).then(
      (p) => p?.priceUsd ?? null,
      () => null,
    )
    const kept = await this.read(chainId, token, price)
    if (kept) return kept
    try {
      const out = await this.dex.candles(chainId, token, '1h', { reserve: CHART_RESERVE })
      return out ? dayStats(out.candles, this.now() / 1000, price) : EMPTY
    } catch {
      return { ...EMPTY, busy: true }
    }
  }

  /**
   * One background step: read the market that has waited longest, if it is due and a free call is there. It never spends
   * the keyed (CoinGecko) allowance on its own: that stays for the charts people open.
   */
  async tick(chainId: number, markets: SparkMarket[] | (() => Promise<SparkMarket[]>)): Promise<void> {
    if (this.shared && !(await this.shared.lead())) return
    if (!this.dex.hasFreeCall(CHART_RESERVE)) return
    const now = this.now()
    if (now - this.networkAt >= NETWORK_EVERY_MS) {
      this.networkAt = now
      await this.dex.networkPools(chainId, CHART_RESERVE).catch(() => undefined)
      return
    }
    const due = now - this.demandAt < DEMAND_MS ? FRESH_MS : IDLE_FRESH_MS
    let next: string | undefined
    let oldest = Number.POSITIVE_INFINITY
    for (const m of typeof markets === 'function' ? await markets() : markets) {
      const key = keyOf(chainId, m.token)
      if ((this.retryAt.get(key) ?? 0) > now) continue
      // Never read counts as the oldest; among those the list's own order (busiest first) stands.
      const at = this.records.get(key)?.at ?? 0
      if (now - at >= due && at < oldest) {
        oldest = at
        next = m.token
      }
    }
    if (!next) return
    const key = keyOf(chainId, next)
    try {
      const out = await this.dex.candles(chainId, next, '1h', { reserve: CHART_RESERVE })
      if (!out || out.stale) this.retryAt.set(key, now + RETRY_MS)
      // A read from DexData's own cache does not pass through the hook: take it from here.
      else if (now - (this.records.get(key)?.at ?? 0) >= due) this.offer(chainId, next, '1h', out.candles)
    } catch (e) {
      // A refusal for the rate limit is not the market's fault: it stays first in line.
      if (!(e instanceof ChartBusyError)) this.retryAt.set(key, now + RETRY_MS)
    }
  }

  /** Starts the background reading once; the first page that asks for markets does it. */
  start(chainId: number, markets: () => Promise<SparkMarket[]>, everyMs = TICK_MS): void {
    if (this.timer) return
    this.demandAt = this.now()
    // The page that starts this asks for the pool list itself; the day lines go first here.
    this.networkAt = this.now()
    this.timer = setInterval(() => {
      if (this.stepping) return
      this.stepping = true
      void this.tick(chainId, markets)
        .catch(() => undefined)
        .finally(() => {
          this.stepping = false
        })
    }, everyMs)
    this.timer.unref?.()
  }

  /** Stops the background reading and writes what is kept. */
  stop(): void {
    clearInterval(this.timer)
    this.timer = undefined
    clearTimeout(this.saveTimer)
    this.saveTimer = undefined
    this.save()
  }

  private unread(key: string): boolean {
    if ((this.retryAt.get(key) ?? 0) > this.now()) return false
    const record = this.records.get(key)
    return !record || this.now() - record.at > MAX_AGE_MS
  }

  /** This process's record, or a newer one another replica left in Redis (asked at most every half minute per market). */
  private async lookup(key: string): Promise<SparkRecord | undefined> {
    const mine = this.records.get(key)
    const now = this.now()
    if (!this.shared || (mine && now - mine.at <= FRESH_MS) || now - (this.askedShared.get(key) ?? 0) < 30_000) return mine
    // Asked about for any address a caller sends, so it must not grow without end.
    if (this.askedShared.size > MAX_RECORDS * 2) this.askedShared.clear()
    this.askedShared.set(key, now)
    const theirs = await this.shared.get(key).catch(() => null)
    if (!usable(theirs) || (mine && theirs.at <= mine.at)) return mine
    this.records.set(key, theirs)
    return theirs
  }

  private scheduleSave(): void {
    if (!this.file || this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.save()
    }, 10_000)
    this.saveTimer.unref?.()
  }

  private save(): void {
    if (!this.file || this.records.size === 0) return
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.records)))
      fs.renameSync(tmp, this.file)
    } catch (e) {
      console.warn(`[market] the day lines could not be saved: ${e instanceof Error ? e.message : 'unknown error'}`)
    }
  }

  private load(): void {
    if (!this.file) return
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Record<string, SparkRecord>
      for (const [key, record] of Object.entries(saved)) {
        if (usable(record) && this.now() - record.at <= MAX_AGE_MS) this.records.set(key, record)
      }
    } catch {
      // No file yet, or an unreadable one: start empty.
    }
  }
}
