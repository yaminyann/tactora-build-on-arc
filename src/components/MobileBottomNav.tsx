import { useState, type ReactNode } from 'react'
import { useAccount } from 'wagmi'
import { motion } from 'framer-motion'
import { clsx } from 'clsx'
import { ArrowDownToLine, ArrowLeftRight, ChartCandlestick, ChartNoAxesColumn, House, LayoutGrid, Moon, Settings as SettingsIcon, ShieldCheck, Sun, Wallet, type LucideIcon } from 'lucide-react'
import { onPlainClick, pagePath } from '@/lib/route'
import { scrollToTop } from '@/lib/smoothScroll'
import { useKnownAdminWallet } from '@/trading/platform'
import { useSettings, type Page } from '@/trading/settings'
import { useBridgeDrawer } from './BridgeDrawer'
import { LegalDialog, type LegalKind } from './LegalDialog'
import { LogoMark } from './Logo'
import { MoreTiles } from './MoreMenu'
import { useSettingsPanel } from './settings/panel'
import { Modal } from './ui'

/**
 * The phone's dock: Home, Trade, Markets, AI (the Agent) and Menu, each a 54px target with its name under the icon. An
 * indigo pill slides to the current tab (framer-motion `layoutId`); with motion off it simply moves. A connected wallet
 * never sees the landing page, so its Home is the Dashboard. The bar sits above the home indicator (safe-area inset).
 */
export function MobileBottomNav() {
  const { page, setPage, theme, toggleTheme, animate } = useSettings()
  const { address, isConnected } = useAccount()
  const bridge = useBridgeDrawer()
  const settings = useSettingsPanel()
  const isPlatformAdmin = useKnownAdminWallet(address)
  const [menu, setMenu] = useState(false)
  const [legal, setLegal] = useState<LegalKind | null>(null)

  const home: Page = isConnected ? 'dashboard' : 'home'
  const current: 'home' | 'trade' | 'markets' | 'agent' | 'menu' = menu ? 'menu' : page === home || page === 'home' ? 'home' : page === 'trade' ? 'trade' : page === 'markets' ? 'markets' : page === 'agent' ? 'agent' : 'menu'

  // Like a phone app: a tap on the tab you are on goes back to the top, a tap on another goes there.
  const go = (p: Page) => () => (page === p ? scrollToTop() : setPage(p))
  const open = (p: Page) => {
    setMenu(false)
    setPage(p)
  }
  const run = (action: () => void) => () => {
    setMenu(false)
    action()
  }

  // `to` makes the action a link to that page.
  const actions: { label: string; icon: LucideIcon; onClick: () => void; current?: boolean; to?: Page }[] = [
    ...(isConnected ? [] : [{ label: 'Dashboard', icon: Wallet, onClick: () => open('dashboard'), current: page === 'dashboard', to: 'dashboard' as Page }]),
    { label: 'Bridge', icon: ArrowLeftRight, onClick: () => open('bridge'), current: page === 'bridge', to: 'bridge' },
    { label: 'Deposit', icon: ArrowDownToLine, onClick: run(bridge.open) },
    { label: 'Settings', icon: SettingsIcon, onClick: run(settings.open) },
    { label: theme === 'dark' ? 'Light theme' : 'Dark theme', icon: theme === 'dark' ? Sun : Moon, onClick: run(toggleTheme) },
    ...(isPlatformAdmin ? [{ label: 'Admin', icon: ShieldCheck, onClick: () => open('admin') }] : []),
  ]

  // A tab that goes to a page is a link (`to`); the Menu tab is a button.
  const tab = (id: typeof current, label: string, icon: ReactNode, onClick: () => void, to?: Page, extra?: Record<string, string | boolean>) => {
    const active = current === id
    const look = {
      whileTap: animate ? { scale: 0.93 } : undefined,
      'aria-label': label,
      'aria-current': active ? ('page' as const) : undefined,
      className: clsx('relative flex h-[54px] w-full min-w-0 flex-col items-center justify-center gap-1 rounded-[20px] text-[11px] font-semibold leading-none', active ? 'text-white' : 'text-ink/65 dark:text-ink/70'),
    }
    const body = (
      <>
        {active && <motion.span layoutId="dock-pill" className="absolute inset-0 rounded-[20px] bg-tactora-indigo" transition={animate ? { type: 'spring', stiffness: 500, damping: 38, mass: 0.8 } : { duration: 0 }} aria-hidden="true" />}
        <span className="relative grid h-5 place-items-center">{icon}</span>
        <span className="relative">{label}</span>
      </>
    )
    return (
      <li>
        {to ? (
          <motion.a href={pagePath(to)} onClick={onPlainClick(onClick)} draggable={false} {...look}>
            {body}
          </motion.a>
        ) : (
          <motion.button type="button" onClick={onClick} {...look} {...extra}>
            {body}
          </motion.button>
        )}
      </li>
    )
  }
  const glyph = 'h-5 w-5'

  return (
    <>
      <nav aria-label="Pages" className="pb-safe pointer-events-none fixed inset-x-0 bottom-0 z-40 md:hidden">
        <ul className="pointer-events-auto mx-3 mb-2.5 grid max-w-md grid-cols-5 gap-1 rounded-[26px] bg-white/85 p-1.5 shadow-hard-lg ring-1 ring-ink/10 backdrop-blur-xl min-[472px]:mx-auto dark:bg-[#10121a]/85 dark:ring-white/10">
          {tab('home', 'Home', <House className={glyph} aria-hidden="true" />, go(home), home)}
          {tab('trade', 'Trade', <ChartCandlestick className={glyph} aria-hidden="true" />, go('trade'), 'trade')}
          {tab('markets', 'Markets', <ChartNoAxesColumn className={glyph} aria-hidden="true" />, go('markets'), 'markets')}
          {tab('agent', 'AI', <LogoMark size={17} decorative tone={current === 'agent' ? 'white' : 'auto'} />, go('agent'), 'agent')}
          {tab('menu', 'Menu', <LayoutGrid className={glyph} aria-hidden="true" />, () => setMenu(true), undefined, { 'aria-haspopup': 'dialog', 'aria-expanded': menu })}
        </ul>
      </nav>

      <Modal open={menu} onClose={() => setMenu(false)} title="Menu">
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {actions.map((a) => {
              const Glyph = a.icon
              const tile = {
                'aria-current': a.current ? ('page' as const) : undefined,
                className: clsx('press flex min-h-[64px] flex-col items-center justify-center gap-1.5 rounded-2xl px-2 text-center text-xs font-semibold hover:bg-raised', a.current ? 'bg-raised' : 'bg-raised/60'),
                children: (
                  <>
                    <Glyph className="h-[18px] w-[18px] shrink-0 text-brand" aria-hidden="true" />
                    {a.label}
                  </>
                ),
              }
              return a.to ? <a key={a.label} href={pagePath(a.to)} onClick={onPlainClick(a.onClick)} {...tile} /> : <button key={a.label} type="button" onClick={a.onClick} {...tile} />
            })}
          </div>
          <MoreTiles onPick={open} onLegal={(kind) => run(() => setLegal(kind))()} />
        </div>
      </Modal>
      <LegalDialog kind={legal} onClose={() => setLegal(null)} />
    </>
  )
}
