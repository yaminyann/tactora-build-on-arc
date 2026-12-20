import { useState } from 'react'
import { useAccount } from 'wagmi'
import { ArrowDownToLine, BookOpen, Braces, ChartCandlestick, ChartNoAxesColumn, Command, Droplets, Flag, History, House, LayoutGrid, Megaphone, Moon, Package, Palette, SlidersHorizontal, Sun, Wallet, type LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'
import { RESOURCES } from '@/content/nav'
import { useSettings, type Page } from '@/trading/settings'
import { Badge, Modal } from './ui'

const TAB_ICONS: Partial<Record<Page, LucideIcon>> = {
  home: House,
  markets: ChartNoAxesColumn,
  trade: ChartCandlestick,
  dashboard: Wallet,
  agent: Command,
}

const MORE_ICONS: Partial<Record<Page, LucideIcon>> = {
  bridge: ArrowDownToLine,
  dashboard: Wallet,
  settings: SlidersHorizontal,
  docs: BookOpen,
  api: Braces,
  sdk: Package,
  changelog: History,
  announcements: Megaphone,
  'brand-kit': Palette,
}

type Tab = { id: Page; label: string }

/**
 * The phone's tab bar, cut down to what people open all the time: four pages and More. The page you are on grows into a pill
 * with its name (the bar's flex-grow eases between tabs, no script involved), the rest show only their icon. Everything else
 * (Bridge, Settings, the information pages, the theme) sits in the More sheet. Every target is at least 48px, the bar reserves
 * the safe-area inset, and Settings > Motion (or the system "reduce motion" request) turns the easing off.
 */
export function BottomNav() {
  const { page, setPage, theme, toggleTheme } = useSettings()
  const { isConnected } = useAccount()
  const [more, setMore] = useState(false)

  // A visitor sees Home first; a connected wallet never sees the landing page, so it gets the Dashboard instead.
  const tabs: Tab[] = [
    ...(isConnected ? [] : [{ id: 'home' as Page, label: 'Home' }]),
    { id: 'markets', label: 'Markets' },
    { id: 'trade', label: 'Trade' },
    { id: 'agent', label: 'Agent' },
    ...(isConnected ? [{ id: 'dashboard' as Page, label: 'Dashboard' }] : []),
  ]
  const inBar = new Set(tabs.map((t) => t.id))
  const moreActive = !inBar.has(page)

  const items: Tab[] = [
    { id: 'bridge', label: 'Bridge' },
    ...(inBar.has('dashboard') ? [] : [{ id: 'dashboard' as Page, label: 'Dashboard' }]),
    { id: 'settings', label: 'Settings' },
  ]

  const open = (p: Page) => {
    setMore(false)
    setPage(p)
  }

  const cell = (active: boolean) =>
    clsx('min-w-0 basis-0 transition-[flex-grow] duration-300 ease-out motion-reduce:transition-none', active ? 'grow-[2.3]' : 'grow')
  const button = (active: boolean) =>
    clsx(
      'press flex h-12 w-full min-w-0 items-center justify-center gap-2 rounded-full px-1 text-[13px] font-semibold transition-colors duration-300 motion-reduce:transition-none',
      active ? 'bg-accent text-accent-ink shadow-card' : 'text-mute hover:text-ink',
    )
  const label = (active: boolean) =>
    clsx('overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-300 ease-out motion-reduce:transition-none', active ? 'max-w-[88px] opacity-100' : 'max-w-0 opacity-0')

  return (
    <>
      <nav aria-label="Pages" className="pb-safe fixed inset-x-3 bottom-3 z-40 md:hidden">
        <ul className="flex rounded-full bg-panel/90 p-1.5 shadow-hard-lg backdrop-blur-xl">
          {tabs.map((t) => {
            const Icon = TAB_ICONS[t.id] ?? House
            const active = page === t.id
            return (
              <li key={t.id} className={cell(active)}>
                <button onClick={() => setPage(t.id)} aria-label={t.label} aria-current={active ? 'page' : undefined} className={button(active)}>
                  <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                  <span className={label(active)}>{t.label}</span>
                </button>
              </li>
            )
          })}
          <li className={cell(moreActive)}>
            <button onClick={() => setMore(true)} aria-label="More" aria-haspopup="dialog" aria-current={moreActive ? 'page' : undefined} className={button(moreActive)}>
              <LayoutGrid className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span className={label(moreActive)}>More</span>
            </button>
          </li>
        </ul>
      </nav>

      <Modal open={more} onClose={() => setMore(false)} title="More">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2">
            {items.map((it) => {
              const Icon = MORE_ICONS[it.id] ?? Flag
              return (
                <button key={it.id} onClick={() => open(it.id)} aria-current={page === it.id ? 'page' : undefined} className={clsx('press flex min-h-[52px] items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold hover:bg-raised', page === it.id ? 'bg-raised' : 'bg-raised/60')}>
                  <Icon className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                  {it.label}
                </button>
              )
            })}
            <button
              onClick={() => {
                toggleTheme()
                setMore(false)
              }}
              className="press flex min-h-[52px] items-center gap-3 rounded-2xl bg-raised/60 px-4 text-left text-sm font-semibold hover:bg-raised"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" /> : <Moon className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />}
              {theme === 'dark' ? 'Light theme' : 'Dark theme'}
            </button>
          </div>

          <div>
            <p className="px-1 text-xs font-semibold text-mute">Resources</p>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {RESOURCES.map((r) => {
                const Icon = MORE_ICONS[r.page] ?? Flag
                return (
                  <button key={r.page} onClick={() => open(r.page)} aria-current={page === r.page ? 'page' : undefined} className={clsx('press flex min-h-[52px] items-center justify-between gap-2 rounded-2xl px-3.5 text-left text-sm font-semibold hover:bg-raised', page === r.page ? 'bg-raised' : 'bg-raised/60')}>
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Icon className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                      <span className="truncate">{r.label}</span>
                    </span>
                  </button>
                )
              })}
              <div aria-disabled="true" className="col-span-2 flex min-h-[52px] items-center justify-between gap-2 rounded-2xl border border-dashed border-line px-4 text-sm font-semibold">
                <span className="flex items-center gap-3">
                  <Droplets className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                  Liquidity Hub
                </span>
                <Badge tone="accent">Coming soon</Badge>
              </div>
            </div>
          </div>
        </div>
      </Modal>
    </>
  )
}
