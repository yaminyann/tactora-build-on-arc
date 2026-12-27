/**
 * What the market routes answer with. The chain tape (tape.ts) comes first: it costs the same whatever the number of
 * visitors. The free APIs behind DexData (DexScreener, GeckoTerminal, CoinGecko) say what the chain does not: which pool a
 * token trades in and its liquidity, candles older than the tape, and pools the tape cannot read. Every answer says where
 * its figures came from, and a figure nobody has is missing, never estimated.
 */
import { erc20Abi, type Address } from 'viem'
import { dayStats, type DayStats } from '../../src/lib/dayStats'
import { bucketCandles, type DexCandle, type DexData, type DexPool, type PoolActivity, type Timeframe } from './dex'
import { HOUR_KEEP_S, MINUTE_KEEP_S, type Bar, type SwapTape } from './tape'

/** The ERC-20 view of USDC and the native coin itself: both are a dollar. */
const USDC_ADDRESSES = new Set(['0x3600000000000000000000000000000000000000', '0x0000000000000000000000000000000000000000'])
const isUsdc = (address: string | undefined): boolean => USDC_ADDRESSES.has((address ?? '').toLowerCase())

/** Chart shapes: seconds per candle, where the week starts, and which of the tape's bars they are built from. */
const SHAPES: Record<Timeframe, { bucket: number; offset: number; base: 60 | 3600 }> = {
  '1m': { bucket: 60, offset: 0, base: 60 },
  '5m': { bucket: 300, offset: 0, base: 60 },
  '15m': { bucket: 900, offset: 0, base: 60 },
  '1h': { bucket: 3600, offset: 0, base: 3600 },
  '4h': { bucket: 14_400, offset: 0, base: 3600 },
  '1D': { bucket: 86_400, offset: 0, base: 3600 },
  // Weeks start on Monday, 00:00 UTC.
  '1W': { bucket: 604_800, offset: 345_600, base: 3600 },
}
const MAX_BARS = 300
/** Fewer candles than this and the APIs are asked too: they may reach further back. */
const MIN_OWN_BARS = 30

/** Which side of the pool the token is, and the decimals of both, to turn the pool's ratio into a price. */
export interface View {
  baseIs0: boolean
  dec0: number
  dec1: number
}

/** Quote units per one token, from the pool's raw token1-per-token0 ratio. */
export function priceOf(ratio: number, v: View): number {
  const human = ratio * 10 ** (v.dec0 - v.dec1)
  return v.baseIs0 ? human : 1 / human
}

/**
 * The side and decimals that make the chain's price agree with the price the pool list reports (within 4x). The wrong side
 * or wrong decimals are off by orders of magnitude, so this also tells a native-USDC pool (18 decimals) from an ERC-20 one.
 */
export function orient(ratio: number, baseDecimals: number, quoteDecimals: readonly number[], quoteUsd: number, expectUsd: number): View | null {
  let best: View | null = null
  let error = Math.log(4)
  for (const baseIs0 of [true, false]) {
    for (const quote of quoteDecimals) {
      const view = baseIs0 ? { baseIs0, dec0: baseDecimals, dec1: quote } : { baseIs0, dec0: quote, dec1: baseDecimals }
      const off = Math.abs(Math.log((priceOf(ratio, view) * quoteUsd) / expectUsd))
      if (off < error) {
        best = view
        error = off
      }
    }
  }
  return best
}

/** The tape's bars as USD candles. `rate` is the quote's USD price at a time; each candle opens where the last one closed. */
export function toCandles(bars: readonly Bar[], v: View, rate: (time: number) => number): DexCandle[] {
  let previous: number | null = null
  const quoteDecimals = v.baseIs0 ? v.dec1 : v.dec0
  return bars.map((b) => {
    const usd = rate(b.time)
    const price = (ratio: number) => priceOf(ratio, v) * usd
    const close = price(b.last)
    const open = previous ?? price(b.first)
    previous = close
    return {
      time: b.time,
      open,
      high: Math.max(open, price(v.baseIs0 ? b.high : b.low)),
      low: Math.min(open, price(v.baseIs0 ? b.low : b.high)),
      close,
      volume: ((v.baseIs0 ? b.volume1 : b.volume0) / 10 ** quoteDecimals) * usd,
    }
  })
}

export interface DayFigures {
  change24hPct: number | null
  volume24hUsd: number
  trades: number
  buys: number
  sells: number
}

/**
 * The last 24 hours from one-minute bars. The change is from the price when the day began (the last bar before the window,
 * the hourly ones reaching further back), or from the first trade of a pool younger than that.
 */
export function dayFigures(minutes: readonly Bar[], hours: readonly Bar[], v: View, rate: (time: number) => number, price: number, nowSec: number): DayFigures {
  const from = nowSec - 86_400
  const quoteDecimals = v.baseIs0 ? v.dec1 : v.dec0
  let before: Bar | undefined
  let first: Bar | undefined
  let volume = 0
  let trades = 0
  let buys = 0
  for (const b of minutes) {
    if (b.time + 60 <= from) {
      before = b
      continue
    }
    first ??= b
    volume += ((v.baseIs0 ? b.volume1 : b.volume0) / 10 ** quoteDecimals) * rate(b.time)
    trades += b.trades
    buys += v.baseIs0 ? b.took0 : b.trades - b.took0
  }
  before ??= [...hours].reverse().find((b) => b.time + 3600 <= from)
  const start = before ? priceOf(before.last, v) * rate(before.time) : first ? priceOf(first.first, v) * rate(first.time) : price
  return { change24hPct: start > 0 ? (price / start - 1) * 100 : null, volume24hUsd: volume, trades, buys, sells: trades - buys }
}

/** Puts the chain's recent candles over the API's older ones. A bucket the tape only saw part of stays the API's. */
export function mergeCandles(older: readonly DexCandle[], recent: readonly DexCandle[], coveredFrom: number, bucket: number, offset: number): { candles: DexCandle[]; usedOlder: boolean } {
  const cutoff = Math.ceil((coveredFrom - offset) / bucket) * bucket + offset
  const head = older.filter((c) => c.time < cutoff)
  const tail = recent.filter((c) => c.time >= cutoff).map((c) => ({ ...c }))
  if (head.length === 0) return { candles: recent.slice(), usedOlder: false }
  const seam = head[head.length - 1]
  if (tail.length > 0) tail[0] = { ...tail[0], open: seam.close, high: Math.max(tail[0].high, seam.close), low: Math.min(tail[0].low, seam.close) }
  return { candles: [...head, ...tail], usedOlder: true }
}

export interface ChainReads {
  decimals(token: string): Promise<number | null>
  /** Total supply in whole tokens. */
  supply(token: string): Promise<number | null>
}

type Reader = { readContract(args: { address: Address; abi: typeof erc20Abi; functionName: 'decimals' | 'totalSupply' }): Promise<unknown> }

/** Token facts from the chain: decimals never change, supply is read again after an hour. */
export function chainReads(client: Reader, now: () => number = Date.now): ChainReads {
  const decimals = new Map<string, number>()
  const supplies = new Map<string, { at: number; value: number }>()
  const read = (token: string, functionName: 'decimals' | 'totalSupply') => client.readContract({ address: token as Address, abi: erc20Abi, functionName })
  const self: ChainReads = {
    async decimals(token) {
      const key = token.toLowerCase()
      if (key === '0x0000000000000000000000000000000000000000') return 18
      const hit = decimals.get(key)
      if (hit !== undefined) return hit
      const value = Number(await read(key, 'decimals').catch(() => NaN))
      if (!Number.isInteger(value) || value < 0 || value > 36) return null
      if (decimals.size > 5_000) decimals.clear()
      decimals.set(key, value)
      return value
    },
    async supply(token) {
      const key = token.toLowerCase()
      const hit = supplies.get(key)
      if (hit && now() - hit.at < 3_600_000) return hit.value
      const [units, raw] = await Promise.all([self.decimals(key), read(key, 'totalSupply').catch(() => null)])
      if (units === null || typeof raw !== 'bigint') return null
      const value = Number(raw) / 10 ** units
      if (supplies.size > 5_000) supplies.clear()
      supplies.set(key, { at: now(), value })
      return value
    },
  }
  return self
}

export type LivePool = DexPool & {
  /** True when price, 24h change and volume come from the chain itself. */
  live: boolean
}

export interface TokenStats {
  high: number | null
  low: number | null
  trades: number | null
  buys: number | null
  sells: number | null
  /** Price times total supply. */
  fdvUsd: number | null
}

export interface RecentTrade {
  time: number
  side: 'buy' | 'sell'
  /** The price paid, value over amount (fees included), as trade lists show it. */
  priceUsd: number
  amount: number
  valueUsd: number
  tx: string
}

export class LiveMarkets {
  private readonly views = new Map<string, View>()
  /** The pools seen lately: a day line needs only which pool it is, not a fresh reading of it. */
  private readonly known = new Map<string, DexPool>()
  private readonly now: () => number

  constructor(
    private readonly dex: DexData,
    private readonly tape: SwapTape | null,
    private readonly chain: ChainReads,
    opts: { now?: () => number } = {},
  ) {
    this.now = opts.now ?? (() => Date.now())
  }

  sourceOf(chainId: number): PoolActivity['source'] {
    return this.dex.sourceOf(chainId)
  }

  activity(chainId: number, tokens: { address: string; symbol: string }[]): Promise<PoolActivity> {
    return this.dex.activity(chainId, tokens)
  }

  async topMarkets(chainId: number, tokens: { address: string; symbol: string }[], opts: { limit?: number; minLiquidityUsd?: number } = {}): Promise<LivePool[]> {
    const pools = await this.dex.topMarkets(chainId, tokens, opts)
    for (const p of pools) this.remember(chainId, p)
    const out = await Promise.all(pools.map((p) => this.overlay(chainId, p)))
    return out.sort((a, b) => b.volume24hUsd - a.volume24hUsd || b.liquidityUsd - a.liquidityUsd)
  }

  /** A token's market and the figures the Trade page shows beside it. */
  async tokenView(chainId: number, token: string): Promise<{ market: LivePool | null; stats: TokenStats | null }> {
    const pool = await this.dex.pool(chainId, token)
    if (!pool) return { market: null, stats: null }
    const [figures, supply] = await Promise.all([this.figures(chainId, pool), isUsdc(pool.token) ? null : this.chain.supply(pool.token).catch(() => null)])
    const market: LivePool = figures ? { ...pool, ...figures.pool, live: true } : { ...pool, live: false }
    return {
      market,
      stats: {
        high: figures?.day.high ?? null,
        low: figures?.day.low ?? null,
        trades: figures?.trades ?? null,
        buys: figures?.buys ?? null,
        sells: figures?.sells ?? null,
        fdvUsd: supply ? supply * market.priceUsd : null,
      },
    }
  }

  /** The day's line, high and low from the chain, or null when the tape cannot say. */
  async dayLine(chainId: number, token: string): Promise<DayStats | null> {
    if (!this.tape?.covers(86_400)) return null
    const pool = this.known.get(`${chainId}:${token.toLowerCase()}`) ?? (await this.dex.pool(chainId, token).catch(() => null))
    const figures = pool ? await this.figures(chainId, pool).catch(() => null) : null
    return figures && figures.day.high !== null ? figures.day : null
  }

  /**
   * Candles priced in USD. Short charts come from the chain alone once it reaches far enough back; longer ones are the
   * APIs' history with the chain's recent candles over it. Without either, the answer is the API's (or its error).
   */
  async candles(chainId: number, token: string, tf: Timeframe, opts: { minTtlMs?: number; reserve?: number } = {}): Promise<{ pool: LivePool; candles: DexCandle[]; stale: boolean; source: 'onchain' | 'onchain+geckoterminal' | 'geckoterminal' } | null> {
    const found = await this.dex.pool(chainId, token)
    if (!found) return null
    const pool = await this.overlay(chainId, found)
    const shape = SHAPES[tf]
    const view = await this.viewOf(found).catch(() => null)
    let own: DexCandle[] = []
    if (view && this.tape) {
      const rate = await this.rateOf(chainId, found)
      own = bucketCandles(toCandles(this.tape.bars(found.pair, shape.base), view, rate), shape.bucket, shape.offset)
    }
    const wanted = Math.min(MAX_BARS * shape.bucket, shape.base === 60 ? MINUTE_KEEP_S : HOUR_KEEP_S)
    if (shape.bucket <= 3600 && own.length >= MIN_OWN_BARS && this.tape?.covers(wanted)) return { pool, candles: own.slice(-MAX_BARS), stale: false, source: 'onchain' }
    try {
      const older = await this.dex.candles(chainId, token, tf, opts)
      if (!older) return null
      if (own.length === 0) return { pool, candles: older.candles, stale: older.stale, source: 'geckoterminal' }
      const merged = mergeCandles(older.candles, own, this.tape?.coveredFrom() ?? this.now() / 1000, shape.bucket, shape.offset)
      return { pool, candles: merged.candles.slice(-MAX_BARS), stale: false, source: merged.usedOlder ? 'onchain+geckoterminal' : 'onchain' }
    } catch (e) {
      // The APIs cannot answer now: what the chain has is shown.
      if (own.length > 0) return { pool, candles: own.slice(-MAX_BARS), stale: false, source: 'onchain' }
      throw e
    }
  }

  /** The newest trades of the token's pool. `indexed` is false for a pool the tape cannot read. */
  async trades(chainId: number, token: string, limit = 40): Promise<{ pool: DexPool | null; trades: RecentTrade[]; indexed: boolean }> {
    const pool = await this.dex.pool(chainId, token)
    const view = pool ? await this.viewOf(pool).catch(() => null) : null
    if (!pool || !view || !this.tape) return { pool, trades: [], indexed: false }
    const rate = await this.rateOf(chainId, pool)
    const baseDecimals = view.baseIs0 ? view.dec0 : view.dec1
    const quoteDecimals = view.baseIs0 ? view.dec1 : view.dec0
    const trades = this.tape.trades(pool.pair, limit).map((s): RecentTrade => {
      const amount = (view.baseIs0 ? s.amount0 : s.amount1) / 10 ** baseDecimals
      const valueUsd = ((view.baseIs0 ? s.amount1 : s.amount0) / 10 ** quoteDecimals) * rate(s.time)
      return {
        time: s.time,
        side: (view.baseIs0 ? s.tookToken0 : !s.tookToken0) ? 'buy' : 'sell',
        priceUsd: amount > 0 ? valueUsd / amount : priceOf(s.ratio, view) * rate(s.time),
        amount,
        valueUsd,
        tx: s.tx,
      }
    })
    return { pool, trades, indexed: true }
  }

  private remember(chainId: number, pool: DexPool): void {
    if (this.known.size > 2_000) this.known.clear()
    this.known.set(`${chainId}:${pool.token}`, pool)
  }

  private async overlay(chainId: number, pool: DexPool): Promise<LivePool> {
    const figures = await this.figures(chainId, pool).catch(() => null)
    return figures ? { ...pool, ...figures.pool, live: true } : { ...pool, live: false }
  }

  /** The 24h figures of a pool from the chain; null until the tape holds a full day, or for a pool it cannot read. */
  private async figures(chainId: number, pool: DexPool): Promise<{ pool: { priceUsd: number; change24hPct: number | null; volume24hUsd: number }; day: DayStats; trades: number; buys: number; sells: number } | null> {
    if (!this.tape?.covers(86_400)) return null
    const view = await this.viewOf(pool).catch(() => null)
    const latest = view ? this.tape.latest(pool.pair) : null
    if (!view || !latest) return null
    const rate = await this.rateOf(chainId, pool)
    const nowSec = this.now() / 1000
    const hours = this.tape.bars(pool.pair, 3600)
    const price = priceOf(latest.ratio, view) * rate(nowSec)
    const f = dayFigures(this.tape.bars(pool.pair, 60), hours, view, rate, price, nowSec)
    return {
      pool: { priceUsd: price, change24hPct: f.change24hPct, volume24hUsd: f.volume24hUsd },
      day: dayStats(toCandles(hours, view, rate), nowSec, price),
      trades: f.trades,
      buys: f.buys,
      sells: f.sells,
    }
  }

  /** Which side of its pool the token is on, worked out once from the first trade seen (it never changes). */
  private async viewOf(pool: DexPool): Promise<View | null> {
    if (!this.tape || !pool.quoteToken) return null
    const key = `${pool.pair}:${pool.token}`.toLowerCase()
    const hit = this.views.get(key)
    if (hit) return hit
    const latest = this.tape.latest(pool.pair)
    const usdc = isUsdc(pool.quoteToken)
    const quoteUsd = usdc ? 1 : pool.quoteUsd
    if (!latest || !quoteUsd || !(quoteUsd > 0)) return null
    const [base, quote] = await Promise.all([this.chain.decimals(pool.token), usdc ? Promise.resolve(null) : this.chain.decimals(pool.quoteToken)])
    if (base === null || (!usdc && quote === null)) return null
    const view = orient(latest.ratio, base, usdc ? [6, 18] : [quote as number], quoteUsd, pool.priceUsd)
    if (view) {
      if (this.views.size > 5_000) this.views.clear()
      this.views.set(key, view)
    }
    return view
  }

  /**
   * The quote token's USD price over time. USDC is a dollar; another quote (WETH, cirBTC, EURC) is priced from its own
   * USDC pool on the tape, so old candles use the price of their time, or else at what the pool list says now.
   */
  private async rateOf(chainId: number, pool: DexPool): Promise<(time: number) => number> {
    if (isUsdc(pool.quoteToken)) return () => 1
    const now = pool.quoteUsd ?? 0
    const quote = this.tape ? await this.dex.pool(chainId, pool.quoteToken).catch(() => null) : null
    const view = quote && isUsdc(quote.quoteToken) ? await this.viewOf(quote).catch(() => null) : null
    if (!quote || !view || !this.tape) return () => now
    const bars = this.tape.bars(quote.pair, 3600)
    return (time) => {
      let low = 0
      let high = bars.length - 1
      let found: Bar | undefined
      while (low <= high) {
        const mid = (low + high) >> 1
        if (bars[mid].time <= time) {
          found = bars[mid]
          low = mid + 1
        } else high = mid - 1
      }
      return found ? priceOf(found.last, view) : now
    }
  }
}
