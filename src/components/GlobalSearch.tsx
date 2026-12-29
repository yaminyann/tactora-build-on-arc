/**
 * The header's search: every listed token and every page, opened with the field, the icon or the "/" key. A token opens on
 * the Trade page. Prices and 24h changes are the same as in the Trade page's token lists; a token without a market is left out.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Search } from 'lucide-react'
import { clsx } from 'clsx'
import { RESOURCES } from '@/content/nav'
import { useSettings, type Page } from '@/trading/settings'
import { useTokenList } from '@/trading/tokens'
import { changeText, pickMarketForTrade, priceText, useMarketRows, useSlashFocus, withMarket } from '@/trading/markets'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { TokenBase } from './TokenIcon'

const PAGES: { page: Page; label: string }[] = [
  { page: 'markets', label: 'Markets' },
  { page: 'trade', label: 'Trade' },
  { page: 'dashboard', label: 'Dashboard' },
  { page: 'agent', label: 'Agent' },
  { page: 'bridge', label: 'Bridge' },
  { page: 'settings', label: 'Settings' },
  ...RESOURCES.map((r) => ({ page: r.page, label: r.label })),
]

type Result = { token: TokenInfo } | { page: Page; label: string }

export function GlobalSearch({ network }: { network: NetworkConfig }) {
  const { page } = useSettings()
  const [open, setOpen] = useState(false)
  // The Markets page keeps "/" for the search over its own table.
  useSlashFocus(() => {
    if (page !== 'markets') setOpen(true)
  })
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        className="press hidden h-8 w-full min-w-0 max-w-[20rem] items-center gap-2 rounded-full bg-panel/70 pl-3 pr-1.5 text-xs text-mute shadow-hard-sm hover:bg-panel hover:text-ink xl:flex"
      >
        <Search className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-left">Search tokens or pages</span>
        <kbd className="rounded-md bg-raised px-1.5 text-[10px]">/</kbd>
      </button>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label="Search tokens or pages" className="press grid h-10 w-10 shrink-0 place-items-center rounded-full text-mute hover:bg-panel hover:text-ink md:h-8 md:w-8 xl:hidden">
        <Search className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && <Palette network={network} onClose={() => setOpen(false)} />}
    </>
  )
}

/** The dialog itself. It only exists while open, so a page that never searches asks for nothing. */
function Palette({ network, onClose }: { network: NetworkConfig; onClose: () => void }) {
  const { setPage } = useSettings()
  const list = useTokenList(network)
  const { board, rows } = useMarketRows(network, list.tokens)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const scroller = useRef<HTMLDivElement>(null)

  // Focus goes back to where it came from when the dialog closes.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    return () => before?.focus?.()
  }, [])

  const needle = query.trim().toLowerCase()
  const volume = (t: TokenInfo) => rows.get(t.address.toLowerCase())?.volume24hUsd ?? -1
  // A symbol that starts with what was typed comes first, then the busiest market.
  const rank = (t: TokenInfo) => (needle && t.symbol.toLowerCase().startsWith(needle) ? 1 : 0)
  const tokens = withMarket(list.tokens, board.data, new Set([needle]))
    .filter((t) => t.address.toLowerCase() !== network.quote.address.toLowerCase())
    .filter((t) => !needle || t.symbol.toLowerCase().includes(needle) || t.name.toLowerCase().includes(needle) || t.address.toLowerCase() === needle)
    .sort((a, b) => rank(b) - rank(a) || volume(b) - volume(a))
    .slice(0, needle ? 8 : 6)
  const pages = PAGES.filter((p) => !needle || p.label.toLowerCase().includes(needle)).slice(0, needle ? 6 : 5)
  const results: Result[] = [...tokens.map((token) => ({ token })), ...pages]
  const at = Math.min(active, Math.max(0, results.length - 1))

  useEffect(() => {
    scroller.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [at])

  const choose = (r: Result | undefined) => {
    if (!r) return
    if ('token' in r) {
      pickMarketForTrade(r.token.address)
      setPage('trade')
    } else setPage(r.page)
    onClose()
  }

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') onClose()
    else if (e.key === 'Enter') choose(results[at])
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (results.length) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length)
    }
  }

  const rowClass = (i: number) => clsx('flex min-h-[44px] w-full items-center gap-2.5 rounded-2xl px-2.5 text-left text-sm', i === at ? 'bg-raised' : 'hover:bg-raised/60')

  return createPortal(
    <div className="anim-overlay fixed inset-0 z-50 bg-black/30 px-3 pt-[8vh] backdrop-blur-[3px]" data-state="open" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Search tokens or pages" onMouseDown={(e) => e.stopPropagation()} data-state="open" className="anim-modal mx-auto w-full max-w-[40rem] overflow-hidden rounded-[26px] bg-panel text-ink shadow-hard-lg">
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setActive(0)
            }}
            onKeyDown={onKey}
            placeholder="Token name, address or page"
            aria-label="Search tokens or pages"
            aria-controls="search-results"
            aria-activedescendant={results.length ? `search-result-${at}` : undefined}
            className="h-14 w-full min-w-0 bg-transparent text-[15px] outline-none placeholder:text-mute/70"
          />
          <button type="button" onClick={onClose} className="rounded-md bg-raised px-1.5 py-0.5 text-[10px] font-semibold text-mute hover:text-ink">
            Esc
          </button>
        </div>

        <div ref={scroller} id="search-results" role="listbox" aria-label="Results" className="thin-scroll max-h-[min(68vh,36rem)] overflow-y-auto p-2">
          {tokens.length > 0 && <div className="px-2.5 py-1 text-[11px] font-semibold text-mute">{needle ? 'Tokens' : 'Busiest tokens'}</div>}
          {tokens.map((t, i) => {
            const m = rows.get(t.address.toLowerCase())
            const pct = m?.change24hPct ?? null
            return (
              <button key={t.address} id={`search-result-${i}`} role="option" aria-selected={i === at} tabIndex={-1} onClick={() => choose({ token: t })} className={rowClass(i)}>
                <TokenBase token={t} size={26} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{t.symbol}</span>
                  <span className="block truncate text-xs text-mute">{t.name}</span>
                </span>
                {m && (
                  <span className="shrink-0 text-right">
                    <span className="num block text-[13px] font-medium">${priceText(m.price)}</span>
                    <span className={clsx('num block text-[11px]', pct === null ? 'text-mute' : pct >= 0 ? 'text-up' : 'text-down')}>{changeText(pct)}</span>
                  </span>
                )}
              </button>
            )
          })}
          {list.loading && <div className="px-2.5 py-2 text-xs text-mute">Loading tokens...</div>}
          {pages.length > 0 && <div className="px-2.5 pb-1 pt-2 text-[11px] font-semibold text-mute">Pages</div>}
          {pages.map((p, k) => {
            const i = tokens.length + k
            return (
              <button key={p.page} id={`search-result-${i}`} role="option" aria-selected={i === at} tabIndex={-1} onClick={() => choose(p)} className={clsx(rowClass(i), 'font-semibold')}>
                {p.label}
              </button>
            )
          })}
          {results.length === 0 && !list.loading && <div className="px-3 py-6 text-center text-xs text-mute">Nothing matches "{query.trim()}".</div>}
        </div>
      </div>
    </div>,
    document.body,
  )
}
