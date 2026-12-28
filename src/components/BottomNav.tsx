import { useState } from 'react'
import { useAccount } from 'wagmi'
import { ArrowDownToLine, ArrowLeftRight, ChartCandlestick, ChartNoAxesColumn, Command, House, LayoutGrid, Moon, Settings as SettingsIcon, ShieldCheck, Sun, Wallet, type LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'
import { useKnownAdminWallet } from '@/trading/platform'
import { useSettings, type Page } from '@/trading/settings'
import { useBridgeDrawer } from './BridgeDrawer'
import { LegalDialog, type LegalKind } from './LegalDialog'
import { MoreTiles } from './MoreMenu'
import { useSettingsPanel } from './settings/panel'
import { Modal } from './ui'

const TAB_ICONS: Partial<Record<Page, LucideIcon>> = {
  home: House,
  markets: ChartNoAxesColumn,
  trade: ChartCandlestick,
  dashboard: Wallet,
  agent: Command,
}

type Tab = { id: Page; label: string }

/**
 * The phone's tab bar, cut down to what people open all the time: four pages and More. The page you are on grows into a pill
 * with its name (the bar's flex-grow eases between tabs, no script involved), the rest show only their icon. Everything else
 * (Bridge, Deposit, Settings, the theme, the information pages) sits in the More sheet. Every target is at least 48px, the
 * bar reserves the safe-area inset, and Settings > Motion (or the system "reduce motion" request) turns the easing off.
 */
export function BottomNav() {
  const { page, setPage, theme, toggleTheme } = useSettings()
  const { address, isConnected } = useAccount()
  const bridge = useBridgeDrawer()
  const settings = useSettingsPanel()
  const isPlatformAdmin = useKnownAdminWallet(address)
  const [more, setMore] = useState(false)
  const [legal, setLegal] = useState<LegalKind | null>(null)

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

  const open = (p: Page) => {
    setMore(false)
    setPage(p)
  }
  const run = (action: () => void) => () => {
    setMore(false)
    action()
  }

  const actions: { label: string; icon: LucideIcon; onClick: () => void; current?: boolean }[] = [
    { label: 'Bridge', icon: ArrowLeftRight, onClick: run(() => setPage('bridge')), current: page === 'bridge' },
    ...(inBar.has('dashboard') ? [] : [{ label: 'Dashboard', icon: Wallet, onClick: run(() => setPage('dashboard')), current: page === 'dashboard' }]),
    { label: 'Deposit', icon: ArrowDownToLine, onClick: run(bridge.open) },
    { label: 'Settings', icon: SettingsIcon, onClick: run(settings.open) },
    { label: theme === 'dark' ? 'Light theme' : 'Dark theme', icon: theme === 'dark' ? Sun : Moon, onClick: run(toggleTheme) },
    ...(isPlatformAdmin ? [{ label: 'Admin', icon: ShieldCheck, onClick: run(() => setPage('admin')) }] : []),
  ]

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
          {/* Four tiles make one row; five or six make two rows of three. */}
          <div className={clsx('grid gap-2', actions.length === 4 ? 'grid-cols-4' : 'grid-cols-3')}>
            {actions.map((a) => {
              const Glyph = a.icon
              return (
                <button key={a.label} type="button" onClick={a.onClick} aria-current={a.current ? 'page' : undefined} className={clsx('press flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-2xl px-2 text-center text-xs font-semibold hover:bg-raised', a.current ? 'bg-raised' : 'bg-raised/60')}>
                  <Glyph className="h-[18px] w-[18px] shrink-0 text-brand" aria-hidden="true" />
                  {a.label}
                </button>
              )
            })}
          </div>
          <MoreTiles onPick={open} onLegal={(kind) => run(() => setLegal(kind))()} />
        </div>
      </Modal>
      <LegalDialog kind={legal} onClose={() => setLegal(null)} />
    </>
  )
}
