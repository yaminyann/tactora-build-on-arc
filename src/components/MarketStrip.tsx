import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import type { TokenInfo } from '@/trading/networks'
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

/** One market. A listed token selects it for trading; any other market shows its reference chart (and says so on the chart). */
export interface TileModel {
  symbol: string
  name: string
  product: string
  /** The token to select on click. Absent for markets that only have a reference price on this network. */
  token?: TokenInfo
}

function Tile({ m, active, onPick }: { m: TileModel; active: boolean; onPick: () => void }) {
  const stats = useQuery({ queryKey: ['strip-stats', m.product], queryFn: () => fetchStats(m.product), refetchInterval: 30_000, staleTime: 20_000, retry: 1 })
  const candles = useQuery({ queryKey: ['strip-candles', m.product], queryFn: () => fetchCandles(m.product, '1h', 1), refetchInterval: 120_000, staleTime: 60_000, retry: 1 })
  const points = useMemo(() => (candles.data ?? []).slice(-48).map((c) => c.close), [candles.data])
  const s = stats.data
  const up = (s?.changePct ?? 0) >= 0
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={active}
      aria-label={`${m.name}${s ? `, ${s.last.toLocaleString(undefined, { maximumFractionDigits: priceDecimals(s.last) })} US dollars, ${fmtPct(s.changePct)}` : ''}. ${m.token ? 'Trade this market' : 'Show its reference chart'}`}
      title={m.token ? `${m.name}: trade this market` : `${m.name}: reference price from Coinbase. It is not listed on this network, so the chart is for reference only.`}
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

/** Popular markets that fill the row when the network lists fewer than eight. Display only unless the token picker has them. */
const FILLERS: { symbol: string; name: string; product: string }[] = [
  { symbol: 'BTC', name: 'Bitcoin', product: 'BTC-USD' },
  { symbol: 'ETH', name: 'Ether', product: 'ETH-USD' },
  { symbol: 'SOL', name: 'Solana', product: 'SOL-USD' },
  { symbol: 'LINK', name: 'Chainlink', product: 'LINK-USD' },
  { symbol: 'AVAX', name: 'Avalanche', product: 'AVAX-USD' },
  { symbol: 'XRP', name: 'XRP', product: 'XRP-USD' },
  { symbol: 'DOGE', name: 'Dogecoin', product: 'DOGE-USD' },
  { symbol: 'ADA', name: 'Cardano', product: 'ADA-USD' },
  { symbol: 'LTC', name: 'Litecoin', product: 'LTC-USD' },
  { symbol: 'DOT', name: 'Polkadot', product: 'DOT-USD' },
]

const COUNT = 8

/**
 * The eight markets the app has a reference feed for, as a grid of small cards that fills its row exactly (four across on a wide screen,
 * two on a phone, no scrolling). A listed token switches the chart and the order form; any other market opens its reference chart.
 */
export function MarketStrip({ bases, selected, view, onSelect, onView }: { bases: TokenInfo[]; selected: TokenInfo | undefined; view: TileModel | null; onSelect: (t: TokenInfo) => void; onView: (m: TileModel) => void }) {
  const own: TileModel[] = bases.filter((t) => t.referenceProduct).map((t) => ({ symbol: t.symbol, name: t.name, product: t.referenceProduct as string, token: t }))
  const used = new Set(own.map((t) => t.product))
  const fill: TileModel[] = []
  for (const f of FILLERS) {
    if (own.length + fill.length >= COUNT) break
    if (used.has(f.product)) continue
    fill.push({ ...f, token: bases.find((t) => t.symbol === f.symbol) })
  }
  const tiles = [...own, ...fill].slice(0, COUNT)
  return (
    <ul className="grid grid-cols-2 gap-2 md:grid-cols-4 lg:grid-cols-2 xl:grid-cols-4" aria-label="Markets">
      {tiles.map((t) => (
        <li key={t.product + t.symbol} className="min-w-0">
          <Tile m={t} active={view ? view.product === t.product && !t.token : Boolean(t.token) && selected?.address === t.token?.address} onPick={() => (t.token ? onSelect(t.token) : onView(t))} />
        </li>
      ))}
    </ul>
  )
}
