import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Copy, ExternalLink, Search, Star, Waves } from 'lucide-react'
import { clsx } from 'clsx'
import { TokenBase } from './TokenIcon'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import type { MarketState, TokenView } from '@/trading/market'
import { changeText, marketKey, priceText, useFavorites, useMainnetBoard } from '@/trading/markets'
import { useNowSeconds, type OracleState } from '@/trading/hooks'
import { formatPrice18 } from '@/trading/math'
import { compactAmount, compactUsd, dexName, fmtAgo, fmtNum, fmtPct, priceFmt, shortAddr } from '@/trading/format'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { toast } from 'sonner'
import { Skeleton } from './ui'

/** Whether a token can be used for orders and DCA: the order contract needs a price feed for it. */
export type FeedMap = Record<string, OracleState | undefined>

/** `title` is the market header's name; `pill` is the small token button inside the order form's amount boxes. */
export function TokenSelector({ network, bases, value, onChange, feeds, variant = 'title' }: { network: NetworkConfig; bases: TokenInfo[]; value: TokenInfo | undefined; onChange: (t: TokenInfo) => void; feeds?: FeedMap; variant?: 'title' | 'pill' }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const searchable = bases.length > 8
  const needle = query.trim().toLowerCase()
  // Prices and the order of the list come from the same market board as the Markets page and the tape.
  const board = useMainnetBoard()
  const quoted = useMemo(() => new Map((board.data?.markets ?? []).map((m) => [m.token.toLowerCase(), m])), [board.data])
  // Busiest first; tokens with no market keep the registry's order, after them.
  const ordered = useMemo(() => [...bases].sort((a, b) => (quoted.get(b.address.toLowerCase())?.volume24hUsd ?? -1) - (quoted.get(a.address.toLowerCase())?.volume24hUsd ?? -1)), [bases, quoted])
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
              <span className="block max-w-[11rem] truncate text-[11px] leading-4 text-mute">
                {value.name} · <span className="num">{shortAddr(value.address)}</span>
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
              <Search className="h-3.5 w-3.5 text-mute" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${bases.length} tokens`}
                aria-label="Search tokens"
                className="min-h-[42px] w-full bg-transparent text-sm outline-none placeholder:text-mute/60"
              />
            </label>
          )}
          <ul role="listbox" className="thin-scroll max-h-80 overflow-y-auto">
            {shown.length === 0 && <li className="px-3 py-4 text-center text-xs text-mute">No token matches "{query}".</li>}
            {shown.map((t) => {
              const q = quoted.get(t.address.toLowerCase())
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
                        <span className="num block text-[13px] font-medium">{priceText(q.priceUsd)}</span>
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

function Stat({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
  return (
    <div className="min-w-0" title={title}>
      <dt className="whitespace-nowrap text-[11px] leading-4 text-mute">{label}</dt>
      <dd className="num truncate text-[13px] font-semibold leading-5">{children}</dd>
    </div>
  )
}

function IconLink({ label, href, onClick, children, active }: { label: string; href?: string; onClick?: () => void; children: ReactNode; active?: boolean }) {
  const cls = clsx('press h-8 w-8 place-items-center rounded-full bg-panel/70 text-mute shadow-hard-sm hover:bg-panel hover:text-ink', href ? 'hidden sm:grid' : 'grid', active && 'text-warn')
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer" aria-label={label} title={label} className={cls}>
      {children}
    </a>
  ) : (
    <button type="button" onClick={onClick} aria-label={label} title={label} aria-pressed={active} className={cls}>
      {children}
    </button>
  )
}

/** The token's own links and the watchlist star. */
function TokenActions({ network, token, poolUrl, poolDex }: { network: NetworkConfig; token: TokenInfo; poolUrl: string | null | undefined; poolDex: string | undefined }) {
  const { favorites, toggle } = useFavorites()
  const key = marketKey(token.address)
  const starred = favorites.has(key)
  const copy = () => void navigator.clipboard?.writeText(token.address).then(() => toast.success('Token address copied'))
  return (
    <div className="flex items-center gap-1">
      <IconLink label="Copy token address" onClick={copy}>
        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
      </IconLink>
      <IconLink label="Open token on the explorer" href={buildAddressExplorerUrl(network.chainId, token.address)}>
        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
      </IconLink>
      {poolUrl && (
        <IconLink label={`${dexName(poolDex ?? 'dex')} pool on DexScreener`} href={poolUrl}>
          <Waves className="h-3.5 w-3.5" aria-hidden="true" />
        </IconLink>
      )}
      <IconLink label={starred ? 'Remove from watchlist' : 'Add to watchlist'} onClick={() => toggle(key)} active={starred}>
        <Star className={clsx('h-3.5 w-3.5', starred && 'fill-current')} aria-hidden="true" />
      </IconLink>
    </div>
  )
}

/**
 * The top of the chart card: the token picker and the token's links, then the price, its 24h move and the numbers that
 * matter. Every number is read from a real source; one that cannot be read shows a dash.
 */
export function MarketHeader({
  network,
  token,
  selector,
  market,
  view,
  oracle,
  oracleLoading,
  indicative,
}: {
  network: NetworkConfig
  token: TokenInfo
  selector: ReactNode
  market: MarketState
  /** The token's Arc pool as the server reads it: trade counts, and for a reference-priced coin also its Arc pool. */
  view?: TokenView
  oracle: OracleState | undefined
  oracleLoading: boolean
  indicative?: { price18: bigint | null; loading: boolean }
}) {
  const s = market.stats
  const up = (s?.changePct ?? 0) >= 0
  const moved = s ? s.last - s.open : 0
  const now = useNowSeconds()
  const age = oracle?.status === 'ok' ? Math.max(0, now - oracle.updatedAt) : null
  const hasMarket = market.kind !== null && !market.noPool && !market.error
  // Without a market of its own the figure shown is the aggregator's quote, and says so.
  const priceLabel = hasMarket && market.kind === 'dex' ? 'Pool price' : hasMarket && market.kind === 'cex' ? 'Coinbase reference' : 'Swap price (10 USDC)'
  const showOracle = oracle?.status === 'ok' || oracleLoading
  const arcMarket = market.kind === 'dex' ? market.pool : view?.market
  const arc = view?.stats
  const trades = arc?.trades != null ? compactAmount(arc.trades) : '-'
  const buySell = arc?.buys != null && arc.sells != null ? `${fmtNum(arc.buys, 0)} buys, ${fmtNum(arc.sells, 0)} sells` : undefined

  const range = s && s.low !== null && s.high !== null ? `$${priceFmt(s.low)} - $${priceFmt(s.high)}` : '-'

  return (
    <div>
      <div className="flex items-center gap-2">
        {selector}
        <div className="ml-auto">
          <TokenActions network={network} token={token} poolUrl={arcMarket?.url} poolDex={arcMarket?.dex} />
        </div>
      </div>

      <div className="mt-1 flex flex-wrap items-end gap-x-5 gap-y-2">
        <div className="min-w-0">
          <div className="text-[11px] leading-4 text-mute">{priceLabel}</div>
          {hasMarket && market.last !== null ? (
            <div className="num text-[26px] font-semibold leading-8 tracking-tight">${priceFmt(market.last)}</div>
          ) : market.loading || indicative?.loading ? (
            <Skeleton className="mt-0.5 h-7 w-28" />
          ) : (
            <div className="num text-[26px] font-semibold leading-8 tracking-tight">{indicative?.price18 ? `$${formatPrice18(indicative.price18, 6)}` : '-'}</div>
          )}
        </div>
        {hasMarket && s && (
          <div>
            <div className="text-[11px] leading-4 text-mute">24h change</div>
            <div className={clsx('num text-[13px] font-semibold leading-8', up ? 'text-up' : 'text-down')}>
              {fmtPct(s.changePct)} <span className="font-medium">({moved >= 0 ? '+' : '-'}${priceFmt(Math.abs(moved))})</span>
            </div>
          </div>
        )}
        {hasMarket && s && (
          <dl className="flex w-full flex-wrap gap-x-5 gap-y-1.5 2xl:w-auto 2xl:min-w-0 2xl:flex-1 2xl:justify-end">
            {market.kind === 'dex' ? (
              <Stat label="24h volume">{compactUsd(s.volume)}</Stat>
            ) : (
              // The price on the left is the Coinbase reference; these two are the token's own pool on Arc.
              <>
                <Stat label="Arc price">{view?.market ? `$${priceFmt(view.market.priceUsd)}` : '-'}</Stat>
                <Stat label="Arc volume" title="24h volume of the token's pool on Arc">
                  {compactUsd(view?.market?.volume24hUsd)}
                </Stat>
              </>
            )}
            <Stat label="Liquidity">{compactUsd(arcMarket?.liquidityUsd)}</Stat>
            <Stat label="FDV" title="Fully diluted value: price times total supply">
              {compactUsd(arc?.fdvUsd)}
            </Stat>
            <Stat label="24h trades" title={buySell}>
              {trades}
            </Stat>
            <Stat label="24h range" title="Lowest and highest price of the last 24 hours">
              {range}
            </Stat>
            {showOracle && (
              <Stat label="Oracle (orders use)" title={age !== null ? `Updated ${fmtAgo(age)} ago` : undefined}>
                {oracle?.status === 'ok' ? `$${formatPrice18(oracle.price18)}` : '...'}
              </Stat>
            )}
          </dl>
        )}
      </div>

      {!(hasMarket && s) && (
        <p className="mt-1.5 text-xs text-mute">
          {market.error
            ? 'Market data is unavailable right now. The swap form still shows a live aggregator quote for your exact size.'
            : market.noPool
              ? 'The price above is the live aggregator quote for 10 USDC, not a pool price.'
              : market.loading
                ? 'Loading market data...'
                : 'No market data for this asset. The price above is the live aggregator quote for 10 USDC.'}
        </p>
      )}
    </div>
  )
}
