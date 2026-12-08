/**
 * Data and rules of the Markets page. Arc tokens only, real data only.
 *
 * Where the numbers come from:
 *  - Arc Mainnet: every token with a real pool (DexScreener, through the backend: /api/market/board), with a sparkline, 24h high and low
 *    from pool candles (/api/market/spark).
 *  - Arc Testnet: the test tokens that follow a Coinbase reference price (live stats and candles). Testnet has no pools of its own.
 *    Markets that exist only on Mainnet are still listed, with their real Mainnet numbers and a "Mainnet data" mark, so the table is
 *    never empty. A Mainnet-sourced market is never traded on Testnet: choosing it opens a prompt (see `tradeRoute`).
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { fetchCandles, fetchStats } from './market'
import { NETWORKS, type NetworkConfig, type TokenInfo } from './networks'

/** The chain whose pools supply real market data. */
export const MARKET_DATA_CHAIN = NETWORKS.arc.chainId

export type MarketSource = 'arc-mainnet' | 'arc-testnet'

export interface MarketRow {
  /** Unique: the source chain and the token address there. */
  key: string
  symbol: string
  name: string
  logoURI: string | null
  /** Token address on the source chain. */
  address: string
  source: MarketSource
  /** USD price. */
  price: number
  change24hPct: number | null
  /** USD traded in 24 hours. */
  volume24hUsd: number | null
  liquidityUsd: number | null
  /** Known up front on Testnet (Coinbase stats); on Mainnet they come from the sparkline call. */
  high24h: number | null
  low24h: number | null
  /** Coinbase product, Testnet rows only. */
  product?: string
  dex?: string
  url?: string | null
}

export interface BoardResponse {
  chainId: number
  markets: {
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
  }[]
  totalVolume24hUsd: number
  totalLiquidityUsd: number
  source?: 'geckoterminal' | 'dexscreener'
}

/** Trading on the whole chain in 24 hours, with the source and the coverage it was counted over (`GET /market/activity`). */
export interface ActivityResponse {
  source: 'geckoterminal' | 'dexscreener'
  /** `all`: every pool the source lists; `top`: only its busiest pools; `tracked`: only the pools of the tokens we list. */
  coverage: 'all' | 'top' | 'tracked'
  totalVolume24hUsd: number
  totalLiquidityUsd: number
  activePools: number
  pools: number
  top: { pair: string; label: string; dex: string; volume24hUsd: number }[]
  at: number
  trackedMarkets: number
  trackedVolume24hUsd: number
  shares: { label: string; share: number }[]
}

export const SOURCE_NAMES: Record<ActivityResponse['source'], string> = { geckoterminal: 'GeckoTerminal', dexscreener: 'DexScreener' }

/** What the volume figure is made of, in words: "every pool", "the 100 busiest pools" or "the pools of listed tokens". */
export function coverageText(a: Pick<ActivityResponse, 'coverage' | 'pools'>): string {
  if (a.coverage === 'all') return `all ${a.pools} pools on Arc`
  if (a.coverage === 'top') return `the ${a.pools} busiest pools on Arc`
  return `the ${a.pools} pools of listed tokens`
}

export interface TrendResponse {
  times: number[]
  volumeUsd: number[]
  pools: string[]
  changePct: number | null
  sharePct: number | null
}

export interface SparkResponse {
  points: number[]
  high: number | null
  low: number | null
  busy?: boolean
}

export const marketKey = (source: MarketSource, address: string) => `${source}:${address.toLowerCase()}`

export function rowsFromBoard(board: BoardResponse | undefined): MarketRow[] {
  return (board?.markets ?? []).map((m) => ({
    key: marketKey('arc-mainnet', m.token),
    symbol: m.symbol,
    name: m.name,
    logoURI: m.logoURI,
    address: m.token,
    source: 'arc-mainnet' as const,
    price: m.priceUsd,
    change24hPct: m.change24hPct,
    volume24hUsd: m.volume24hUsd,
    liquidityUsd: m.liquidityUsd,
    high24h: null,
    low24h: null,
    dex: m.dex,
    url: m.url,
  }))
}

export interface TestnetStat {
  token: TokenInfo
  last: number
  changePct: number
  high: number
  low: number
}

export function rowsFromTestnet(stats: (TestnetStat | undefined)[]): MarketRow[] {
  const out: MarketRow[] = []
  for (const s of stats) {
    if (!s || !(s.last > 0)) continue
    out.push({
      key: marketKey('arc-testnet', s.token.address),
      symbol: s.token.symbol,
      name: s.token.name,
      logoURI: s.token.logoURI ?? null,
      address: s.token.address,
      source: 'arc-testnet',
      price: s.last,
      change24hPct: s.changePct * 100,
      // Coinbase's volume is the exchange's, not Arc's, so it is not shown as the market's volume.
      volume24hUsd: null,
      liquidityUsd: null,
      high24h: s.high,
      low24h: s.low,
      product: s.token.referenceProduct,
    })
  }
  return out
}

/**
 * The table for the chosen network. On Mainnet: its pools. On Testnet: the test tokens that have live reference prices, then the
 * Mainnet markets that Testnet has no token for (a Mainnet market whose symbol a test token already carries is not repeated).
 */
export function buildRows(network: NetworkConfig, mainnet: MarketRow[], testnet: MarketRow[]): MarketRow[] {
  if (!network.isTestnet) return mainnet
  const taken = new Set(testnet.map((r) => r.symbol.toUpperCase()))
  return [...testnet, ...mainnet.filter((r) => !taken.has(r.symbol.toUpperCase()))]
}

/** The source whose markets lead the lists on this network. */
export const nativeSource = (network: NetworkConfig): MarketSource => (network.isTestnet ? 'arc-testnet' : 'arc-mainnet')

/** Whether the market's data (and its token) live on the network the app is on. */
export function isOnNetwork(row: MarketRow, network: NetworkConfig): boolean {
  return row.source === nativeSource(network)
}

export type TradeRoute =
  | { kind: 'trade' }
  /** The data comes from Arc Mainnet while the app is on Testnet: ask before anything else. `twin` is a Testnet token with the same symbol, if there is one. */
  | { kind: 'mainnet-prompt'; twin: TokenInfo | null }

/** What happens when someone chooses to trade a market. A Mainnet-sourced row on Testnet never trades silently. */
export function tradeRoute(row: MarketRow, network: NetworkConfig): TradeRoute {
  if (isOnNetwork(row, network)) return { kind: 'trade' }
  if (row.source === 'arc-mainnet' && network.isTestnet) {
    const twin = network.bases.find((t) => t.symbol.toUpperCase() === row.symbol.toUpperCase()) ?? null
    return { kind: 'mainnet-prompt', twin }
  }
  return { kind: 'trade' }
}

// ---------------------------------------------------------------- tabs, sorting, filtering

export type MarketTab = 'top' | 'favorites' | 'trending' | 'new' | 'gainers'
export type SortKey = 'symbol' | 'price' | 'high' | 'low' | 'volume' | 'liquidity' | 'change'
export interface SortState {
  key: SortKey
  dir: 'asc' | 'desc'
}

const num = (v: number | null | undefined, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback)

export function sortRows(rows: MarketRow[], sort: SortState): MarketRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1
  const pick = (r: MarketRow): number | string => {
    switch (sort.key) {
      case 'symbol':
        return r.symbol.toUpperCase()
      case 'price':
        return r.price
      case 'high':
        return num(r.high24h, -Infinity)
      case 'low':
        return num(r.low24h, -Infinity)
      case 'volume':
        return num(r.volume24hUsd, -Infinity)
      case 'liquidity':
        return num(r.liquidityUsd, -Infinity)
      case 'change':
        return num(r.change24hPct, -Infinity)
    }
  }
  return [...rows].sort((a, b) => {
    const x = pick(a)
    const y = pick(b)
    if (typeof x === 'string' || typeof y === 'string') return sign * String(x).localeCompare(String(y))
    // Rows with no value for the column go last whichever way it is sorted.
    if (x === -Infinity && y !== -Infinity) return 1
    if (y === -Infinity && x !== -Infinity) return -1
    return sign * (x - y) || a.symbol.localeCompare(b.symbol)
  })
}

export function filterRows(rows: MarketRow[], query: string): MarketRow[] {
  const q = query.trim().toLowerCase()
  if (!q) return rows
  return rows.filter((r) => r.symbol.toLowerCase().includes(q) || r.name.toLowerCase().includes(q) || r.address.toLowerCase().startsWith(q))
}

/**
 * The rows of a tab. Top: busiest first. Trending: the same, but only markets that moved at least 1% either way. Gainers: biggest rise first.
 * New: no listing date is known for a token, so this tab is the smallest pools (the ones most likely to be new), and says so in the page.
 */
/** Busiest first; with `first` set, markets of that source come ahead of the rest (a Testnet row has no volume figure of its own). */
function byVolume(rows: MarketRow[], first?: MarketSource): MarketRow[] {
  const sorted = sortRows(rows, { key: 'volume', dir: 'desc' })
  return first ? [...sorted.filter((r) => r.source === first), ...sorted.filter((r) => r.source !== first)] : sorted
}

export function tabRows(rows: MarketRow[], tab: MarketTab, favorites: ReadonlySet<string>, first?: MarketSource): MarketRow[] {
  switch (tab) {
    case 'favorites':
      return rows.filter((r) => favorites.has(r.key))
    case 'trending':
      return byVolume(rows.filter((r) => Math.abs(num(r.change24hPct, 0)) >= 1), first)
    case 'new':
      return sortRows(rows.filter((r) => r.liquidityUsd !== null), { key: 'liquidity', dir: 'asc' })
    case 'gainers':
      return sortRows(rows.filter((r) => num(r.change24hPct, 0) > 0), { key: 'change', dir: 'desc' })
    default:
      return byVolume(rows, first)
  }
}

/** The five best risers or fallers. A market with no change figure is left out. */
export function movers(rows: MarketRow[], side: 'gainers' | 'losers', count = 5): MarketRow[] {
  const have = rows.filter((r) => r.change24hPct !== null)
  return sortRows(have, { key: 'change', dir: side === 'gainers' ? 'desc' : 'asc' })
    .filter((r) => (side === 'gainers' ? (r.change24hPct as number) > 0 : (r.change24hPct as number) < 0))
    .slice(0, count)
}

/** The busiest markets and the newest-by-liquidity ones, for the first card. */
export function trending(rows: MarketRow[], by: 'volume' | 'new', count = 5, first?: MarketSource): MarketRow[] {
  return by === 'volume' ? byVolume(rows, first).slice(0, count) : sortRows(rows.filter((r) => r.liquidityUsd !== null), { key: 'liquidity', dir: 'asc' }).slice(0, count)
}

// ---------------------------------------------------------------- formatting

/** A dollar amount that stays short: $1.2K, $3.45M, $2.1B. Below one thousand it keeps cents. */
export function compactUsd(n: number): string {
  if (!Number.isFinite(n)) return '-'
  const abs = Math.abs(n)
  if (abs >= 1e12) return `$${(n / 1e12).toFixed(2)}T`
  if (abs >= 1e9) return `$${(n / 1e9).toFixed(2)}B`
  if (abs >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
  if (abs >= 1e3) return `$${(n / 1e3).toFixed(1)}K`
  return `$${n.toFixed(2)}`
}

/** A price with enough digits to mean something: 47,623.63, 59.49, 0.000001953 (kept to four significant digits under one). */
export function priceText(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '-'
  if (n >= 1000) return n.toLocaleString('en-US', { maximumFractionDigits: 2, minimumFractionDigits: 2 })
  if (n >= 1) return n.toLocaleString('en-US', { maximumFractionDigits: 4 })
  return n.toLocaleString('en-US', { maximumSignificantDigits: 4, maximumFractionDigits: 12 })
}

export function changeText(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '-'
  return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
}

// ---------------------------------------------------------------- favourites (kept in this browser)

const FAV_KEY = 'tactora-market-favorites-v1'
const listeners = new Set<() => void>()
let favCache: ReadonlySet<string> | null = null

function readFavorites(): ReadonlySet<string> {
  if (favCache) return favCache
  try {
    const raw = JSON.parse(localStorage.getItem(FAV_KEY) ?? '[]') as unknown
    favCache = new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string' && k.length < 100).slice(0, 500) : [])
  } catch {
    favCache = new Set()
  }
  return favCache
}

export function toggleFavorite(key: string): void {
  const next = new Set(readFavorites())
  if (!next.delete(key)) next.add(key)
  favCache = next
  try {
    localStorage.setItem(FAV_KEY, JSON.stringify([...next]))
  } catch {
    // Storage can be blocked: the star still works until the page closes.
  }
  listeners.forEach((l) => l())
}

export function useFavorites(): { favorites: ReadonlySet<string>; toggle: (key: string) => void } {
  const favorites = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => void listeners.delete(cb)
    },
    readFavorites,
    () => new Set<string>(),
  )
  return { favorites, toggle: toggleFavorite }
}

// ---------------------------------------------------------------- handing a chosen market to the Trade page

const PICK_KEY = 'tactora-market-pick-v1'

/** The Trade page opens on this token (an address on the network it is on). Used once. */
export function pickMarketForTrade(address: string): void {
  try {
    sessionStorage.setItem(PICK_KEY, address)
  } catch {
    // Without storage the Trade page simply opens on its first token.
  }
}

/** Reads the pick without removing it (a dev double render must see it twice); the Trade page calls `clearPickedMarket` once it has used it. */
export function peekPickedMarket(): string | undefined {
  try {
    return sessionStorage.getItem(PICK_KEY) ?? undefined
  } catch {
    return undefined
  }
}

export function clearPickedMarket(): void {
  try {
    sessionStorage.removeItem(PICK_KEY)
  } catch {
    // nothing to clear
  }
}

// ---------------------------------------------------------------- hooks

export const BOARD_KEY = ['markets-board', MARKET_DATA_CHAIN] as const

export async function fetchBoard(): Promise<BoardResponse> {
  const res = await fetch(`/api/market/board?chainId=${MARKET_DATA_CHAIN}`)
  if (!res.ok) throw new Error('Market data is unavailable right now.')
  return (await res.json()) as BoardResponse
}

/** Every Arc Mainnet token with a real pool. Always asked from Mainnet: it is the only chain with pools. */
export function useMainnetBoard(enabled = true) {
  return useQuery({ queryKey: BOARD_KEY, enabled, refetchInterval: 60_000, staleTime: 30_000, retry: 1, queryFn: fetchBoard })
}

/** Volume, liquidity and active pools of the whole chain. Always Mainnet: the only chain with pools. */
export function useChainActivity(enabled = true) {
  return useQuery({
    queryKey: ['markets-activity', MARKET_DATA_CHAIN],
    enabled,
    refetchInterval: 2 * 60_000,
    staleTime: 60_000,
    retry: 1,
    queryFn: async (): Promise<ActivityResponse> => {
      const res = await fetch(`/api/market/activity?chainId=${MARKET_DATA_CHAIN}`)
      if (!res.ok) throw new Error('activity unavailable')
      return (await res.json()) as ActivityResponse
    },
  })
}

export function useVolumeTrend(enabled: boolean) {
  return useQuery({
    queryKey: ['markets-trend', MARKET_DATA_CHAIN],
    enabled,
    refetchInterval: 5 * 60_000,
    staleTime: 2 * 60_000,
    retry: 1,
    queryFn: async (): Promise<TrendResponse> => {
      const res = await fetch(`/api/market/trend?chainId=${MARKET_DATA_CHAIN}`)
      if (!res.ok) throw new Error('trend unavailable')
      return (await res.json()) as TrendResponse
    },
  })
}

/** Coinbase stats for the Testnet tokens that follow a reference price. */
export function useTestnetStats(network: NetworkConfig) {
  const tokens = useMemo(() => (network.isTestnet ? network.bases.filter((t) => t.referenceProduct) : []), [network])
  const queries = useQueries({
    queries: tokens.map((t) => ({
      queryKey: ['markets-testnet-stats', t.referenceProduct],
      refetchInterval: 30_000,
      staleTime: 20_000,
      retry: 1,
      queryFn: () => fetchStats(t.referenceProduct as string),
    })),
  })
  const stats: (TestnetStat | undefined)[] = tokens.map((token, i) => {
    const s = queries[i]?.data
    return s ? { token, last: s.last, changePct: s.changePct, high: s.high, low: s.low } : undefined
  })
  return { stats, loading: queries.some((q) => q.isLoading) }
}

// Sparklines are loaded a few at a time so a page of fifty rows does not fire fifty requests at once.
let active = 0
const waiting: (() => void)[] = []
function slot<T>(job: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const run = () => {
      active++
      job()
        .then(resolve, reject)
        .finally(() => {
          active--
          waiting.shift()?.()
        })
    }
    if (active < 3) run()
    else waiting.push(run)
  })
}

/** The hourly line, 24h high and low of one row. Mainnet: pool candles through the backend. Testnet: Coinbase candles. `null` while unknown. */
export function useRowSpark(row: MarketRow, enabled = true) {
  const q = useQuery({
    queryKey: ['markets-spark', row.key],
    enabled,
    staleTime: 8 * 60_000,
    gcTime: 30 * 60_000,
    retry: 0,
    queryFn: (): Promise<SparkResponse> =>
      slot(async () => {
        if (row.source === 'arc-testnet' && row.product) {
          const candles = (await fetchCandles(row.product, '1h', 1)).slice(-24)
          return { points: candles.map((c) => c.close), high: candles.length ? Math.max(...candles.map((c) => c.high)) : null, low: candles.length ? Math.min(...candles.map((c) => c.low)) : null }
        }
        const res = await fetch(`/api/market/spark?chainId=${MARKET_DATA_CHAIN}&token=${row.address}`)
        if (!res.ok) return { points: [], high: null, low: null }
        return (await res.json()) as SparkResponse
      }),
  })
  // `null` means "still loading"; a failed call is an empty answer (dashes), so a row never shows a loading mark forever.
  return q.isError ? NO_SPARK : (q.data ?? null)
}

const NO_SPARK: SparkResponse = { points: [], high: null, low: null }

/** The "/" key focuses the search box (not while typing in another field). */
export function useSlashFocus(focus: () => void) {
  const stable = useCallback(() => focus(), [focus])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const el = e.target
      if (el instanceof HTMLElement && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return
      e.preventDefault()
      stable()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [stable])
}

