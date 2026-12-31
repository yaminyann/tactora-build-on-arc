import { useEffect, useState } from 'react'
import { useAccount } from 'wagmi'
import { motion } from 'framer-motion'
import { ArrowDownToLine, Menu, Moon, Settings as SettingsIcon, ShieldCheck, Sun, X } from 'lucide-react'
import { clsx } from 'clsx'
import { BRAND } from '@/brand'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings, type Page } from '@/trading/settings'
import { useBalances } from '@/trading/shellHooks'
import { useKnownAdminWallet } from '@/trading/platform'
import { formatToken } from '@/trading/math'
import { onPlainClick, pagePath } from '@/lib/route'
import { useAgentDock } from './agent/dock'
import { useBridgeDrawer } from './BridgeDrawer'
import { GlobalSearch } from './GlobalSearch'
import { AnimatedLogo } from './AnimatedLogo'
import { LegalDialog, type LegalKind } from './LegalDialog'
import { MoreMenu, MoreTiles } from './MoreMenu'
import { NetworkChip } from './NetworkChip'
import { NotificationBell } from './NotificationBell'
import { ThemeToggle } from './ThemeToggle'
import { useSettingsPanel } from './settings/panel'

const PAGE_LINKS: { id: Page; label: string }[] = [
  { id: 'markets', label: 'Markets' },
  { id: 'trade', label: 'Trade' },
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'agent', label: 'Agent' },
  { id: 'bridge', label: 'Bridge' },
]

const iconBtn = 'press shrink-0 place-items-center rounded-full text-mute hover:bg-panel hover:text-ink'
const iconSize = 'h-10 w-10 md:h-8 md:w-8'

export function Header({ network }: { network: NetworkConfig }) {
  const s = useSettings()
  const { address, isConnected } = useAccount()
  const balances = useBalances(network, address)
  const bridge = useBridgeDrawer()
  const agent = useAgentDock()
  const settings = useSettingsPanel()
  // The Agent page is the Agent already, and the landing page is for visitors.
  const offerAgent = s.page !== 'agent' && !(s.page === 'home' && !isConnected)
  const usdc = balances.data?.[network.quote.address.toLowerCase()]
  // The server decides who is a platform admin and never says so for an address: the link is a convenience for a wallet that
  // has signed in to the admin in this browser before. The admin page asks for a signature again and refuses anyone else.
  const isPlatformAdmin = useKnownAdminWallet(address)
  const nav = [...PAGE_LINKS, ...(isPlatformAdmin ? [{ id: 'admin' as Page, label: 'Admin' }] : [])]

  const [menu, setMenu] = useState(false)
  const [legal, setLegal] = useState<LegalKind | null>(null)
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu])

  const go = (p: Page) => {
    setMenu(false)
    s.setPage(p)
  }
  const askAgent = () => {
    setMenu(false)
    agent.toggle()
    // Opened with a mouse, the box is ready to type in; on a touch screen the keyboard waits to be asked for.
    if (!agent.open && window.matchMedia('(pointer: fine)').matches) requestAnimationFrame(() => document.getElementById('agent-command')?.focus())
  }
  const deposit = () => {
    setMenu(false)
    bridge.open()
  }
  const openSettings = () => {
    setMenu(false)
    settings.open()
  }
  const balanceText = balances.isLoading ? null : `${formatToken(usdc ?? 0n, network.quote.decimals, 2)} USDC`
  const menuRow = 'flex min-h-[48px] items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold hover:bg-raised'

  return (
    <>
      <header className="sticky top-0 z-40 bg-white/40 pt-[env(safe-area-inset-top)] shadow-[0_1px_0_rgb(255_255_255/0.65)] backdrop-blur-xl dark:bg-black/30 dark:shadow-[0_1px_0_rgb(255_255_255/0.07)]">
        <div className="flex h-[var(--header-h)] w-full items-center gap-2 px-3 sm:px-5">
          <a href={pagePath(isConnected ? 'trade' : 'home')} onClick={onPlainClick(() => go(isConnected ? 'trade' : 'home'))} draggable={false} aria-label={`${BRAND.name}, ${isConnected ? 'open Trade' : 'home'}`} className="flex min-h-[40px] shrink-0 items-center rounded-full pr-1 md:mr-1 xl:mr-3">
            <AnimatedLogo size={23} />
          </a>

          {/* The page links sit beside the logo; the search takes the middle and the account tools the right edge. */}
          <nav className="hidden shrink-0 items-center gap-0.5 md:flex" aria-label="Pages">
            {nav.map((p) => {
              const active = s.page === p.id
              return (
                <a
                  key={p.id}
                  href={pagePath(p.id)}
                  onClick={onPlainClick(() => go(p.id))}
                  draggable={false}
                  aria-current={active ? 'page' : undefined}
                  className={clsx('relative inline-flex h-8 items-center justify-center whitespace-nowrap rounded-full px-2 text-[13px] font-semibold lg:px-2.5 xl:px-3', active ? 'text-ink' : 'text-mute hover:bg-panel/60 hover:text-ink')}
                >
                  {active && <motion.span layoutId="app-nav-pill" className="absolute inset-0 rounded-full bg-panel shadow-card" transition={s.animate ? { type: 'spring', stiffness: 500, damping: 40 } : { duration: 0 }} aria-hidden="true" />}
                  <span className="relative">{p.label}</span>
                </a>
              )
            })}
            <MoreMenu />
          </nav>

          <div className="flex min-w-0 flex-1 items-center justify-end xl:justify-center xl:px-3">
            <GlobalSearch network={network} />
          </div>

          <div className="flex shrink-0 items-center gap-1 lg:gap-1.5">
            {offerAgent && (
              <button type="button" onClick={askAgent} aria-expanded={agent.open} aria-controls="agent-dock" title="Ask the Agent" className={clsx('press hidden h-8 w-8 shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-semibold md:inline-flex xl:w-auto xl:px-3', agent.open ? 'bg-accent text-accent-ink' : 'bg-panel text-ink shadow-card hover:bg-raised')}>
                <img src="/tactora-mark-128.webp" alt="" aria-hidden="true" className="h-4 w-auto" />
                <span className="sr-only xl:not-sr-only">Ask AI</span>
              </button>
            )}
            {/* The connected Dashboard has its own Deposit among its actions, so it is not offered twice there. */}
            {!(s.page === 'dashboard' && isConnected) && (
              <button type="button" onClick={deposit} title="Deposit USDC to Arc" className="press hidden h-8 items-center gap-1.5 rounded-full bg-panel px-2.5 text-xs font-semibold text-ink shadow-card hover:bg-raised lg:inline-flex xl:px-3">
                <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="sr-only xl:not-sr-only">Deposit</span>
              </button>
            )}

            <NetworkChip network={network} className="hidden lg:inline-flex" />

            <ConnectWalletButton
              className="h-10 px-4 text-xs md:h-8 md:px-3"
              lead={
                <span className="num sensitive hidden border-r border-line pr-2 2xl:inline" title="USDC balance (also your gas balance on Arc)">
                  {balanceText ?? '...'}
                </span>
              }
            />

            <NotificationBell className={clsx('grid', iconSize)} />

            <ThemeToggle className={clsx(iconBtn, 'hidden h-8 w-8 lg:grid')} />

            <button type="button" aria-label="Open settings" aria-haspopup="dialog" aria-expanded={settings.isOpen} onClick={openSettings} className={clsx(iconBtn, 'hidden h-8 w-8 data-[open=true]:bg-panel data-[open=true]:text-ink lg:grid')} data-open={settings.isOpen}>
              <SettingsIcon className="h-4 w-4" aria-hidden="true" />
            </button>
            {/* Phones have the dock's Menu sheet; this button is for tablets. */}
            <button aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} aria-controls="mobile-menu" onClick={() => setMenu((v) => !v)} className={clsx(iconBtn, iconSize, 'hidden md:grid lg:hidden')}>
              {menu ? <X className="h-4 w-4" aria-hidden="true" /> : <Menu className="h-4 w-4" aria-hidden="true" />}
            </button>
          </div>
        </div>

        {menu && (
          <div id="mobile-menu" className="absolute inset-x-3 top-full z-40 mt-1 max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-[26px] bg-panel p-3 shadow-hard-lg lg:hidden">
            <div className="mx-auto max-w-lg space-y-2">
              {isConnected && (
                <div className="flex min-h-[48px] items-center justify-between rounded-2xl bg-raised px-4 text-sm">
                  <span className="text-mute">USDC balance</span>
                  <span className="num sensitive font-semibold">{balanceText ?? '...'}</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
                <button onClick={deposit} className={menuRow}>
                  <ArrowDownToLine className="h-4 w-4 text-brand" aria-hidden="true" /> Deposit
                </button>
                <button onClick={openSettings} className={menuRow}>
                  <SettingsIcon className="h-4 w-4 text-brand" aria-hidden="true" /> Settings
                </button>
                <button
                  onClick={() => {
                    s.toggleTheme()
                    setMenu(false)
                  }}
                  className={menuRow}
                >
                  {s.theme === 'dark' ? <Sun className="h-4 w-4 text-brand" aria-hidden="true" /> : <Moon className="h-4 w-4 text-brand" aria-hidden="true" />}
                  {s.theme === 'dark' ? 'Light' : 'Dark'}
                </button>
                {isPlatformAdmin && (
                  <button onClick={() => go('admin')} className={menuRow}>
                    <ShieldCheck className="h-4 w-4 text-brand" aria-hidden="true" /> Admin
                  </button>
                )}
              </div>
              <div className="border-t border-line pt-2">
                <MoreTiles
                  onPick={go}
                  onLegal={(kind) => {
                    setMenu(false)
                    setLegal(kind)
                  }}
                />
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Outside the header: inside it, its blur would hold this "fixed" layer to the header's own box. */}
      {menu && <div className="fixed inset-0 top-[calc(var(--header-h)+env(safe-area-inset-top))] z-30 bg-black/30 lg:hidden" onClick={() => setMenu(false)} aria-hidden="true" />}
      <LegalDialog kind={legal} onClose={() => setLegal(null)} />
    </>
  )
}
