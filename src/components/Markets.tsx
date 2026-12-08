import { useMemo, useRef, useState } from 'react'
import { useAccount, useSwitchChain } from 'wagmi'
import { clsx } from 'clsx'
import { ArrowDown, ArrowUp, ArrowUpRight, ChevronsUpDown, Search, Star, TriangleAlert } from 'lucide-react'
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
  type MarketRow,
  type MarketTab,
  type SortKey,
  type SortState,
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

function MiniList({ rows, onPick, network, empty, metric }: { rows: MarketRow[]; onPick: (r: MarketRow) => void; network: NetworkConfig; empty: string; metric?: 'liquidity' }) {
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
            {metric === 'liquidity' ? (
              <span className="flex flex-col items-end leading-tight">
                <span className="num text-sm font-semibold">{compactUsd(r.liquidityUsd ?? 0)}</span>
                <span className="text-[11px] text-mute">liquidity</span>
              </span>
            ) : (
              <>
                <span className="num text-sm font-medium">${priceText(r.price)}</span>
                <span className={clsx('num w-[64px] text-right text-sm font-semibold', tone(r.change24hPct))}>{changeText(r.change24hPct)}</span>
              </>
            )}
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

  const volumeRows = trending(rows, leaders === 'volume' ? 'volume' : 'new', 5, nativeSource(network))
  const moversRows = movers(rows, side)
  const liquidRows = sortRows(rows.filter((r) => r.liquidityUsd !== null), { key: 'liquidity', dir: 'desc' }).slice(0, 5)
  const onMainnet = !network.isTestnet

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-4 pb-14">
      <section className="relative isolate overflow-hidden rounded-[28px] bg-[#6f6f6f] shadow-card" aria-labelledby="markets-title">
        <img
          src="/markets-hero.webp"
          srcSet="/markets-hero-sm.webp 800w, /markets-hero.webp 1600w"
          sizes="(min-width: 1024px) 1500px, 100vw"
          alt=""
          aria-hidden="true"
          width={1600}
          height={531}
          fetchPriority="high"
          className="absolute inset-0 -z-20 h-full w-full select-none object-cover object-[78%_center]"
          draggable={false}
        />
        <div className="absolute inset-0 -z-10 bg-gradient-to-r from-black/80 via-black/50 to-transparent sm:via-black/35" aria-hidden="true" />
        <div className="flex min-h-[220px] flex-col justify-between gap-6 p-5 text-white sm:min-h-[260px] sm:p-8">
          <div className="max-w-lg">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 text-xs font-medium backdrop-blur-md">
              <span className="h-1.5 w-1.5 rounded-full bg-[rgb(var(--candle-up))] motion-safe:animate-pulse" aria-hidden="true" />
              Live on Arc
              <span className="font-normal text-white/70">{activity.data ? `${SOURCE_NAMES[activity.data.source]} · ${new Date(activity.data.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : 'pool data'}</span>
            </span>
            <h1 id="markets-title" className="mt-3 text-4xl text-white sm:text-5xl">Markets</h1>
            <p className="mt-2 text-sm leading-relaxed text-white/80 sm:text-base">
              Every token with a real pool on Arc, in one place. Compare, pick a coin and trade it from your own wallet. Press <kbd className="rounded-md bg-white/20 px-1.5 py-0.5 text-xs">/</kbd> to search.
            </p>
            <p className="mt-3 text-xs text-white/75">
              Non-custodial · Real pool data only · <span className="num">{rows.length || (loading ? '...' : 0)}</span> markets
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button type="button" onClick={() => s.setPage('trade')} className="press inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-black shadow-card hover:bg-white/90">
              Open Trade <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <button type="button" onClick={() => s.setPage('agent')} className="press inline-flex min-h-[44px] items-center gap-2 rounded-full bg-white/15 px-5 text-sm font-semibold text-white backdrop-blur-md hover:bg-white/25">
              Ask the Agent
            </button>
          </div>
        </div>
      </section>

      {(network.isTestnet || board.isError) && (
      <Panel glass className="space-y-3 p-4 sm:p-5">
        {network.isTestnet && (
          <div>
            <Notice tone="info" title="Arc Testnet">
              Test tokens follow a live Coinbase reference price. Testnet has no pools of its own, so markets that exist only on Arc Mainnet are listed with their real Mainnet numbers and a Mainnet data mark. They cannot be traded here: choosing one asks you to switch networks first.
            </Notice>
          </div>
        )}
        {board.isError && (
          <div>
            <Notice tone="warn" title="Mainnet market data is unavailable">
              {onMainnet ? 'No prices can be shown right now.' : 'Testnet prices still show; Mainnet-only markets are missing.'}{' '}
              <button className="font-semibold underline" onClick={() => void board.refetch()}>
                Try again
              </button>
            </Notice>
          </div>
        )}
      </Panel>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Panel glass className="min-w-0 p-2">
          <div className="h-full rounded-[20px] bg-panel pb-2 shadow-card">
            <CardHead title="Trending pairs">
              <Segmented value={leaders} onChange={setLeaders} options={[{ id: 'volume', label: 'Volume' }, { id: 'new', label: 'New' }]} className="[&_button]:min-h-[32px] [&_button]:px-3 [&_button]:text-xs" />
            </CardHead>
            {loading ? <Skeleton className="m-3 h-48" /> : <MiniList rows={volumeRows} onPick={onTrade} network={network} empty="No markets yet." />}
          </div>
        </Panel>
        <Panel glass className="min-w-0 p-2">
          <div className="h-full rounded-[20px] bg-panel pb-2 shadow-card">
            <CardHead title="Top movers">
              <Segmented value={side} onChange={setSide} options={[{ id: 'gainers', label: 'Gainers' }, { id: 'losers', label: 'Losers' }]} className="[&_button]:min-h-[32px] [&_button]:px-3 [&_button]:text-xs" />
            </CardHead>
            {loading ? <Skeleton className="m-3 h-48" /> : <MiniList rows={moversRows} onPick={onTrade} network={network} empty={side === 'gainers' ? 'No market is up today.' : 'No market is down today.'} />}
          </div>
        </Panel>
        <Panel glass className="min-w-0 p-2">
          <div className="h-full rounded-[20px] bg-panel pb-2 shadow-card">
            <CardHead title="Deepest liquidity">
              <Badge tone="mute">Pool size</Badge>
            </CardHead>
            {loading ? <Skeleton className="m-3 h-48" /> : <MiniList rows={liquidRows} onPick={onTrade} network={network} metric="liquidity" empty="No pool liquidity is known yet." />}
          </div>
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
