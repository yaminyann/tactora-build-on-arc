import { useMemo, useRef, useState } from 'react'
import { useAccount, useSwitchChain } from 'wagmi'
import { clsx } from 'clsx'
import { ArrowDown, ArrowUp, ArrowUpRight, CandlestickChart, ChevronsUpDown, Search, Star, TriangleAlert } from 'lucide-react'
import { arc } from 'viem/chains'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import {
  buildRows,
  changeText,
  compactUsd,
  filterRows,
  movers,
  nativeSource,
  pickMarketForTrade,
  priceText,
  rowsFromBoard,
  rowsFromTestnet,
  coverageText,
  SOURCE_NAMES,
  sortRows,
  tabRows,
  tradeRoute,
  trending,
  useFavorites,
  useChainActivity,
  useMainnetBoard,
  useRowSpark,
  useSlashFocus,
  useTestnetStats,
  useVolumeTrend,
  type ActivityResponse,
  type BoardResponse,
  type MarketRow,
  type MarketTab,
  type SortKey,
  type SortState,
  type TrendResponse,
} from '@/trading/markets'
import { Badge, Button, Empty, Modal, Notice, Panel, Segmented, Skeleton } from './ui'
import { Pager } from './Pager'
import { TokenBase } from './TokenIcon'
import { MarketTicker } from './MarketTicker'
import { MainnetPrompt } from './MainnetPrompt'

const PAGE_SIZE = 15

/** A smooth line over a row's hourly closes. Real pool candles; nothing is drawn until they arrive. */
function Spark({ points, up, loading }: { points: number[]; up: boolean; loading?: boolean }) {
  const W = 84
  const H = 28
  if (points.length < 2) return <span className="inline-flex h-[28px] w-[84px] items-center justify-end text-xs text-mute" aria-hidden="true">{loading ? <span className="h-1 w-full animate-pulse rounded-full bg-raised" /> : '-'}</span>
  const lo = Math.min(...points)
  const hi = Math.max(...points)
  const span = hi - lo || 1
  const xy = points.map((p, i) => [(i / (points.length - 1)) * W, 3 + (1 - (p - lo) / span) * (H - 6)] as const)
  let d = `M${xy[0][0].toFixed(1)} ${xy[0][1].toFixed(1)}`
  for (let i = 0; i < xy.length - 1; i++) {
    const p0 = xy[i - 1] ?? xy[i], p1 = xy[i], p2 = xy[i + 1], p3 = xy[i + 2] ?? p2
    d += ` C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)} ${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(1)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)} ${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="overflow-visible" aria-hidden="true">
      <path d={d} fill="none" strokeWidth="1.6" strokeLinecap="round" className={up ? 'stroke-[rgb(var(--candle-up))]' : 'stroke-[rgb(var(--candle-down))]'} />
    </svg>
  )
}

const tone = (pct: number | null) => (pct === null ? 'text-mute' : pct >= 0 ? 'text-up' : 'text-down')

function Star_({ on, onClick, symbol }: { on: boolean; onClick: () => void; symbol: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={`${on ? 'Remove' : 'Add'} ${symbol} ${on ? 'from' : 'to'} favorites`} className="press grid h-8 w-8 place-items-center rounded-full text-mute hover:text-ink sm:h-9 sm:w-9">
      <Star className={clsx('h-4 w-4', on && 'fill-[rgb(var(--warn))] stroke-[rgb(var(--warn))]')} />
    </button>
  )
}

function Pair({ row, network, size = 30, short }: { row: MarketRow; network: NetworkConfig; size?: number; short?: boolean }) {
  const fromMainnet = network.isTestnet && row.source === 'arc-mainnet'
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <TokenBase token={{ symbol: row.symbol, logoURI: row.logoURI ?? undefined }} size={size} />
      <span className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-semibold">{row.symbol}</span>
          {fromMainnet && (
            <span title="Real Arc Mainnet data. This token cannot be traded on Testnet.">
              <Badge tone="warn">{short ? 'Mainnet' : 'Mainnet data'}</Badge>
            </span>
          )}
        </span>
        <span className="block truncate text-xs text-mute">{row.name}</span>
      </span>
    </span>
  )
}

// ------------------------------------------------------------------------------------------ the three summary cards

function MiniList({ rows, onPick, network, empty }: { rows: MarketRow[]; onPick: (r: MarketRow) => void; network: NetworkConfig; empty: string }) {
  if (rows.length === 0) return <p className="px-2 py-8 text-center text-sm text-mute">{empty}</p>
  return (
    <ol className="divide-y divide-line">
      {rows.map((r, i) => (
        <li key={r.key}>
          <button type="button" onClick={() => onPick(r)} className="press flex min-h-[52px] w-full items-center gap-3 px-2 py-2 text-left hover:bg-raised/60">
            <span className="num w-4 text-xs text-mute">{i + 1}</span>
            <span className="min-w-0 flex-1">
              <Pair row={r} network={network} size={26} short />
            </span>
            <span className="num text-sm font-medium">${priceText(r.price)}</span>
            <span className={clsx('num w-[64px] text-right text-sm font-semibold', tone(r.change24hPct))}>{changeText(r.change24hPct)}</span>
          </button>
        </li>
      ))}
    </ol>
  )
}

function CardHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </div>
  )
}

/** Hourly volume of the busiest pools as a filled line. Move over it (or focus it and use the arrow keys) for the exact figure. */
function TrendChart({ trend }: { trend: TrendResponse }) {
  const W = 400
  const H = 110
  const [hover, setHover] = useState<number | null>(null)
  const v = trend.volumeUsd
  if (v.length < 2) return <p className="px-4 py-10 text-center text-sm text-mute">No hourly volume is available yet.</p>
  const hi = Math.max(...v) || 1
  const x = (i: number) => (i / (v.length - 1)) * W
  const y = (n: number) => 6 + (1 - n / hi) * (H - 14)
  const line = v.map((n, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(n).toFixed(1)}`).join(' ')
  const area = `${line} L${W} ${H} L0 ${H} Z`
  const move = (clientX: number, rect: DOMRect) => setHover(Math.max(0, Math.min(v.length - 1, Math.round(((clientX - rect.left) / rect.width) * (v.length - 1)))))
  const at = hover !== null ? hover : null
  return (
    <div className="relative px-1">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-[120px] w-full touch-none"
        preserveAspectRatio="none"
        role="img"
        tabIndex={0}
        aria-label={`Hourly volume over the last ${v.length} hours`}
        onPointerMove={(e) => move(e.clientX, e.currentTarget.getBoundingClientRect())}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? v.length) - 1))
          if (e.key === 'ArrowRight') setHover((h) => Math.min(v.length - 1, (h ?? -1) + 1))
        }}
        onBlur={() => setHover(null)}
      >
        <defs>
          <linearGradient id="vol-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="rgb(var(--candle-up))" stopOpacity="0.35" />
            <stop offset="100%" stopColor="rgb(var(--candle-up))" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={area} fill="url(#vol-fill)" />
        <path d={line} fill="none" stroke="rgb(var(--candle-up))" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        {at !== null && <line x1={x(at)} x2={x(at)} y1="0" y2={H} stroke="rgb(var(--muted))" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
      </svg>
      {at !== null && (
        <div className="pointer-events-none absolute top-0 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs shadow-card" style={{ left: `${(at / (v.length - 1)) * 100}%`, transform: at > v.length * 0.6 ? 'translateX(-105%)' : 'translateX(6%)' }} role="status">
          <div className="text-mute">{new Date(trend.times[at] * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</div>
          <div className="num font-semibold">{compactUsd(v[at])}</div>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------ the volume card

const SLICES = ['bg-ink', 'bg-ink/70', 'bg-ink/50', 'bg-ink/35', 'bg-ink/20', 'bg-line']

const pct1 = (f: number) => `${(f * 100).toFixed(f < 0.1 ? 1 : 0)}%`

/**
 * Trading on Arc in the last 24 hours, with what the figure is made of. The headline is the whole chain (every pool the network list
 * knows, so a pool of a token this page does not list still counts); when that source cannot answer, it falls back to the listed markets
 * only and says so. Under it: active pools, liquidity, how the busiest pools split the volume, and the hourly line of the top pools.
 */
function SpotVolumeCard({ activity, activityLoading, board, trend, trendLoading }: { activity: ActivityResponse | undefined; activityLoading: boolean; board: BoardResponse | undefined; trend: TrendResponse | undefined; trendLoading: boolean }) {
  const total = activity?.totalVolume24hUsd ?? board?.totalVolume24hUsd ?? null
  const source = activity ? SOURCE_NAMES[activity.source] : board ? SOURCE_NAMES[board.source ?? 'dexscreener'] : null
  const basis = activity ? coverageText(activity) : board ? `the deepest pool of each of ${board.markets.length} listed tokens` : null
  const slices = activity?.shares ?? []
  return (
    <div className="rounded-[20px] bg-panel pb-4 shadow-card">
      <CardHead title="Spot volume (24h)">
        <Badge tone="mute">Arc Mainnet</Badge>
      </CardHead>
      <div className="px-4">
        <div className="num text-3xl font-semibold leading-tight">{total === null ? (activityLoading ? <Skeleton className="h-8 w-28" /> : <span className="text-mute">-</span>) : compactUsd(total)}</div>
        {trend?.changePct != null && (
          <div className={clsx('num mt-0.5 text-xs font-semibold', tone(trend.changePct))}>
            {trend.changePct >= 0 ? '↗' : '↘'} {Math.abs(trend.changePct * 100).toFixed(1)}% <span className="font-normal text-mute">last 12h vs the 12h before</span>
          </div>
        )}
        {basis && source && (
          <p className="mt-1 text-xs leading-snug text-mute">
            {activity ? 'Counted over' : 'Listed markets only: counted over'} {basis}. Source: {source}.
          </p>
        )}
        {!activity && !activityLoading && board && (
          <p className="mt-1 text-xs leading-snug text-mute">The whole-chain figure is unavailable right now, so this is the listed markets only and may be lower than the true total.</p>
        )}
      </div>

      {activity && (
        <>
          <dl className="mt-3 grid grid-cols-3 gap-2 px-4 text-xs">
            <div className="min-w-0 rounded-xl bg-raised px-2.5 py-2">
              <dt className="truncate text-mute">Active pools</dt>
              <dd className="num mt-0.5 text-sm font-semibold">{activity.activePools}</dd>
            </div>
            <div className="min-w-0 rounded-xl bg-raised px-2.5 py-2">
              <dt className="truncate text-mute">Liquidity</dt>
              <dd className="num mt-0.5 text-sm font-semibold">{compactUsd(activity.totalLiquidityUsd)}</dd>
            </div>
            <div className="min-w-0 rounded-xl bg-raised px-2.5 py-2">
              <dt className="truncate text-mute">Listed markets</dt>
              <dd className="num mt-0.5 text-sm font-semibold">{compactUsd(activity.trackedVolume24hUsd)}</dd>
            </div>
          </dl>
          {slices.length > 0 && (
            <div className="mt-3 px-4">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-raised" role="img" aria-label={`Share of volume: ${slices.map((s) => `${s.label} ${pct1(s.share)}`).join(', ')}`}>
                {slices.map((s, i) => (
                  <span key={s.label} className={SLICES[Math.min(i, SLICES.length - 1)]} style={{ width: `${Math.max(0.5, s.share * 100)}%` }} />
                ))}
              </div>
              <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                {slices.map((s, i) => (
                  <li key={s.label} className="flex min-w-0 items-center gap-1.5">
                    <span className={clsx('h-2 w-2 shrink-0 rounded-full', SLICES[Math.min(i, SLICES.length - 1)])} aria-hidden="true" />
                    <span className="truncate text-mute">{s.label}</span>
                    <span className="num ml-auto font-medium">{pct1(s.share)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <div className="mt-3">
        {trendLoading ? <Skeleton className="mx-4 h-[96px]" /> : trend ? <TrendChart trend={trend} /> : <p className="px-4 py-6 text-center text-xs text-mute">The hourly chart is unavailable right now.</p>}
        {trend && trend.pools.length > 0 && (
          <p className="px-4 pt-1 text-[11px] leading-snug text-mute">
            Hourly volume of the {trend.pools.length} busiest listed pools{trend.sharePct !== null ? `, ${(trend.sharePct * 100).toFixed(0)}% of the listed markets` : ''}.
          </p>
        )}
      </div>
    </div>
  )
}

// ------------------------------------------------------------------------------------------ the table

const COLUMNS: { key: SortKey; label: string; cls: string; align: 'left' | 'right' }[] = [
  { key: 'price', label: 'Last price', cls: '', align: 'right' },
  { key: 'high', label: '24h high', cls: 'hidden xl:table-cell', align: 'right' },
  { key: 'low', label: '24h low', cls: 'hidden xl:table-cell', align: 'right' },
  { key: 'volume', label: '24h volume', cls: 'hidden md:table-cell', align: 'right' },
  { key: 'liquidity', label: 'Liquidity', cls: 'hidden lg:table-cell', align: 'right' },
  { key: 'change', label: '24h change', cls: '', align: 'right' },
]

/** A figure that is still on its way (a small pulse) or that no source could give (a dash). Never a made-up number. */
function Pending({ loading }: { loading: boolean }) {
  return loading ? <span className="inline-block h-3 w-12 animate-pulse rounded-full bg-raised align-middle" aria-label="Loading" /> : <span className="text-mute">-</span>
}

function MarketTr({ row, network, fav, onFav, onTrade }: { row: MarketRow; network: NetworkConfig; fav: boolean; onFav: () => void; onTrade: (r: MarketRow) => void }) {
  const spark = useRowSpark(row)
  const high = row.high24h ?? spark?.high ?? null
  const low = row.low24h ?? spark?.low ?? null
  const up = (row.change24hPct ?? 0) >= 0
  const cells: Record<SortKey, React.ReactNode> = {
    symbol: null,
    price: <span className="font-medium">${priceText(row.price)}</span>,
    high: high === null ? <Pending loading={spark === null} /> : `$${priceText(high)}`,
    low: low === null ? <Pending loading={spark === null} /> : `$${priceText(low)}`,
    volume: row.volume24hUsd === null ? <span className="text-mute">-</span> : compactUsd(row.volume24hUsd),
    liquidity: row.liquidityUsd === null ? <span className="text-mute">-</span> : compactUsd(row.liquidityUsd),
    change: <span className={clsx('font-semibold', tone(row.change24hPct))}>{changeText(row.change24hPct)}</span>,
  }
  return (
    <tr className="border-t border-line hover:bg-raised/50">
      <td className="w-8 py-1.5 pl-1 sm:w-10 sm:pl-2">
        <Star_ on={fav} onClick={onFav} symbol={row.symbol} />
      </td>
      <td className="max-w-[92px] py-2 pr-1 sm:max-w-[220px] sm:pr-3">
        <Pair row={row} network={network} />
      </td>
      {COLUMNS.map((c) => (
        <td key={c.key} className={clsx('num whitespace-nowrap px-1 py-2 text-[12px] sm:px-3 sm:text-sm', c.align === 'right' && 'text-right', c.cls)}>
          {cells[c.key]}
        </td>
      ))}
      <td className="hidden px-3 py-2 text-right md:table-cell">
        <Spark points={spark?.points ?? []} up={up} loading={spark === null} />
      </td>
      <td className="py-2 pl-1 pr-2 text-right sm:pl-2 sm:pr-3">
        <button type="button" onClick={() => onTrade(row)} className="press inline-flex min-h-[36px] items-center gap-1 rounded-full bg-accent px-2 text-xs sm:px-4 font-semibold text-accent-ink hover:opacity-90" aria-label={`Trade ${row.symbol}`}>
          <span className="hidden sm:inline">Trade</span> <ArrowUpRight className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
        </button>
      </td>
    </tr>
  )
}

function SortTh({ col, sort, onSort }: { col: (typeof COLUMNS)[number]; sort: SortState | null; onSort: (k: SortKey) => void }) {
  const on = sort?.key === col.key
  const Icon = !on ? ChevronsUpDown : sort.dir === 'asc' ? ArrowUp : ArrowDown
  return (
    <th scope="col" className={clsx('px-3 py-2.5 text-xs font-medium text-mute', col.align === 'right' && 'text-right', col.cls)} aria-sort={on ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort(col.key)} className={clsx('inline-flex items-center gap-1 rounded-md hover:text-ink', on && 'text-ink')}>
        {col.label}
        <Icon className="h-3 w-3" aria-hidden="true" />
      </button>
    </th>
  )
}

// ------------------------------------------------------------------------------------------ the page

const TABS: { id: MarketTab; label: string }[] = [
  { id: 'top', label: 'Top' },
  { id: 'favorites', label: 'Favorites' },
  { id: 'trending', label: 'Trending' },
  { id: 'new', label: 'New' },
  { id: 'gainers', label: 'Gainers' },
]

export function MarketsPage({ network }: { network: NetworkConfig }) {
  const s = useSettings()
  const { isConnected } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const board = useMainnetBoard()
  const test = useTestnetStats(network)
  const trend = useVolumeTrend(true)
  const activity = useChainActivity()
  const { favorites, toggle } = useFavorites()

  const mainnetRows = useMemo(() => rowsFromBoard(board.data), [board.data])
  const testnetRows = rowsFromTestnet(test.stats)
  const rows = buildRows(network, mainnetRows, testnetRows)

  const [tab, setTab] = useState<MarketTab>('top')
  const [sort, setSort] = useState<SortState | null>(null)
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [leaders, setLeaders] = useState<'volume' | 'new'>('volume')
  const [side, setSide] = useState<'gainers' | 'losers'>('gainers')
  const [prompt, setPrompt] = useState<{ row: MarketRow; twinSymbol: string | null; twinAddress: string | null } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  useSlashFocus(() => search.current?.focus())

  const loading = (board.isLoading && rows.length === 0) || (network.isTestnet && test.loading && rows.length === 0)
  const filtered = filterRows(tabRows(rows, tab, favorites, nativeSource(network)), query)
  const list = sort ? sortRows(filtered, sort) : filtered
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE))
  const shown = list.slice((Math.min(page, pages) - 1) * PAGE_SIZE, Math.min(page, pages) * PAGE_SIZE)

  const onSort = (key: SortKey) => {
    setPage(1)
    setSort((cur) => (cur?.key === key ? (cur.dir === 'desc' ? { key, dir: 'asc' } : null) : { key, dir: 'desc' }))
  }
  const goTrade = (address: string) => {
    pickMarketForTrade(address)
    s.setPage('trade')
  }
  const onTrade = (row: MarketRow) => {
    const route = tradeRoute(row, network)
    if (route.kind === 'trade') return goTrade(row.address)
    setPrompt({ row, twinSymbol: route.twin?.symbol ?? null, twinAddress: route.twin?.address ?? null })
  }
  const toMainnet = async () => {
    if (!prompt) return
    const row = prompt.row
    setPrompt(null)
    s.setNetworkKey('arc')
    goTrade(row.address)
    // A connected wallet is asked to follow; if it declines, the header still offers "Switch network".
    if (isConnected) await switchChainAsync({ chainId: arc.id }).catch(() => undefined)
  }

  const totalVolume = activity.data?.totalVolume24hUsd ?? board.data?.totalVolume24hUsd ?? null
  const volumeRows = trending(rows, leaders === 'volume' ? 'volume' : 'new', 5, nativeSource(network))
  const moversRows = movers(rows, side)
  const onMainnet = !network.isTestnet

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-4 pb-14">
      <Panel glass className="p-5 sm:p-7">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="flex min-w-0 items-start gap-4">
            <span className="relative hidden h-14 w-14 shrink-0 place-items-center rounded-2xl bg-accent text-accent-ink shadow-card sm:grid" aria-hidden="true">
              <CandlestickChart className="h-7 w-7" />
              <span className="absolute -right-1 -top-1 h-3.5 w-3.5 rounded-full border-2 border-panel bg-[rgb(var(--candle-up))] motion-safe:animate-pulse" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h1 className="text-3xl sm:text-4xl">Markets</h1>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-panel px-2.5 py-1 text-xs font-medium shadow-card">
                  <span className="h-1.5 w-1.5 rounded-full bg-[rgb(var(--candle-up))] motion-safe:animate-pulse" aria-hidden="true" />
                  Live
                  <span className="font-normal text-mute">{activity.data ? `${SOURCE_NAMES[activity.data.source]} · ${new Date(activity.data.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : 'Arc pools'}</span>
                </span>
              </div>
              <p className="mt-1.5 max-w-xl text-sm leading-relaxed text-mute">
                Tokens on Arc with a real market: price, volume and liquidity from their own pools. Press <kbd className="rounded-md bg-raised px-1.5 py-0.5 text-xs">/</kbd> to search.
              </p>
            </div>
          </div>
          <dl className="flex flex-wrap gap-2 text-sm">
            <div className="rounded-2xl bg-panel px-4 py-2.5 shadow-card">
              <dt className="text-xs text-mute">24h volume {network.isTestnet && '(Arc Mainnet)'}</dt>
              <dd className="num mt-0.5 text-lg font-semibold">{totalVolume === null ? <Skeleton className="h-5 w-20" /> : compactUsd(totalVolume)}</dd>
            </div>
            <div className="rounded-2xl bg-panel px-4 py-2.5 shadow-card">
              <dt className="text-xs text-mute">Active pools</dt>
              <dd className="num mt-0.5 text-lg font-semibold">{activity.data ? activity.data.activePools : <Skeleton className="h-5 w-10" />}</dd>
            </div>
            <div className="rounded-2xl bg-panel px-4 py-2.5 shadow-card">
              <dt className="text-xs text-mute">Markets</dt>
              <dd className="num mt-0.5 text-lg font-semibold">{rows.length || (loading ? '...' : 0)}</dd>
            </div>
          </dl>
        </div>
        {network.isTestnet && (
          <div className="mt-4">
            <Notice tone="info" title="Arc Testnet">
              Test tokens follow a live Coinbase reference price. Testnet has no pools of its own, so markets that exist only on Arc Mainnet are listed with their real Mainnet numbers and a Mainnet data mark. They cannot be traded here: choosing one asks you to switch networks first.
            </Notice>
          </div>
        )}
        {board.isError && (
          <div className="mt-4">
            <Notice tone="warn" title="Mainnet market data is unavailable">
              {onMainnet ? 'No prices can be shown right now.' : 'Testnet prices still show; Mainnet-only markets are missing.'}{' '}
              <button className="font-semibold underline" onClick={() => void board.refetch()}>
                Try again
              </button>
            </Notice>
          </div>
        )}
      </Panel>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel glass className="min-w-0 p-2">
          <div className="rounded-[20px] bg-panel pb-2 shadow-card">
            <CardHead title="Trending pairs">
              <Segmented value={leaders} onChange={setLeaders} options={[{ id: 'volume', label: 'Volume' }, { id: 'new', label: 'New' }]} className="[&_button]:min-h-[32px] [&_button]:px-3 [&_button]:text-xs" />
            </CardHead>
            {loading ? <Skeleton className="m-3 h-48" /> : <MiniList rows={volumeRows} onPick={onTrade} network={network} empty="No markets yet." />}
          </div>
        </Panel>
        <Panel glass className="min-w-0 p-2">
          <div className="rounded-[20px] bg-panel pb-2 shadow-card">
            <CardHead title="Top movers">
              <Segmented value={side} onChange={setSide} options={[{ id: 'gainers', label: 'Gainers' }, { id: 'losers', label: 'Losers' }]} className="[&_button]:min-h-[32px] [&_button]:px-3 [&_button]:text-xs" />
            </CardHead>
            {loading ? <Skeleton className="m-3 h-48" /> : <MiniList rows={moversRows} onPick={onTrade} network={network} empty={side === 'gainers' ? 'No market is up today.' : 'No market is down today.'} />}
          </div>
        </Panel>
        <Panel glass className="min-w-0 p-2">
          <SpotVolumeCard activity={activity.data} activityLoading={activity.isLoading} board={board.data} trend={trend.data} trendLoading={trend.isLoading} />
        </Panel>
      </div>

      <Panel glass className="p-1 sm:p-2">
        <div className="overflow-hidden rounded-[20px] bg-panel shadow-card">
          <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3">
            <div className="max-w-full overflow-x-auto">
              <Segmented
                value={tab}
                onChange={(t) => {
                  setTab(t)
                  setSort(null)
                  setPage(1)
                }}
                options={TABS.map((t) => ({ id: t.id, label: t.id === 'favorites' && favorites.size > 0 ? `Favorites (${[...favorites].filter((k) => rows.some((r) => r.key === k)).length})` : t.label }))}
                className="[&_button]:min-h-[34px] [&_button]:px-3.5 [&_button]:text-xs"
              />
            </div>
            <label className="relative block w-full sm:w-64">
              <span className="sr-only">Filter markets</span>
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-mute" aria-hidden="true" />
              <input
                ref={search}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  setPage(1)
                }}
                onKeyDown={(e) => e.key === 'Escape' && (e.currentTarget.blur(), setQuery(''))}
                placeholder="Filter..."
                className="h-10 w-full rounded-full bg-raised pl-10 pr-10 text-sm outline-none placeholder:text-mute focus-visible:ring-2 focus-visible:ring-ink"
              />
              <kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 rounded-md bg-panel px-1.5 py-0.5 text-[11px] text-mute shadow-card">/</kbd>
            </label>
          </div>
          {tab === 'new' && <p className="px-4 pb-2 text-xs text-mute">A token carries no listing date, so this tab shows the smallest pools first, the ones most likely to be new.</p>}

          {loading ? (
            <div className="space-y-2 p-3">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-12" />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <Empty title={tab === 'favorites' ? 'No favorites yet' : query ? 'No market matches' : 'No markets to show'}>
              {tab === 'favorites' ? 'Tap the star next to a market to keep it here.' : query ? 'Try another name or symbol.' : board.isError ? 'Market data could not be loaded.' : 'No token has a market with liquidity on Arc yet.'}
            </Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="w-8 sm:w-10" aria-label="Favorite" />
                    <th scope="col" className="py-2.5 pr-3 text-left text-xs font-medium text-mute">
                      Pair
                    </th>
                    {COLUMNS.map((c) => (
                      <SortTh key={c.key} col={c} sort={sort} onSort={onSort} />
                    ))}
                    <th className="hidden px-3 text-right text-xs font-medium text-mute md:table-cell">Last 24h</th>
                    <th className="w-10 sm:w-[96px]" aria-label="Trade" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <MarketTr key={r.key} row={r} network={network} fav={favorites.has(r.key)} onFav={() => toggle(r.key)} onTrade={onTrade} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager page={Math.min(page, pages)} pages={pages} total={list.length} onPage={setPage} />
        </div>
        <p className="flex items-start gap-2 px-4 pb-2 pt-3 text-xs text-mute">
          <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Prices come from each token's deepest pool on Arc, not from an exchange order book. Stablecoins are the quote side of every pool and are not listed. Not investment advice.
        </p>
      </Panel>

      <MarketTicker rows={tabRows(rows, 'top', favorites, nativeSource(network)).slice(0, 16)} network={network} onPick={onTrade} />

      {prompt && <MainnetPrompt row={prompt.row} twinSymbol={prompt.twinSymbol} onClose={() => setPrompt(null)} onSwitch={() => void toMainnet()} onTwin={() => (prompt.twinAddress ? (setPrompt(null), goTrade(prompt.twinAddress)) : undefined)} />}
    </div>
  )
}
