/**
 * Price and chart data for any token the aggregator can route on Arc, from two free public APIs that need no key:
 *   - DexScreener  (api.dexscreener.com)   which pools exist, price, 24h change, volume and liquidity
 *   - GeckoTerminal (api.geckoterminal.com) OHLCV candles for a pool
 *
 * Coinbase only lists a handful of assets (BTC, ETH, EURC), so every other token on the picker used to have no chart.
 * This module finds the token's deepest pool and serves its candles, so each listed token has a real chart and price.
 *
 * The free tiers are small (GeckoTerminal answers only about 5 calls a minute without a key, measured 2026-12-27), so
 * everything here is cached, concurrent identical requests share one upstream call, a request budget keeps the process
 * under the limit, a 429 pauses the keyless calls for a minute, and when an upstream fails the last good answer is served
 * instead of an error. An optional free CoinGecko Demo key (COINGECKO_API_KEY) takes the candle calls the keyless budget
 * cannot: CoinGecko serves the same pool data. Nothing is invented: when no pool has liquidity the caller gets "no market".
 */

export type Timeframe = '1m' | '5m' | '15m' | '1h' | '4h' | '1D' | '1W'

export interface DexCandle {
  time: number
  open: number
  high: number
  low: number
  close: number
  volume: number
}

export interface DexPool {
  chain: string
  pair: string
  dex: string
  /** The token this answer is about, lower-case. */
  token: string
  symbol: string
  quoteSymbol: string
  /** The pool's other token (lower case) and its USD price, when the source says it. */
  quoteToken: string
  quoteUsd: number | null
  /** USD price of `token`. */
  priceUsd: number
  change24hPct: number | null
  volume24hUsd: number
  liquidityUsd: number
  url: string | null
  /** Price times total supply of `token`, when the source says it. */
  fdvUsd?: number | null
}

/** Dollar and euro stablecoins: a pool of one of these is the quote of every other pool, not a market worth a card. */
export const STABLE_SYMBOLS: ReadonlySet<string> = new Set(['USDC', 'USDT', 'DAI', 'EURC', 'USDE', 'USDS', 'FDUSD', 'PYUSD', 'USD1', 'TUSD'])

export const CHAIN_SLUGS: Readonly<Record<number, string>> = { 5042: 'arc' }

const DEXSCREENER = 'https://api.dexscreener.com'
const GECKO = 'https://api.geckoterminal.com/api/v2'
/** The same pool data behind a free Demo key: 10,000 calls a month, so it only takes what the keyless budget cannot. */
const COINGECKO = 'https://api.coingecko.com/api/v3/onchain'
const COOLDOWN_MS = 60_000

/** No call is free right now and nothing is cached: the caller should try again shortly. Not a failure of the data. */
export class ChartBusyError extends Error {
  constructor() {
    super('The chart is waiting for the data source. It will appear in a moment.')
    this.name = 'ChartBusyError'
  }
}
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/
/** A pool is a 20-byte contract address, or a 32-byte pool id for Uniswap v4. */
const POOL_RE = /^0x(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/

type Fetch = (input: string, init?: RequestInit) => Promise<Response>

/** What the admin panel shows about one upstream service: how often it answered, how often it did not, and how fast. */
export interface SourceHealth {
  id: 'dexscreener' | 'geckoterminal'
  calls: number
  failures: number
  /** Answers with status 429 (the free tier's limit): a rising number means the budget is too high or the cache too short. */
  rateLimited: number
  lastOkAt: number | null
  lastErrorAt: number | null
  lastError: string | null
  lastMs: number | null
  avgMs: number | null
}

const blankHealth = (id: SourceHealth['id']): SourceHealth & { totalMs: number; timed: number } => ({ id, calls: 0, failures: 0, rateLimited: 0, lastOkAt: null, lastErrorAt: null, lastError: null, lastMs: null, avgMs: null, totalMs: 0, timed: 0 })

interface RawPair {
  chainId?: string
  dexId?: string
  url?: string
  pairAddress?: string
  baseToken?: { address?: string; symbol?: string }
  quoteToken?: { address?: string; symbol?: string }
  priceNative?: string
  priceUsd?: string
  volume?: { h24?: number }
  liquidity?: { usd?: number }
  priceChange?: { h24?: number }
  /** Of the base token. */
  fdv?: number
}

/** The pool with the most liquidity that has a usable USD price for this token. Pure, for tests. */
export function pickBestPool(chain: string, token: string, pairs: RawPair[]): DexPool | null {
  const t = token.toLowerCase()
  let best: DexPool | null = null
  for (const p of pairs) {
    if (p.chainId && p.chainId !== chain) continue
    const base = p.baseToken?.address?.toLowerCase()
    const quote = p.quoteToken?.address?.toLowerCase()
    if (!p.pairAddress || !POOL_RE.test(p.pairAddress)) continue
    const liquidity = Number(p.liquidity?.usd ?? 0)
    if (!(liquidity > 0)) continue
    let priceUsd: number
    let symbol: string
    let quoteSymbol: string
    let quoteToken: string
    let quoteUsd: number
    if (base === t) {
      priceUsd = Number(p.priceUsd)
      symbol = p.baseToken?.symbol ?? ''
      quoteSymbol = p.quoteToken?.symbol ?? ''
      quoteToken = quote ?? ''
      const native = Number(p.priceNative)
      quoteUsd = native > 0 ? priceUsd / native : NaN
    } else if (quote === t) {
      // The token is the quote side: its price is the base's USD price divided by the base's price in this token.
      const usd = Number(p.priceUsd)
      const native = Number(p.priceNative)
      priceUsd = native > 0 ? usd / native : NaN
      symbol = p.quoteToken?.symbol ?? ''
      quoteSymbol = p.baseToken?.symbol ?? ''
      quoteToken = base ?? ''
      quoteUsd = usd
    } else continue
    if (!Number.isFinite(priceUsd) || priceUsd <= 0) continue
    if (best && best.liquidityUsd >= liquidity) continue
    best = {
      chain,
      pair: p.pairAddress,
      dex: String(p.dexId ?? 'dex').slice(0, 24),
      token: t,
      symbol: symbol.slice(0, 16),
      quoteSymbol: quoteSymbol.slice(0, 16),
      quoteToken,
      quoteUsd: Number.isFinite(quoteUsd) && quoteUsd > 0 ? quoteUsd : null,
      priceUsd,
      change24hPct: typeof p.priceChange?.h24 === 'number' ? p.priceChange.h24 : null,
      volume24hUsd: Number(p.volume?.h24 ?? 0) || 0,
      liquidityUsd: liquidity,
      url: typeof p.url === 'string' && p.url.startsWith('https://dexscreener.com/') ? p.url : null,
      // The source values only the pair's base token.
      fdvUsd: base === t && Number(p.fdv) > 0 ? Number(p.fdv) : null,
    }
  }
  return best
}

/** A pool as the network-wide list of GeckoTerminal describes it (the second source, and the only one that is not limited to known tokens). */
export interface NetworkPool {
  pair: string
  dex: string
  base: { address: string; symbol: string }
  quote: { address: string; symbol: string }
  baseUsd: number
  baseInQuote: number
  change24hPct: number | null
  volume24hUsd: number
  liquidityUsd: number
  fdvUsd?: number | null
}

interface GeckoPoolItem {
  attributes?: {
    address?: string
    name?: string
    base_token_price_usd?: string
    base_token_price_quote_token?: string
    price_change_percentage?: { h24?: string }
    volume_usd?: { h24?: string }
    reserve_in_usd?: string
    fdv_usd?: string
  }
  relationships?: { base_token?: { data?: { id?: string } }; quote_token?: { data?: { id?: string } }; dex?: { data?: { id?: string } } }
}
interface GeckoIncluded {
  id?: string
  attributes?: { address?: string; symbol?: string }
}

const idAddress = (id: string | undefined): string => (id ?? '').split('_').pop()?.toLowerCase() ?? ''

/** Parses one page of GeckoTerminal's `/networks/<n>/pools`. A pool without a usable address, price or liquidity is dropped. Pure, for tests. */
export function parseNetworkPools(body: unknown): NetworkPool[] {
  const b = body as { data?: GeckoPoolItem[]; included?: GeckoIncluded[] } | null
  if (!b || !Array.isArray(b.data)) return []
  const symbols = new Map<string, string>()
  for (const t of Array.isArray(b.included) ? b.included : []) {
    const a = idAddress(t.id)
    if (ADDRESS_RE.test(a) && typeof t.attributes?.symbol === 'string') symbols.set(a, t.attributes.symbol)
  }
  const out: NetworkPool[] = []
  for (const item of b.data) {
    const a = item.attributes
    const pair = a?.address ?? ''
    const base = idAddress(item.relationships?.base_token?.data?.id)
    const quote = idAddress(item.relationships?.quote_token?.data?.id)
    if (!a || !POOL_RE.test(pair) || !ADDRESS_RE.test(base) || !ADDRESS_RE.test(quote)) continue
    const liquidity = Number(a.reserve_in_usd)
    const volume = Number(a.volume_usd?.h24)
    const baseUsd = Number(a.base_token_price_usd)
    if (!Number.isFinite(liquidity) || liquidity < 0 || !Number.isFinite(volume) || volume < 0 || !(baseUsd > 0)) continue
    const names = String(a.name ?? '').split(' / ')
    const nameQuote = (names[1] ?? '').replace(/\s+\d[\d.]*%.*$/, '').trim()
    const change = a.price_change_percentage?.h24 === undefined ? NaN : Number(a.price_change_percentage.h24)
    out.push({
      pair,
      dex: String(item.relationships?.dex?.data?.id ?? 'dex').replace(/-arc$/, '').slice(0, 24),
      base: { address: base, symbol: (symbols.get(base) ?? names[0] ?? '').slice(0, 16) },
      quote: { address: quote, symbol: (symbols.get(quote) ?? nameQuote).slice(0, 16) },
      baseUsd,
      baseInQuote: Number(a.base_token_price_quote_token) || 0,
      change24hPct: Number.isFinite(change) ? change : null,
      volume24hUsd: volume,
      liquidityUsd: liquidity,
      fdvUsd: Number(a.fdv_usd) > 0 ? Number(a.fdv_usd) : null,
    })
  }
  return out
}

/** The same pool in the shape DexScreener answers with, so one picker and one counter serve both sources. */
export function networkPoolToPair(chain: string, p: NetworkPool): RawPair {
  return {
    chainId: chain,
    dexId: p.dex,
    url: undefined,
    pairAddress: p.pair,
    baseToken: p.base,
    quoteToken: p.quote,
    priceUsd: String(p.baseUsd),
    priceNative: String(p.baseInQuote),
    volume: { h24: p.volume24hUsd },
    liquidity: { usd: p.liquidityUsd },
    priceChange: p.change24hPct === null ? undefined : { h24: p.change24hPct },
    fdv: p.fdvUsd ?? undefined,
  }
}

/** What the two sources have in common: one entry per pool, so a pool listed twice is counted once. */
export interface PoolActivity {
  /** Where the numbers come from. */
  source: 'geckoterminal' | 'dexscreener'
  /** `all`: every pool the source lists; `top`: the busiest pools only (the list was cut); `tracked`: the pools of the tokens we list. */
  coverage: 'all' | 'top' | 'tracked'
  totalVolume24hUsd: number
  totalLiquidityUsd: number
  /** Pools with any trading in the last 24 hours. */
  activePools: number
  /** Pools that were counted in all. */
  pools: number
  /** The busiest pools, most volume first. */
  top: { pair: string; label: string; dex: string; volume24hUsd: number }[]
  /** Unix ms when the figures were read. */
  at: number
}

/** Totals over distinct pools. Pure, for tests; nothing is estimated, a pool with no liquidity or a bad volume is skipped. */
export function summarizePools(
  pools: { pair: string; label: string; dex: string; volume24hUsd: number; liquidityUsd: number }[],
  meta: { source: PoolActivity['source']; coverage: PoolActivity['coverage']; at: number },
): PoolActivity {
  const seen = new Set<string>()
  const unique: typeof pools = []
  for (const p of pools) {
    const k = p.pair.toLowerCase()
    if (seen.has(k) || !(p.liquidityUsd > 0) || !Number.isFinite(p.volume24hUsd) || p.volume24hUsd < 0) continue
    seen.add(k)
    unique.push(p)
  }
  unique.sort((a, b) => b.volume24hUsd - a.volume24hUsd)
  return {
    ...meta,
    totalVolume24hUsd: unique.reduce((a, p) => a + p.volume24hUsd, 0),
    totalLiquidityUsd: unique.reduce((a, p) => a + p.liquidityUsd, 0),
    activePools: unique.filter((p) => p.volume24hUsd > 0).length,
    pools: unique.length,
    top: unique.slice(0, 8).map((p) => ({ pair: p.pair, label: p.label, dex: p.dex, volume24hUsd: p.volume24hUsd })),
  }
}

interface GeckoSpec {
  unit: 'minute' | 'hour' | 'day'
  aggregate: number
  /** Seconds per returned bar. */
  step: number
  /** When the timeframe is built from finer bars, the bucket in seconds. */
  bucket?: number
  ttlMs: number
}

const SPECS: Record<Timeframe, GeckoSpec> = {
  '1m': { unit: 'minute', aggregate: 1, step: 60, ttlMs: 60_000 },
  '5m': { unit: 'minute', aggregate: 5, step: 300, ttlMs: 120_000 },
  '15m': { unit: 'minute', aggregate: 15, step: 900, ttlMs: 300_000 },
  '1h': { unit: 'hour', aggregate: 1, step: 3600, ttlMs: 600_000 },
  '4h': { unit: 'hour', aggregate: 4, step: 14_400, ttlMs: 1_800_000 },
  '1D': { unit: 'day', aggregate: 1, step: 86_400, ttlMs: 3_600_000 },
  // GeckoTerminal has no weekly bars: they are built from daily bars (weeks start Monday 00:00 UTC).
  '1W': { unit: 'day', aggregate: 1, step: 86_400, bucket: 604_800, ttlMs: 3_600_000 },
}

export const TIMEFRAME_IDS = Object.keys(SPECS) as Timeframe[]

/** Parses a GeckoTerminal `ohlcv_list` (newest first) into ascending candles. Bad rows are dropped. */
export function parseOhlcv(list: unknown): DexCandle[] {
  if (!Array.isArray(list)) return []
  const out: DexCandle[] = []
  for (const row of list) {
    if (!Array.isArray(row) || row.length < 6) continue
    const [time, open, high, low, close, volume] = row.map(Number)
    if (![time, open, high, low, close].every(Number.isFinite) || !(close > 0)) continue
    out.push({ time, open, high, low, close, volume: Number.isFinite(volume) ? volume : 0 })
  }
  return out.sort((a, b) => a.time - b.time)
}

/** Groups finer candles into `bucket`-second ones, weeks starting on Monday. Input ascending. */
export function bucketCandles(candles: DexCandle[], bucket: number, offset = 0): DexCandle[] {
  const out: DexCandle[] = []
  for (const c of candles) {
    const start = Math.floor((c.time - offset) / bucket) * bucket + offset
    const last = out[out.length - 1]
    if (last && last.time === start) {
      last.high = Math.max(last.high, c.high)
      last.low = Math.min(last.low, c.low)
      last.close = c.close
      last.volume += c.volume
    } else out.push({ ...c, time: start })
  }
  return out
}

interface CacheEntry<T> {
  at: number
  value: T
}

export interface DexDataOptions {
  fetchFn?: Fetch
  now?: () => number
  /** Keyless GeckoTerminal calls per minute this process may make. The service answers only about 5. */
  geckoPerMinute?: number
  /** A free CoinGecko Demo key, used for candles when the keyless budget is spent. */
  coingeckoKey?: string
  /** How many calls a day may use that key (the Demo plan has 10,000 a month). */
  coingeckoPerDay?: number
  poolTtlMs?: number
  /** Told about every candle list read from upstream (not one served from the cache). */
  onCandles?: (chainId: number, token: string, tf: Timeframe, candles: DexCandle[]) => void
}

interface NetworkPoolsResult {
  pools: NetworkPool[]
  /** True when the list ended on its own (a short last page), so every pool of the network is in it. */
  exhausted: boolean
  at: number
  /** The run stopped early (budget or an error on a later page): ask again sooner than usual. */
  retrySoon: boolean
}

// Two pages (the 40 busiest pools) every quarter hour: more would use up the calls the charts need.
const NETWORK_PAGES = 2
const NETWORK_PAGE_SIZE = 20
const NETWORK_TTL_MS = 15 * 60_000

export class DexData {
  private pools = new Map<string, CacheEntry<DexPool | null>>()
  private tops = new Map<string, CacheEntry<DexPool[]>>()
  private netPools = new Map<string, NetworkPoolsResult>()
  private tracked = new Map<string, PoolActivity>()
  private sources = new Map<string, PoolActivity['source']>()
  private candleCache = new Map<string, CacheEntry<DexCandle[]>>()
  private inflight = new Map<string, Promise<unknown>>()
  private geckoCalls: number[] = []
  private cooldownUntil = 0
  private keyedDay = 0
  private keyedCalls = 0
  private readonly coingeckoKey: string
  private readonly coingeckoPerDay: number
  private readonly doFetch: Fetch
  private readonly health_ = { dexscreener: blankHealth('dexscreener'), geckoterminal: blankHealth('geckoterminal') }
  private readonly now: () => number
  private readonly geckoPerMinute: number
  private readonly poolTtl: number
  private readonly onCandles: DexDataOptions['onCandles']

  constructor(opts: DexDataOptions = {}) {
    const raw: Fetch = opts.fetchFn ?? ((input, init) => fetch(input, init))
    // Every upstream call goes through here so the admin panel can say how each service is doing. The answer itself is passed on untouched.
    this.doFetch = async (input, init) => {
      const id: SourceHealth['id'] = input.startsWith(GECKO) || input.startsWith(COINGECKO) ? 'geckoterminal' : 'dexscreener'
      const h = this.health_[id]
      const started = this.now()
      h.calls += 1
      try {
        const res = await raw(input, init)
        const ms = Math.max(0, this.now() - started)
        h.lastMs = ms
        h.totalMs += ms
        h.timed += 1
        h.avgMs = Math.round(h.totalMs / h.timed)
        if (res.ok) h.lastOkAt = this.now()
        else {
          h.failures += 1
          if (res.status === 429) {
            h.rateLimited += 1
            if (input.startsWith(GECKO)) this.cooldownUntil = this.now() + COOLDOWN_MS
          }
          h.lastErrorAt = this.now()
          h.lastError = `answered ${res.status}`
        }
        return res
      } catch (e) {
        h.failures += 1
        h.lastErrorAt = this.now()
        h.lastError = e instanceof Error ? e.message.slice(0, 120) : 'failed'
        throw e
      }
    }
    this.now = opts.now ?? (() => Date.now())
    this.geckoPerMinute = Math.max(1, opts.geckoPerMinute ?? 5)
    this.coingeckoKey = (opts.coingeckoKey ?? '').trim()
    this.coingeckoPerDay = Math.max(0, opts.coingeckoPerDay ?? 320)
    this.poolTtl = opts.poolTtlMs ?? 60_000
    this.onCandles = opts.onCandles
  }

  supports(chainId: number): boolean {
    return chainId in CHAIN_SLUGS
  }

  /** Per-service counters since the process started, the Gecko call budget now, and how much each cache holds. For the admin panel. */
  health(): { sources: SourceHealth[]; gecko: { perMinute: number; usedLastMinute: number }; caches: { pools: number; markets: number; networkPools: number; candles: number } } {
    const t = this.now()
    const used = this.geckoCalls.filter((x) => t - x < 60_000).length
    const strip = ({ totalMs: _a, timed: _b, ...rest }: SourceHealth & { totalMs: number; timed: number }): SourceHealth => rest
    return {
      sources: [strip(this.health_.dexscreener), strip(this.health_.geckoterminal)],
      gecko: { perMinute: this.geckoPerMinute, usedLastMinute: used },
      caches: { pools: this.pools.size, markets: this.tops.size, networkPools: this.netPools.size, candles: this.candleCache.size },
    }
  }

  private share<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.inflight.get(key) as Promise<T> | undefined
    if (hit) return hit
    const p = load().finally(() => this.inflight.delete(key))
    this.inflight.set(key, p)
    return p
  }

  /** `reserve` calls per minute are kept free for the chart: background work (sparklines) passes a reserve, the chart passes none. */
  private geckoAllowed(reserve = 0): boolean {
    const t = this.now()
    if (t < this.cooldownUntil) return false
    this.geckoCalls = this.geckoCalls.filter((x) => t - x < 60_000)
    if (this.geckoCalls.length >= Math.max(1, this.geckoPerMinute - reserve)) return false
    this.geckoCalls.push(t)
    return true
  }

  /** Whether a keyless call is free right now for work that leaves `reserve` calls to the chart. Takes nothing from the budget. */
  hasFreeCall(reserve: number): boolean {
    const t = this.now()
    return t >= this.cooldownUntil && this.geckoCalls.filter((x) => t - x < 60_000).length < Math.max(1, this.geckoPerMinute - reserve)
  }

  /** Whether the keyed source may take one more call today. Background work (a reserve) stops at half, so charts keep the rest. */
  private keyedAllowed(reserve: number): boolean {
    if (!this.coingeckoKey) return false
    const day = Math.floor(this.now() / 86_400_000)
    if (day !== this.keyedDay) {
      this.keyedDay = day
      this.keyedCalls = 0
    }
    if (this.keyedCalls >= (reserve > 0 ? Math.floor(this.coingeckoPerDay / 2) : this.coingeckoPerDay)) return false
    this.keyedCalls += 1
    return true
  }

  /** One candle call: keyless first, the keyed source when that budget is spent or refuses. `null` when neither may be asked now. */
  private async candleFetch(path: string, reserve: number): Promise<Response | null> {
    const init = (extra: Record<string, string> = {}): RequestInit => ({ headers: { accept: 'application/json', ...extra }, signal: AbortSignal.timeout(10_000) })
    let res: Response | null = null
    if (this.geckoAllowed(reserve)) {
      res = await this.doFetch(`${GECKO}${path}`, init())
      if (res.status !== 429) return res
    }
    if (this.keyedAllowed(reserve)) return this.doFetch(`${COINGECKO}${path}`, init({ 'x-cg-demo-api-key': this.coingeckoKey }))
    return res
  }

  /** Deepest pool and market numbers for a token. `null` means no pool with liquidity exists. */
  async pool(chainId: number, token: string): Promise<DexPool | null> {
    const chain = CHAIN_SLUGS[chainId]
    if (!chain || !ADDRESS_RE.test(token)) return null
    const key = `${chain}:${token.toLowerCase()}`
    const hit = this.pools.get(key)
    if (hit && this.now() - hit.at < this.poolTtl) return hit.value
    try {
      const value = await this.share(`pool:${key}`, async () => {
        try {
          const res = await this.doFetch(`${DEXSCREENER}/tokens/v1/${chain}/${token}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8000) })
          if (!res.ok) throw new Error(`dexscreener answered ${res.status}`)
          const body = (await res.json()) as unknown
          return pickBestPool(chain, token, Array.isArray(body) ? (body as RawPair[]) : [])
        } catch (e) {
          // DexScreener is down or limiting: GeckoTerminal's list of the network's busiest pools is the second source. A token it does not
          // list is NOT reported as "no market" (that would be a guess); the error stands and the caller shows "unavailable".
          const net = await this.networkPools(chainId, 8).catch(() => null)
          const found = net ? pickBestPool(chain, token, net.pools.map((p) => networkPoolToPair(chain, p))) : null
          if (found) return found
          throw e
        }
      })
      this.pools.set(key, { at: this.now(), value })
      if (this.pools.size > 2000) this.pools.delete(this.pools.keys().next().value as string)
      return value
    } catch (e) {
      if (hit) return hit.value
      throw e
    }
  }

  /**
   * The most active markets among `tokens` that really have a pool on the chain: each token's deepest pool, kept only with at least
   * `minLiquidityUsd` of liquidity, stablecoins left out, busiest (24h volume) first. A token with no pool is simply not in the answer.
   * DexScreener takes up to 30 addresses per call, so a registry of sixty tokens costs two calls, cached as one result.
   */
  async topMarkets(chainId: number, tokens: { address: string; symbol: string }[], opts: { limit?: number; minLiquidityUsd?: number } = {}): Promise<DexPool[]> {
    const chain = CHAIN_SLUGS[chainId]
    if (!chain) return []
    const limit = Math.max(1, Math.min(120, opts.limit ?? 8))
    const minLiquidity = opts.minLiquidityUsd ?? 1_000
    const wanted = tokens.filter((t) => ADDRESS_RE.test(t.address) && !STABLE_SYMBOLS.has(t.symbol.toUpperCase()))
    const key = `top:${chain}:${limit}:${minLiquidity}:${wanted.map((t) => t.address.toLowerCase()).sort().join(',')}`
    const hit = this.tops.get(key)
    if (hit && this.now() - hit.at < this.poolTtl) return hit.value
    try {
      const value = await this.share(key, async () => {
        const { pairs, source } = await this.pairsFor(chainId, chain, wanted.map((t) => t.address))
        const found: DexPool[] = []
        for (const t of wanted) {
          const pool = pickBestPool(chain, t.address, pairs)
          if (pool && pool.liquidityUsd >= minLiquidity && !STABLE_SYMBOLS.has(pool.symbol.toUpperCase())) {
            found.push(pool)
            this.pools.set(`${chain}:${t.address.toLowerCase()}`, { at: this.now(), value: pool })
          }
        }
        this.sources.set(chain, source)
        // Every pool of the listed tokens (not only each token's deepest), counted once: the fallback for the network volume figure.
        const addrs = new Set(wanted.map((t) => t.address.toLowerCase()))
        this.tracked.set(
          chain,
          summarizePools(
            pairs
              .filter((p) => p.pairAddress && (addrs.has(p.baseToken?.address?.toLowerCase() ?? '') || addrs.has(p.quoteToken?.address?.toLowerCase() ?? '')))
              .map((p) => ({ pair: p.pairAddress as string, label: `${p.baseToken?.symbol ?? '?'}/${p.quoteToken?.symbol ?? '?'}`, dex: String(p.dexId ?? 'dex').slice(0, 24), volume24hUsd: Number(p.volume?.h24 ?? 0) || 0, liquidityUsd: Number(p.liquidity?.usd ?? 0) || 0 })),
            { source, coverage: 'tracked', at: this.now() },
          ),
        )
        return found.sort((a, b) => b.volume24hUsd - a.volume24hUsd || b.liquidityUsd - a.liquidityUsd).slice(0, limit)
      })
      this.tops.set(key, { at: this.now(), value })
      if (this.tops.size > 50) this.tops.delete(this.tops.keys().next().value as string)
      return value
    } catch (e) {
      if (hit) return hit.value
      throw e
    }
  }

  /**
   * Every pool of these tokens. DexScreener answers up to 30 addresses per call; if it fails, GeckoTerminal's list of the network's busiest
   * pools stands in (it only knows the busiest ones, which is what the markets list needs). Nothing is merged across sources: one call
   * path gives one consistent set, and the caller learns which source it was.
   */
  private async pairsFor(chainId: number, chain: string, addresses: string[]): Promise<{ pairs: RawPair[]; source: PoolActivity['source'] }> {
    try {
      const pairs: RawPair[] = []
      for (let i = 0; i < addresses.length; i += 30) {
        const batch = addresses.slice(i, i + 30)
        const res = await this.doFetch(`${DEXSCREENER}/tokens/v1/${chain}/${batch.join(',')}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
        if (!res.ok) throw new Error(`dexscreener answered ${res.status}`)
        const body = (await res.json()) as unknown
        if (Array.isArray(body)) pairs.push(...(body as RawPair[]))
      }
      return { pairs, source: 'dexscreener' }
    } catch (e) {
      const net = await this.networkPools(chainId, 8).catch(() => null)
      if (!net || net.pools.length === 0) throw e
      return { pairs: net.pools.map((p) => networkPoolToPair(chain, p)), source: 'geckoterminal' }
    }
  }

  /** The source of the last markets list for a chain. */
  sourceOf(chainId: number): PoolActivity['source'] {
    return this.sources.get(CHAIN_SLUGS[chainId] ?? '') ?? 'dexscreener'
  }

  /**
   * GeckoTerminal's list of the network's pools, busiest (24h volume) first, up to two pages of 20 (two calls, cached fifteen minutes).
   * `reserve` keeps that many calls per minute free for the chart. If the budget or the service runs out part way, what was read is
   * returned and asked for again sooner; with nothing read it throws, and a stale list is served when there is one.
   */
  async networkPools(chainId: number, reserve = 0): Promise<NetworkPoolsResult> {
    const chain = CHAIN_SLUGS[chainId]
    if (!chain) return { pools: [], exhausted: true, at: this.now(), retrySoon: false }
    const hit = this.netPools.get(chain)
    if (hit && this.now() - hit.at < (hit.retrySoon ? 60_000 : NETWORK_TTL_MS)) return hit
    try {
      const out = await this.share(`net:${chain}`, async () => {
        const pools: NetworkPool[] = []
        let exhausted = false
        let retrySoon = false
        for (let page = 1; page <= NETWORK_PAGES; page++) {
          if (!this.geckoAllowed(reserve)) {
            retrySoon = true
            break
          }
          const res = await this.doFetch(`${GECKO}/networks/${chain}/pools?page=${page}&sort=h24_volume_usd_desc&include=base_token,quote_token`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
          if (!res.ok) {
            if (page === 1) throw new Error(`geckoterminal answered ${res.status}`)
            retrySoon = true
            break
          }
          const body = (await res.json()) as { data?: unknown[] }
          const raw = Array.isArray(body.data) ? body.data.length : 0
          pools.push(...parseNetworkPools(body))
          if (raw < NETWORK_PAGE_SIZE) {
            exhausted = true
            break
          }
        }
        if (pools.length === 0) throw new Error('geckoterminal pool list unavailable')
        return { pools, exhausted, at: this.now(), retrySoon }
      })
      this.netPools.set(chain, out)
      return out
    } catch (e) {
      if (hit) return hit
      throw e
    }
  }

  /**
   * Trading activity on the whole chain in 24 hours. First choice: every pool GeckoTerminal lists for the network, whatever its tokens
   * (so a pool of a token we do not list still counts). If that source cannot answer, the pools of the listed tokens from DexScreener,
   * labelled as such. The caller gets the source and the coverage, so the page never presents a partial figure as the whole.
   */
  async activity(chainId: number, tokens: { address: string; symbol: string }[]): Promise<PoolActivity> {
    const chain = CHAIN_SLUGS[chainId]
    if (!chain) throw new Error('unsupported chain')
    try {
      const net = await this.networkPools(chainId, 8)
      return summarizePools(
        net.pools.map((p) => ({ pair: p.pair, label: `${p.base.symbol}/${p.quote.symbol}`, dex: p.dex, volume24hUsd: p.volume24hUsd, liquidityUsd: p.liquidityUsd })),
        { source: 'geckoterminal', coverage: net.exhausted ? 'all' : 'top', at: net.at },
      )
    } catch (e) {
      await this.topMarkets(chainId, tokens, { limit: 120 }).catch(() => undefined)
      const tracked = this.tracked.get(chain)
      if (tracked) return tracked
      throw e
    }
  }

  /** Candles for a token's deepest pool, priced in USD. Served from cache, or stale cache when the upstream fails. */
  async candles(chainId: number, token: string, tf: Timeframe, opts: { minTtlMs?: number; reserve?: number } = {}): Promise<{ pool: DexPool; candles: DexCandle[]; stale: boolean } | null> {
    const pool = await this.pool(chainId, token)
    if (!pool) return null
    const spec = SPECS[tf]
    const key = `${pool.pair}:${token.toLowerCase()}:${tf}`
    const hit = this.candleCache.get(key)
    if (hit && this.now() - hit.at < Math.max(spec.ttlMs, opts.minTtlMs ?? 0)) return { pool, candles: hit.value, stale: false }
    try {
      const candles = await this.share(`ohlcv:${key}`, async () => {
        const limit = spec.bucket ? 600 : 300
        const res = await this.candleFetch(`/networks/${pool.chain}/pools/${pool.pair}/ohlcv/${spec.unit}?aggregate=${spec.aggregate}&limit=${limit}&currency=usd&token=${token.toLowerCase()}`, opts.reserve ?? 0)
        if (!res || res.status === 429) throw new ChartBusyError()
        if (!res.ok) throw new Error(`geckoterminal answered ${res.status}`)
        const json = (await res.json()) as { data?: { attributes?: { ohlcv_list?: unknown } } }
        const raw = parseOhlcv(json.data?.attributes?.ohlcv_list)
        const out = spec.bucket ? bucketCandles(raw, spec.bucket, 345_600) : raw
        try {
          this.onCandles?.(chainId, token, tf, out)
        } catch {
          // A listener never breaks the chart.
        }
        return out
      })
      this.candleCache.set(key, { at: this.now(), value: candles })
      if (this.candleCache.size > 4000) this.candleCache.delete(this.candleCache.keys().next().value as string)
      return { pool, candles, stale: false }
    } catch (e) {
      if (hit) return { pool, candles: hit.value, stale: true }
      throw e
    }
  }
}

export interface VolumeTrend {
  /** Unix seconds of the start of each hour, ascending. */
  times: number[]
  /** USD traded in that hour across the pools that were counted. */
  volumeUsd: number[]
  /** Symbols of the pools that were counted. */
  pools: string[]
  /** Volume of the latest 12 hours against the 12 before, as a fraction (0.1 is +10%). Null when there is no earlier volume to compare. */
  changePct: number | null
}

/** Sums hourly volume over several pools onto one hourly axis (the last 24 hours that any pool has). Pure, for tests. */
export function sumHourlyVolume(series: { symbol: string; candles: DexCandle[] }[]): VolumeTrend {
  const byHour = new Map<number, number>()
  const counted: string[] = []
  for (const { symbol, candles } of series) {
    if (candles.length === 0) continue
    counted.push(symbol)
    for (const c of candles.slice(-24)) byHour.set(c.time, (byHour.get(c.time) ?? 0) + c.volume)
  }
  const times = [...byHour.keys()].sort((a, b) => a - b).slice(-24)
  const volumeUsd = times.map((t) => byHour.get(t) ?? 0)
  const recent = volumeUsd.slice(-12).reduce((a, b) => a + b, 0)
  const before = volumeUsd.slice(-24, -12).reduce((a, b) => a + b, 0)
  return { times, volumeUsd, pools: counted, changePct: before > 0 ? recent / before - 1 : null }
}
