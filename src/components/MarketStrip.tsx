import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import type { TokenInfo } from '@/trading/networks'
import { fetchCandles, fetchStats, priceDecimals } from '@/trading/market'
import { fmtPct } from '@/trading/format'
import { TokenBase } from './TokenIcon'

/** A smooth line over the closing prices. Real candles from the same feed as the chart. */
function Spark({ points, up }: { points: number[]; up: boolean }) {
  const W = 220
  const H = 56
  if (points.length < 2) return <div className="h-14" aria-hidden="true" />
  const lo = Math.min(...points)
  const hi = Math.max(...points)
  const span = hi - lo || 1
  const xy = points.map((p, i) => [(i / (points.length - 1)) * W, 4 + (1 - (p - lo) / span) * (H - 8)] as const)
  // Catmull-Rom to a smooth cubic path.
  let d = `M${xy[0][0].toFixed(1)} ${xy[0][1].toFixed(1)}`
  for (let i = 0; i < xy.length - 1; i++) {
    const p0 = xy[i - 1] ?? xy[i], p1 = xy[i], p2 = xy[i + 1], p3 = xy[i + 2] ?? p2
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6]
    const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6]
    d += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
  }
  const last = xy[xy.length - 1]
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-14 w-full overflow-visible" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} fill="none" strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinecap="round" className={up ? 'stroke-[rgb(var(--candle-up))]' : 'stroke-[rgb(var(--candle-down))]'} />
      <circle cx={last[0]} cy={last[1]} r="3" className={clsx('fill-panel', up ? 'stroke-[rgb(var(--candle-up))]' : 'stroke-[rgb(var(--candle-down))]')} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

interface TileModel {
  symbol: string
  name: string
  product: string
  /** The token to select on click. Absent for markets that only have a reference price on this network. */
  token?: TokenInfo
}

function Tile({ m, active, onSelect }: { m: TileModel; active: boolean; onSelect: () => void }) {
  const stats = useQuery({ queryKey: ['strip-stats', m.product], queryFn: () => fetchStats(m.product), refetchInterval: 30_000, staleTime: 20_000, retry: 1 })
  const candles = useQuery({ queryKey: ['strip-candles', m.product], queryFn: () => fetchCandles(m.product, '1h', 1), refetchInterval: 120_000, staleTime: 60_000, retry: 1 })
  const points = useMemo(() => (candles.data ?? []).slice(-96).map((c) => c.close), [candles.data])
  const s = stats.data
  const up = (s?.changePct ?? 0) >= 0
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
          <TokenBase token={{ symbol: m.symbol }} />
          <span className="truncate">{m.symbol} / {m.product.split('-')[1] ?? 'USD'}</span>
        </span>
        {s && <span className={clsx('shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold', up ? 'bg-pill-up text-up' : 'bg-pill-down text-down')}>{fmtPct(s.changePct)}</span>}
      </div>
      <div className="num mt-3 text-[26px] font-medium leading-none tracking-tight">
        {s ? s.last.toLocaleString(undefined, { maximumFractionDigits: priceDecimals(s.last) }) : <span className="inline-block h-6 w-24 animate-pulse rounded-lg bg-raised align-middle" />}
      </div>
      <div className="mt-2">
        <Spark points={points} up={up} />
      </div>
    </>
  )
  const base = 'min-w-0 rounded-[22px] bg-panel p-4 text-left shadow-card'
  if (!m.token) {
    return (
      <div className={base} title={`${m.name}: reference price from Coinbase. It is not listed on this network.`}>
        {body}
      </div>
    )
  }
  return (
    <button type="button" onClick={onSelect} aria-pressed={active} className={clsx(base, 'press w-full hover:shadow-hard', active && 'ring-2 ring-ink')}>
      {body}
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

/** A row of the markets the app has a reference feed for. Choosing one switches the chart and the order form. */
export function MarketStrip({ bases, selected, onSelect }: { bases: TokenInfo[]; selected: TokenInfo | undefined; onSelect: (t: TokenInfo) => void }) {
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
    <ul className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Markets">
      {tiles.map((t) => (
        <li key={t.product + t.symbol} className="min-w-0">
          <Tile m={t} active={Boolean(t.token) && selected?.address === t.token?.address} onSelect={() => t.token && onSelect(t.token)} />
        </li>
      ))}
    </ul>
  )
}
