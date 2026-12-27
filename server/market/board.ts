/**
 * The data behind the Markets page: every token on Arc that has a real pool, with its price, 24h change, volume and liquidity
 * (DexScreener, through DexData), plus an hourly volume trend (GeckoTerminal candles). The day line, high and low of each market
 * are kept by SparkStore (sparks.ts).
 *
 * Nothing is invented. A token with no pool is not listed. A figure that cannot be had is missing and the page shows a dash.
 * Candle calls use a reserve so the Trade chart always keeps part of the budget.
 */
import { sumHourlyVolume, type DexCandle, type DexData, type DexPool, type PoolActivity, type VolumeTrend } from './dex'

/** What builds the page's data: the chain-first view (live.ts) on the site, or the APIs alone (the admin panel). */
type Markets = Pick<DexData, 'topMarkets' | 'sourceOf' | 'activity'>

export interface ListedToken {
  address: string
  symbol: string
  name: string
  logoURI?: string
}

export interface BoardMarket {
  token: string
  symbol: string
  name: string
  logoURI: string | null
  priceUsd: number
  change24hPct: number | null
  volume24hUsd: number
  liquidityUsd: number
  dex: string
  url: string | null
  live?: boolean
  /** Fully diluted value, when the pool source says it. */
  fdvUsd?: number | null
}

export interface Board {
  chainId: number
  markets: BoardMarket[]
  /** Volume and liquidity of the listed markets' deepest pools only (the table). The whole chain's figure is `activityFor`. */
  totalVolume24hUsd: number
  totalLiquidityUsd: number
  /** Which service the pool numbers came from (DexScreener, or GeckoTerminal when it could not answer). */
  source: PoolActivity['source']
}

/** Pools with at least this much liquidity are listed; below it a "price" is one trade away from meaning nothing. */
const MIN_LIQUIDITY_USD = 1_000
/** Sparklines and trend calls leave this many Gecko calls per minute for the chart. */
export const CHART_RESERVE = 3
/** The trend's candles may be this old: the background reads them often enough that they are usually cached. */
const TREND_TTL_MS = 30 * 60_000

export function boardRow(pool: DexPool, listed: Map<string, ListedToken>): BoardMarket {
  const t = listed.get(pool.token)
  return {
    token: pool.token,
    symbol: pool.symbol,
    name: t?.name ?? pool.symbol,
    logoURI: t?.logoURI && t.logoURI.startsWith('https://') ? t.logoURI : null,
    priceUsd: pool.priceUsd,
    change24hPct: pool.change24hPct,
    volume24hUsd: pool.volume24hUsd,
    liquidityUsd: pool.liquidityUsd,
    dex: pool.dex,
    url: pool.url,
    fdvUsd: pool.fdvUsd ?? null,
    // Set by the chain-first view (live.ts): the price and 24h figures were read from the chain.
    ...('live' in pool ? { live: Boolean(pool.live) } : {}),
  }
}

export async function buildBoard(dex: Markets, chainId: number, listed: ListedToken[]): Promise<Board> {
  const byAddress = new Map(listed.map((t) => [t.address.toLowerCase(), t]))
  const pools = await dex.topMarkets(chainId, listed, { limit: 120, minLiquidityUsd: MIN_LIQUIDITY_USD })
  const markets = pools.map((p) => boardRow(p, byAddress))
  return {
    chainId,
    markets,
    totalVolume24hUsd: markets.reduce((a, m) => a + m.volume24hUsd, 0),
    totalLiquidityUsd: markets.reduce((a, m) => a + m.liquidityUsd, 0),
    source: dex.sourceOf(chainId),
  }
}

export interface ChainActivity extends PoolActivity {
  /** The listed markets (the table) and the volume of their deepest pools, for comparison with the whole chain. */
  trackedMarkets: number
  trackedVolume24hUsd: number
  /** How the busiest pools split the counted volume, as fractions, with the rest as one slice. Empty when there is no volume. */
  shares: { label: string; share: number }[]
}

/**
 * Trading on the whole chain in the last 24 hours: every pool the network list knows (not only the listed tokens), the number of pools
 * with trading, their liquidity, and how the busiest pools split the volume. `source` and `coverage` say what the figure is made of.
 */
export async function activityFor(dex: Markets, chainId: number, listed: ListedToken[], board: Board): Promise<ChainActivity> {
  const a = await dex.activity(chainId, listed)
  const total = a.totalVolume24hUsd
  const top = a.top.slice(0, 5)
  const shares = total > 0 ? top.map((p) => ({ label: p.label, share: p.volume24hUsd / total })) : []
  const rest = total > 0 ? 1 - shares.reduce((s, x) => s + x.share, 0) : 0
  if (rest > 0.0005) shares.push({ label: 'Other pools', share: rest })
  return { ...a, trackedMarkets: board.markets.length, trackedVolume24hUsd: board.totalVolume24hUsd, shares }
}

/** Hourly volume of the five busiest pools. Their candles are the same ones the sparklines use, so this is mostly served from cache. */
export async function trendFor(dex: Pick<DexData, 'candles'>, board: Board): Promise<VolumeTrend & { sharePct: number | null }> {
  const top = board.markets.slice(0, 5)
  const series: { symbol: string; candles: DexCandle[] }[] = []
  for (const m of top) {
    try {
      const out = await dex.candles(board.chainId, m.token, '1h', { minTtlMs: TREND_TTL_MS, reserve: CHART_RESERVE })
      if (out) series.push({ symbol: m.symbol, candles: out.candles })
    } catch {
      // A pool whose candles are unavailable is left out, and the page says how many pools it counted.
    }
  }
  const trend = sumHourlyVolume(series)
  const counted = top.filter((m) => trend.pools.includes(m.symbol)).reduce((a, m) => a + m.volume24hUsd, 0)
  return { ...trend, sharePct: board.totalVolume24hUsd > 0 && trend.pools.length > 0 ? counted / board.totalVolume24hUsd : null }
}
