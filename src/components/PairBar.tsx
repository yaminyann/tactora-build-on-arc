import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Search, Star } from 'lucide-react'
import { clsx } from 'clsx'
import { TokenBase } from './TokenIcon'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import type { MarketState, TokenView } from '@/trading/market'
import { changeText, marketKey, priceText, useFavorites, useMarketRows, withMarket } from '@/trading/markets'
import type { OracleState } from '@/trading/hooks'
import { formatPrice18 } from '@/trading/math'
import { compactUsd, fmtPct, priceFmt, shortAddr } from '@/trading/format'
import { Skeleton } from './ui'

/** Whether a token can be used for orders and DCA: the order contract needs a price feed for it. */
export type FeedMap = Record<string, OracleState | undefined>

/** `title` is the market header's name; `pill` is the small token button inside the order form's amount boxes. */
export function TokenSelector({ network, bases, value, onChange, feeds, variant = 'title' }: { network: NetworkConfig; bases: TokenInfo[]; value: TokenInfo | undefined; onChange: (t: TokenInfo) => void; feeds?: FeedMap; variant?: 'title' | 'pill' }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  // Prices and the order of the list are the same as in the market column.
  const { board, rows } = useMarketRows(network, bases)
  // Tokens with a market, busiest first. One with no market is offered only when its full address is typed.
  const listed = withMarket(bases, board.data, new Set([needle]))
  const searchable = listed.length > 8 || bases.length > 8
  const ordered = [...listed].sort((a, b) => (rows.get(b.address.toLowerCase())?.volume24hUsd ?? -1) - (rows.get(a.address.toLowerCase())?.volume24hUsd ?? -1))
  const shown = needle ? ordered.filter((t) => t.symbol.toLowerCase().includes(needle) || t.name.toLowerCase().includes(needle) || t.address.toLowerCase() === needle) : ordered
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])
  const disabled = bases.length <= 1
  const supportsOrders = (t: TokenInfo) => feeds?.[t.address.toLowerCase()]?.status === 'ok'
  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => !disabled && setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={value ? `Change token, now ${value.symbol}` : 'Choose a token'}
        disabled={disabled}
        className={clsx(
          'press flex items-center text-left disabled:cursor-default',
          variant === 'pill' ? 'min-h-[36px] gap-1.5 rounded-full bg-raised py-1 pl-1.5 pr-2.5 enabled:hover:bg-raised/70' : '-ml-1 min-h-[44px] gap-2.5 rounded-full px-1 py-1 enabled:hover:bg-white/50 dark:enabled:hover:bg-white/10',
        )}
      >
        {!value ? (
          <span className="text-sm text-mute">No tokens configured</span>
        ) : variant === 'pill' ? (
          <>
            <TokenBase token={value} size={20} />
            <span className="text-sm font-semibold">{value.symbol}</span>
          </>
        ) : (
          <>
            <TokenBase token={value} size={34} />
            <span className="min-w-0">
              <span className="flex items-center gap-1.5">
                <span className="whitespace-nowrap text-lg font-semibold leading-tight">{value.symbol}</span>
                <span className="whitespace-nowrap text-lg leading-tight text-mute">/ {network.quote.symbol}</span>
              </span>
              <span className="block max-w-[11rem] truncate text-[11px] leading-4 text-mute" title={value.address}>
                {/* The name only when it says more than the symbol; the address always, to tell look-alikes apart. */}
                {value.name.toLowerCase() !== value.symbol.toLowerCase() && <>{value.name} · </>}
                <span className="num">{shortAddr(value.address)}</span>
              </span>
            </span>
          </>
        )}
        {!disabled && <ChevronDown className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />}
      </button>
      {open && (
        <div className={clsx('absolute top-full z-30 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-[22px] bg-panel p-2 shadow-hard-lg', variant === 'pill' ? 'right-0' : 'left-0')}>
          {searchable && (
            <label className="mb-1 flex items-center gap-2 rounded-full bg-raised px-3.5">
              <Search className="h-3.5 w-3.5 text-mute" aria-hidden="true" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${listed.length} tokens or paste an address`}
                aria-label="Search tokens"
                className="min-h-[42px] w-full bg-transparent text-sm outline-none placeholder:text-mute/60"
              />
            </label>
          )}
          <ul role="listbox" className="thin-scroll max-h-80 overflow-y-auto">
            {shown.length === 0 && <li className="px-3 py-4 text-center text-xs text-mute">No token matches "{query}".</li>}
            {shown.map((t) => {
              const q = rows.get(t.address.toLowerCase())
              const pct = q?.change24hPct ?? null
              return (
                <li key={t.address}>
                  <button
                    role="option"
                    aria-selected={value?.address === t.address}
                    onClick={() => {
                      onChange(t)
                      setOpen(false)
                      setQuery('')
                    }}
                    className={clsx('flex min-h-[50px] w-full items-center gap-2.5 rounded-2xl px-2.5 text-left text-sm hover:bg-raised', value?.address === t.address && 'bg-raised')}
                  >
                    <TokenBase token={t} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate font-semibold">{t.symbol}</span>
                        {supportsOrders(t) && <span className="rounded-full bg-accent px-2 py-0.5 text-[10px] font-semibold text-accent-ink">Orders</span>}
                      </span>
                      <span className="flex gap-1.5 text-xs text-mute">
                        <span className="min-w-0 truncate">{t.name}</span>
                        <span className="num shrink-0 text-[10px] leading-4" title={t.address}>
                          {t.address.slice(0, 6)}…{t.address.slice(-4)}
                        </span>
                      </span>
                    </span>
                    {q && (
                      <span className="shrink-0 text-right">
                        <span className="num block text-[13px] font-medium">${priceText(q.price)}</span>
                        <span className={clsx('num block text-[11px]', pct === null ? 'text-mute' : pct >= 0 ? 'text-up' : 'text-down')}>{changeText(pct)}</span>
                      </span>
                    )}
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

/** A figure: label and value side by side on a narrow card, stacked beside the price on a wide one. */
function Stat({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="flex items-baseline gap-1 whitespace-nowrap 2xl:block" title={title}>
      <dt className="text-[11px] leading-4 text-mute">{label}</dt>
      <dd className="num text-xs font-semibold 2xl:text-[13px] 2xl:leading-5">{children}</dd>
    </div>
  )
}

function WatchButton({ token }: { token: TokenInfo }) {
  const { favorites, toggle } = useFavorites()
  const key = marketKey(token.address)
  const starred = favorites.has(key)
  const label = starred ? 'Remove from watchlist' : 'Add to watchlist'
  return (
    <button type="button" onClick={() => toggle(key)} aria-label={label} title={label} aria-pressed={starred} className={clsx('press grid h-8 w-8 place-items-center rounded-full bg-panel/70 text-mute shadow-hard-sm hover:bg-panel hover:text-ink', starred && 'text-warn')}>
      <Star className={clsx('h-3.5 w-3.5', starred && 'fill-current')} aria-hidden="true" />
    </button>
  )
}

/**
 * The top of the chart card: token, price with its 24h move, three figures and the watchlist star (one row on wide screens).
 * The source of the price is named once, under the chart; the address, pool and explorer links are in the Info tab.
 */
export function MarketHeader({
  token,
  selector,
  market,
  view,
  indicative,
}: {
  token: TokenInfo
  selector: ReactNode
  market: MarketState
  /** The token's Arc pool as the server reads it: for a reference-priced coin, its volume and liquidity come from here. */
  view?: TokenView
  indicative?: { price18: bigint | null; loading: boolean }
}) {
  const s = market.stats
  const up = (s?.changePct ?? 0) >= 0
  const moved = s ? s.last - s.open : 0
  const hasMarket = market.kind !== null && !market.noPool && !market.error
  const last = hasMarket ? market.last : null
  const priceLoading = last === null && (market.loading || Boolean(indicative?.loading))
  const price = last !== null ? `$${priceFmt(last)}` : indicative?.price18 ? `$${formatPrice18(indicative.price18, 6)}` : '-'
  const arcMarket = market.kind === 'dex' ? market.pool : view?.market

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      <div className="order-1 min-w-0">{selector}</div>

      {/* On a phone the price has a line of its own, under the token and the star. */}
      <div className="order-3 w-full min-w-0 sm:order-2 sm:w-auto sm:border-l sm:border-line/70 sm:pl-4">
        <div className="flex items-baseline gap-2">
          {priceLoading ? <Skeleton className="h-6 w-28" /> : <span className="num text-[22px] font-semibold leading-7 tracking-tight">{price}</span>}
          {hasMarket && s && (
            <span className={clsx('num whitespace-nowrap text-xs font-semibold', up ? 'text-up' : 'text-down')} title={`${moved >= 0 ? '+' : '-'}$${priceFmt(Math.abs(moved))} in 24 hours`}>
              {fmtPct(s.changePct)} <span className="font-medium text-mute">24h</span>
            </span>
          )}
        </div>
        {/* Without a market of its own the figure is the aggregator's quote, and says so. */}
        {!hasMarket && !priceLoading && <div className="text-[11px] leading-4 text-mute">Swap quote for 10 USDC</div>}
      </div>

      <div className="order-2 ml-auto sm:order-3 2xl:order-4">
        <WatchButton token={token} />
      </div>

      {hasMarket && s && (
        <dl className="order-4 flex w-full flex-wrap gap-x-5 gap-y-0.5 2xl:order-3 2xl:w-auto">
          <Stat label="24h volume" title={market.kind === 'cex' ? "Of the token's pool on Arc" : undefined}>
            {compactUsd(market.kind === 'dex' ? s.volume : view?.market?.volume24hUsd)}
          </Stat>
          <Stat label="Liquidity">{compactUsd(arcMarket?.liquidityUsd)}</Stat>
          <Stat label="FDV" title="Fully diluted value: price times total supply">
            {compactUsd(view?.stats?.fdvUsd)}
          </Stat>
        </dl>
      )}
    </div>
  )
}
