import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { fetchCandles, fetchStats, priceDecimals } from '@/trading/market'
import { fmtPct } from '@/trading/format'
import { TokenBase } from './TokenIcon'

/** A small smooth line over the closing prices. Real candles from the same feed as the chart. */
function Spark({ points, up }: { points: number[]; up: boolean }) {
  const W = 48
  const H = 22
  if (points.length < 2) return <div className="hidden h-[22px] w-12 shrink-0 lg:block" aria-hidden="true" />
  const lo = Math.min(...points)
  const hi = Math.max(...points)
  const span = hi - lo || 1
  const xy = points.map((p, i) => [(i / (points.length - 1)) * W, 2 + (1 - (p - lo) / span) * (H - 4)] as const)
  // Catmull-Rom to a smooth cubic path.
  let d = `M${xy[0][0].toFixed(1)} ${xy[0][1].toFixed(1)}`
  for (let i = 0; i < xy.length - 1; i++) {
    const p0 = xy[i - 1] ?? xy[i], p1 = xy[i], p2 = xy[i + 1], p3 = xy[i + 2] ?? p2
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="hidden h-[22px] w-12 shrink-0 overflow-visible lg:block" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinecap="round" className={up ? 'stroke-[rgb(var(--candle-up))]' : 'stroke-[rgb(var(--candle-down))]'} />
    </svg>
  )
}

/** The numbers of a token's deepest pool on Arc, as the backend serves them (DexScreener). */
interface PoolNumbers {
  priceUsd: number
  change24hPct: number | null
}

/** One market. Testnet: a test token that follows a Coinbase price (product). Mainnet: a token with a real pool on Arc (pool). */
export interface TileModel {
  symbol: string
  name: string
  token: TokenInfo
  product?: string
  pool?: PoolNumbers
}

function Tile({ m, chainId, active, onPick }: { m: TileModel; chainId: number; active: boolean; onPick: () => void }) {
  const product = m.product
  const stats = useQuery({ queryKey: ['strip-stats', product], enabled: Boolean(product), queryFn: () => fetchStats(product as string), refetchInterval: 30_000, staleTime: 20_000, retry: 1 })
  const candles = useQuery({
    queryKey: ['strip-candles', product ?? `${chainId}:${m.token.address.toLowerCase()}`],
    refetchInterval: 180_000,
    staleTime: 90_000,
    retry: 1,
    queryFn: async (): Promise<number[]> => {
      if (product) return (await fetchCandles(product, '1h', 1)).slice(-48).map((c) => c.close)
      // A pool token: the same candles as its chart, from the pool, through the backend. A failure only means no line on the card.
      const res = await fetch(`/api/market/candles?chainId=${chainId}&token=${m.token.address}&tf=1h`)
      if (!res.ok) return []
      const b = (await res.json()) as { candles?: { close: number }[] }
      return (b.candles ?? []).slice(-48).map((c) => c.close)
    },
  })
  const points = useMemo(() => candles.data ?? [], [candles.data])
  const s: { last: number; changePct: number } | undefined = m.pool ? { last: m.pool.priceUsd, changePct: (m.pool.change24hPct ?? 0) / 100 } : stats.data
  const up = (s?.changePct ?? 0) >= 0
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={active}
      aria-label={`${m.name}${s ? `, ${s.last.toLocaleString(undefined, { maximumFractionDigits: priceDecimals(s.last) })} US dollars, ${fmtPct(s.changePct)}` : ''}. Trade this market`}
      title={m.pool ? `${m.name}: price from its deepest pool on Arc` : `${m.name}: trade this market`}
      className={clsx('press flex h-[58px] w-full min-w-0 items-center gap-2 rounded-2xl bg-panel px-2.5 text-left shadow-card hover:shadow-hard', active && 'ring-2 ring-ink')}
    >
      <TokenBase token={{ symbol: m.symbol }} size={24} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center justify-between gap-1">
          <span className="truncate text-[13px] font-semibold leading-tight">{m.symbol}</span>
          {s && <span className={clsx('num shrink-0 text-[11px] font-semibold leading-tight', up ? 'text-up' : 'text-down')}>{fmtPct(s.changePct)}</span>}
        </span>
        <span className="mt-0.5 flex items-center justify-between gap-1.5">
          <span className="num truncate text-[15px] font-medium leading-tight">
            {s ? s.last.toLocaleString(undefined, { maximumFractionDigits: priceDecimals(s.last) }) : <span className="inline-block h-4 w-14 animate-pulse rounded bg-raised align-middle" />}
          </span>
          <Spark points={points} up={up} />
        </span>
      </span>
    </button>
  )
}

type TopMarket = PoolNumbers & { token: string; symbol: string; name: string }

/** Markets with a real pool on Arc, the busiest first (24h volume), from the backend. Stablecoins and thin pools are left out there. */
function useArcMarkets(chainId: number, enabled: boolean) {
  return useQuery({
    queryKey: ['arc-top-markets', chainId],
    enabled,
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: 1,
    queryFn: async (): Promise<TopMarket[]> => {
      const res = await fetch(`/api/market/top?chainId=${chainId}`)
      if (!res.ok) throw new Error('markets unavailable')
      const b = (await res.json()) as { markets?: TopMarket[] }
      return b.markets ?? []
    },
  })
}

const COUNT = 8
/** Two across on a phone, four on a tablet, two beside the order panel on a small laptop, four on a wide screen; a short last row stretches. */
const CELL = 'min-w-0 grow basis-[calc(50%-4px)] md:basis-[calc(25%-6px)] lg:basis-[calc(50%-4px)] xl:basis-[calc(25%-6px)]'

/**
 * The market cards under the chart: small buttons that fill their row exactly (the last row stretches, so there is never a gap) and
 * never scroll. Mainnet shows only the tokens that have a pool on Arc, busiest first, and a token with no pool is simply not shown;
 * testnet shows its test tokens. Choosing a card switches the chart and the order form to that token.
 */
export function MarketStrip({ network, bases, selected, onSelect }: { network: NetworkConfig; bases: TokenInfo[]; selected: TokenInfo | undefined; onSelect: (t: TokenInfo) => void }) {
  const top = useArcMarkets(network.chainId, !network.isTestnet)
  let tiles: TileModel[] = []
  if (network.isTestnet) {
    tiles = bases.filter((t) => t.referenceProduct).map((t) => ({ symbol: t.symbol, name: t.name, token: t, product: t.referenceProduct }))
  } else {
    for (const p of top.data ?? []) {
      const token = bases.find((t) => t.address.toLowerCase() === p.token.toLowerCase())
      if (token) tiles.push({ symbol: p.symbol, name: p.name, token, pool: p })
    }
  }
  tiles = tiles.slice(0, COUNT)
  const pending = !network.isTestnet && (top.isLoading || (bases.length === 0 && !top.isError))
  if (pending) {
    return (
      <ul className="flex flex-wrap gap-2" aria-label="Markets" aria-busy="true">
        {Array.from({ length: COUNT }, (_, i) => (
          <li key={i} className={clsx(CELL, 'h-[58px] animate-pulse rounded-2xl bg-panel/70')} />
        ))}
      </ul>
    )
  }
  if (tiles.length === 0) {
    return !network.isTestnet ? <p className="px-1 text-xs text-mute">{top.isError ? 'Pool data is unavailable right now.' : 'No token has a pool with liquidity on Arc yet.'}</p> : null
  }
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Markets">
      {tiles.map((t) => (
        <li key={t.token.address} className={CELL}>
          <Tile m={t} chainId={network.chainId} active={selected?.address === t.token.address} onPick={() => onSelect(t.token)} />
        </li>
      ))}
    </ul>
  )
}
