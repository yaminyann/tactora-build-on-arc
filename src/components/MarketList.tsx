/**
 * The Trade page's market column (wide screens): every listed token with its Arc price, 24h change, FDV and volume.
 * Tabs for all tokens, the ones in the wallet and the watchlist (the same favourites as the Markets page).
 */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Search, Star } from 'lucide-react'
import { clsx } from 'clsx'
import { useQueries } from '@tanstack/react-query'
import { useAccount } from 'wagmi'
import { formatUnits } from 'viem'
import { useBalances } from '@/trading/hooks'
import { tokenViewQuery, type TokenView } from '@/trading/market'
import { changeText, marketKey, priceText, rowsFromBoard, sortRows, useFavorites, useMainnetBoard, useSlashFocus, type MarketRow } from '@/trading/markets'
import { compactAmount, compactUsd } from '@/trading/format'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { Panel, Skeleton } from './ui'
import { TokenBase } from './TokenIcon'

type Tab = 'all' | 'held' | 'watch'
type Sort = 'top' | 'trending' | 'gainers' | 'losers'

const TABS: { id: Tab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'held', label: 'Your tokens' },
  { id: 'watch', label: 'Watchlist' },
]

const SORTS: { id: Sort; label: string }[] = [
  { id: 'top', label: 'Top' },
  { id: 'trending', label: 'Trending' },
  { id: 'gainers', label: 'Gainers' },
  { id: 'losers', label: 'Losers' },
]

interface Item {
  token: TokenInfo
  market: MarketRow | null
  /** Whole tokens in the wallet, 0 when none or not connected. */
  held: number
}

/** "$177M", "$2.7M", "$811K": the column is narrow, so one decimal at most. */
function brief(n: number | null | undefined): string {
  if (!n || !(n > 0)) return '-'
  return n < 1 ? '<$1' : '$' + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n)
}

/** A list row for a token the board leaves out, from its own pool reading. */
function rowFromView(token: TokenInfo, view: TokenView | undefined): MarketRow | null {
  const m = view?.market
  if (!m) return null
  return {
    key: marketKey(token.address),
    symbol: token.symbol,
    name: token.name,
    logoURI: token.logoURI ?? null,
    address: token.address,
    price: m.priceUsd,
    change24hPct: m.change24hPct,
    volume24hUsd: m.volume24hUsd,
    liquidityUsd: m.liquidityUsd,
    high24h: view?.stats?.high ?? null,
    low24h: view?.stats?.low ?? null,
    fdvUsd: view?.stats?.fdvUsd ?? null,
  }
}

/** Order of the "All" tab. Tokens with no market keep the registry's order after the rest, and only under "Top". */
function arrange(items: Item[], sort: Sort): Item[] {
  const priced = items.filter((i) => i.market)
  const byRow = new Map(priced.map((i) => [i.market!.key, i]))
  const rows = priced.map((i) => i.market!)
  const change = (r: MarketRow) => r.change24hPct ?? 0
  const pick = (chosen: MarketRow[]) => chosen.map((r) => byRow.get(r.key)!)
  switch (sort) {
    case 'trending':
      return pick(sortRows(rows.filter((r) => Math.abs(change(r)) >= 1), { key: 'volume', dir: 'desc' }))
    case 'gainers':
      return pick(sortRows(rows.filter((r) => change(r) > 0), { key: 'change', dir: 'desc' }))
    case 'losers':
      return pick(sortRows(rows.filter((r) => change(r) < 0), { key: 'change', dir: 'asc' }))
    default:
      return [...pick(sortRows(rows, { key: 'volume', dir: 'desc' })), ...items.filter((i) => !i.market)]
  }
}

export function MarketList({ network, tokens, selected, onSelect }: { network: NetworkConfig; tokens: TokenInfo[]; selected: string; onSelect: (token: TokenInfo) => void }) {
  const board = useMainnetBoard()
  const { address } = useAccount()
  const balances = useBalances(network, address)
  const { favorites } = useFavorites()
  const [tab, setTab] = useState<Tab>('all')
  const [sort, setSort] = useState<Sort>('top')
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  useSlashFocus(() => search.current?.focus())

  // The market board leaves stablecoins out, EURC among them: the few with a reference price are read one by one.
  const onBoard = new Set((board.data?.markets ?? []).map((m) => m.token.toLowerCase()))
  const extra = board.data ? tokens.filter((t) => t.referenceProduct && t.address.toLowerCase() !== network.quote.address.toLowerCase() && !onBoard.has(t.address.toLowerCase())) : []
  const views = useQueries({ queries: extra.map((t) => tokenViewQuery(network.chainId, t.address)) })
  const extraRows = extra.flatMap((t, i) => {
    const row = rowFromView(t, views[i]?.data)
    return row ? [row] : []
  })
  const extraKey = extraRows.map((r) => `${r.address}:${r.price}:${r.volume24hUsd}`).join('|')

  const items = useMemo<Item[]>(() => {
    const byAddress = new Map([...rowsFromBoard(board.data), ...extraRows].map((r) => [r.address.toLowerCase(), r]))
    return tokens
      .filter((t) => t.address.toLowerCase() !== network.quote.address.toLowerCase())
      .map((token) => {
        const raw = balances.data?.[token.address.toLowerCase()] ?? 0n
        return { token, market: byAddress.get(token.address.toLowerCase()) ?? null, held: raw > 0n ? Number(formatUnits(raw, token.decimals)) : 0 }
      })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- extraKey stands for extraRows
  }, [board.data, extraKey, tokens, balances.data, network.quote.address])

  const needle = query.trim().toLowerCase()
  const matches = (i: Item) => !needle || i.token.symbol.toLowerCase().includes(needle) || i.token.name.toLowerCase().includes(needle) || i.token.address.toLowerCase() === needle
  const value = (i: Item) => i.held * (i.market?.price ?? 0)
  const shown = (
    tab === 'held'
      ? items.filter((i) => i.held > 0).sort((a, b) => value(b) - value(a))
      : tab === 'watch'
        ? arrange(items.filter((i) => favorites.has(marketKey(i.token.address))), 'top')
        : arrange(items, sort)
  ).filter(matches)

  let empty: ReactNode = null
  if (shown.length === 0) {
    if (needle) empty = `No token matches "${query.trim()}".`
    else if (tab === 'held') empty = address ? 'No listed token in this wallet yet.' : 'Connect a wallet to see your tokens.'
    else if (tab === 'watch') empty = "Press the star beside a coin's name to keep it here."
    else empty = board.isError ? 'Market data is unavailable right now.' : 'No market moved that way in the last 24 hours.'
  }

  return (
    <Panel glass className="flex h-full min-h-0 flex-col rounded-[22px] p-2">
      <div className="flex gap-1" role="tablist" aria-label="Token list">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={clsx('min-h-[30px] flex-1 whitespace-nowrap rounded-full px-2 text-xs font-semibold', tab === t.id ? 'bg-accent text-accent-ink' : 'text-mute hover:text-ink')}
          >
            {t.label}
          </button>
        ))}
      </div>

      <label className="mt-2 flex items-center gap-2 rounded-full bg-panel px-3 shadow-card focus-within:outline focus-within:outline-2 focus-within:outline-[rgb(var(--ring))]">
        <Search className="h-3.5 w-3.5 shrink-0 text-mute" aria-hidden="true" />
        <input
          ref={search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search token or address"
          aria-label="Search tokens"
          className="min-h-[36px] w-full min-w-0 bg-transparent text-[13px] outline-none placeholder:text-mute/70"
        />
        <kbd className="rounded-md bg-raised px-1.5 text-[10px] text-mute">/</kbd>
      </label>

      {tab === 'all' && (
        <div className="mt-2 flex gap-1" role="group" aria-label="Sort">
          {SORTS.map((s) => (
            <button
              key={s.id}
              onClick={() => setSort(s.id)}
              aria-pressed={sort === s.id}
              className={clsx('min-h-[26px] rounded-full px-2.5 text-[11px] font-semibold', sort === s.id ? 'bg-panel text-ink shadow-card' : 'text-mute hover:text-ink')}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}

      <ul className="thin-scroll -mr-1 mt-1.5 min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        {board.isLoading
          ? [0, 1, 2, 3, 4, 5].map((i) => (
              <li key={i}>
                <Skeleton className="h-11" />
              </li>
            ))
          : shown.map(({ token, market, held }) => {
              const active = token.address.toLowerCase() === selected.toLowerCase()
              const pct = market?.change24hPct ?? null
              return (
                <li key={token.address}>
                  <button
                    onClick={() => onSelect(token)}
                    aria-current={active || undefined}
                    className={clsx('flex min-h-[46px] w-full items-center gap-2 rounded-2xl px-2 text-left', active ? 'bg-panel shadow-card' : 'hover:bg-panel/60')}
                  >
                    <TokenBase token={token} size={26} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1">
                        <span className="truncate text-[13px] font-semibold">{token.symbol}</span>
                        {favorites.has(marketKey(token.address)) && <Star className="h-3 w-3 shrink-0 fill-current text-warn" aria-label="On your watchlist" />}
                      </span>
                      <span className="num block truncate text-[11px] text-mute">
                        {tab === 'held' ? (
                          `${compactAmount(held)} held${market ? `, ${compactUsd(held * market.price)}` : ''}`
                        ) : market ? (
                          <>
                            <span className="hidden 2xl:inline">FDV {brief(market.fdvUsd)} · </span>
                            Vol {brief(market.volume24hUsd)}
                          </>
                        ) : (
                          'No market'
                        )}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="num block text-[13px] font-medium">{market ? `$${priceText(market.price)}` : '-'}</span>
                      <span className={clsx('num block text-[11px]', pct === null ? 'text-mute' : pct >= 0 ? 'text-up' : 'text-down')}>{changeText(pct)}</span>
                    </span>
                  </button>
                </li>
              )
            })}
        {empty && !board.isLoading && <li className="px-3 py-6 text-center text-xs text-mute">{empty}</li>}
      </ul>
    </Panel>
  )
}
