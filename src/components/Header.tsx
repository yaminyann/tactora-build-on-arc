import { useEffect, useState } from 'react'
import { useAccount, useSwitchChain } from 'wagmi'
import { ArrowDownToLine, Menu, Moon, Settings as SettingsIcon, ShieldCheck, Sun, X } from 'lucide-react'
import { clsx } from 'clsx'
import { BRAND } from '@/brand'
import { RESOURCES } from '@/content/nav'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings, type Page } from '@/trading/settings'
import { useBalances } from '@/trading/hooks'
import { useKnownAdminWallet } from '@/trading/platform'
import { formatToken } from '@/trading/math'
import { useAgentDock } from './agent/dock'
import { useBridgeDrawer } from './BridgeDrawer'
import { GlobalSearch } from './GlobalSearch'
import { Logo } from './Logo'
import { ResourcesMenu } from './ResourcesMenu'
import { Badge, Skeleton } from './ui'

/** The page links shared by the desktop header and the mobile tab bar, in one place. */
export function usePageLinks(): { id: Page; label: string }[] {
  const { isConnected } = useAccount()
  const links: { id: Page; label: string }[] = [
    { id: 'markets', label: 'Markets' },
    { id: 'trade', label: 'Trade' },
    { id: 'dashboard', label: 'Dashboard' },
    { id: 'agent', label: 'Agent' },
    { id: 'bridge', label: 'Bridge' },
  ]
  // The landing page is for visitors. Once a wallet is connected the app opens on Trade.
  return isConnected ? links : [{ id: 'home', label: 'Home' }, ...links]
}

const iconBtn = 'press grid h-10 w-10 shrink-0 place-items-center rounded-full text-mute hover:bg-panel hover:text-ink md:h-8 md:w-8'

export function Header({ network }: { network: NetworkConfig }) {
  const s = useSettings()
  const { address, chainId, isConnected } = useAccount()
  const { switchChain, isPending } = useSwitchChain()
  const balances = useBalances(network, address)
  const bridge = useBridgeDrawer()
  const agent = useAgentDock()
  // The Agent page is the Agent already, and the landing page is for visitors.
  const offerAgent = s.page !== 'agent' && !(s.page === 'home' && !isConnected)
  const usdc = balances.data?.[network.quote.address.toLowerCase()]
  const wrongChain = isConnected && chainId !== network.chainId
  // The server decides who is a platform admin and never says so for an address: the link is a convenience for a wallet that
  // has signed in to the admin in this browser before. The admin page asks for a signature again and refuses anyone else.
  const isPlatformAdmin = useKnownAdminWallet(address)
  const nav = [...usePageLinks().filter((l) => l.id !== 'home'), ...(isPlatformAdmin ? [{ id: 'admin' as Page, label: 'Admin' }] : [])]

  const [menu, setMenu] = useState(false)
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
  const balanceText = balances.isLoading ? null : `${formatToken(usdc ?? 0n, network.quote.decimals, 2)} USDC`

  return (
    <>
      <header className="sticky top-0 z-40 bg-white/40 pt-[env(safe-area-inset-top)] shadow-[0_1px_0_rgb(255_255_255/0.65)] backdrop-blur-xl dark:bg-black/30 dark:shadow-[0_1px_0_rgb(255_255_255/0.07)]">
        <div className="flex h-[var(--header-h)] w-full items-center gap-2 px-3 sm:px-5">
          <button onClick={() => go(isConnected ? 'trade' : 'home')} aria-label={`${BRAND.name}, ${isConnected ? 'open Trade' : 'home'}`} className="flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-full pr-1 md:mr-1 xl:mr-3">
            <Logo size={23} />
            <span title="Arc Mainnet: real funds. Transactions cannot be undone." className="hidden rounded-full bg-pill-up px-1.5 py-[3px] text-[10px] font-semibold leading-none text-up xl:inline">Mainnet</span>
          </button>

          {/* The page links sit beside the logo; the search takes the middle and the account tools the right edge. */}
          <nav className="hidden shrink-0 items-center gap-0.5 md:flex" aria-label="Pages">
            {nav.map((p) => {
              const active = s.page === p.id
              return (
                <button
                  key={p.id}
                  onClick={() => go(p.id)}
                  aria-current={active ? 'page' : undefined}
                  className={clsx('h-8 whitespace-nowrap rounded-full px-2.5 text-[13px] font-semibold xl:px-3', active ? 'bg-panel text-ink shadow-card' : 'text-mute hover:bg-panel/60 hover:text-ink')}
                >
                  {p.label}
                </button>
              )
            })}
            <ResourcesMenu />
          </nav>

          <div className="flex min-w-0 flex-1 items-center justify-end xl:justify-center xl:px-3">
            <GlobalSearch network={network} />
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {offerAgent && (
              <button type="button" onClick={askAgent} aria-expanded={agent.open} aria-controls="agent-dock" title="Ask the Agent" className={clsx('press inline-flex h-10 w-10 shrink-0 items-center justify-center gap-1.5 rounded-full text-xs font-semibold md:h-8 md:w-8 xl:w-auto xl:px-3', agent.open ? 'bg-accent text-accent-ink' : 'bg-panel text-ink shadow-card hover:bg-raised')}>
                <img src="/tactora-mark.png" alt="" aria-hidden="true" className="h-4 w-auto" />
                <span className="sr-only xl:not-sr-only">Ask AI</span>
              </button>
            )}
            {/* The connected Dashboard has its own Deposit among its actions, so it is not offered twice there. */}
            {!(s.page === 'dashboard' && isConnected) && (
              <button type="button" onClick={deposit} className="press hidden h-8 items-center gap-1.5 rounded-full bg-panel px-3 text-xs font-semibold text-ink shadow-card hover:bg-raised lg:inline-flex">
                <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
                Deposit
              </button>
            )}

            {isConnected && (
              <div className="num sensitive hidden h-8 items-center rounded-full bg-panel px-3 text-xs font-semibold shadow-card xl:flex" title="USDC balance (also your gas balance on Arc)">
                {balanceText ?? <Skeleton className="h-3 w-14" />}
              </div>
            )}

            {wrongChain && (
              <button onClick={() => switchChain({ chainId: network.chainId })} disabled={isPending} className="press h-8 whitespace-nowrap rounded-full bg-down px-3 text-xs font-semibold text-white">
                Switch network
              </button>
            )}

            <ConnectWalletButton className="h-10 px-4 text-xs md:h-8 md:px-3" />

            <span className="mx-0.5 hidden h-5 w-px bg-line lg:block" aria-hidden="true" />

            <button aria-label="Switch between light and dark" onClick={s.toggleTheme} className={clsx(iconBtn, 'hidden lg:grid')}>
              {s.theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button
              aria-label="Open settings"
              aria-current={s.page === 'settings' ? 'page' : undefined}
              onClick={() => go('settings')}
              className={clsx(iconBtn, 'hidden lg:grid', s.page === 'settings' && 'bg-accent text-accent-ink hover:bg-accent hover:text-accent-ink')}
            >
              <SettingsIcon className="h-4 w-4" />
            </button>
            <button aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} aria-controls="mobile-menu" onClick={() => setMenu((v) => !v)} className={clsx(iconBtn, 'lg:hidden')}>
              {menu ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {menu && (
          <div id="mobile-menu" className="absolute inset-x-3 top-full z-40 mt-1 max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-[26px] bg-panel p-3 shadow-hard-lg lg:hidden">
            <div className="mx-auto max-w-md space-y-1">
              {isConnected && (
                <div className="flex min-h-[48px] items-center justify-between rounded-2xl bg-raised px-4 text-sm">
                  <span className="text-mute">USDC balance</span>
                  <span className="num sensitive font-semibold">{balanceText ?? '...'}</span>
                </div>
              )}
              {nav.filter((l) => l.id === 'admin').map((p) => (
                <button key={p.id} onClick={() => go(p.id)} className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold hover:bg-raised">
                  <ShieldCheck className="h-4 w-4 text-brand" /> {p.label}
                </button>
              ))}
              <div className="grid grid-cols-2 gap-1">
                <button onClick={deposit} className="flex min-h-[48px] items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold hover:bg-raised">
                  <ArrowDownToLine className="h-4 w-4 text-brand" /> Deposit
                </button>
                <button onClick={() => go('settings')} className="flex min-h-[48px] items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold hover:bg-raised">
                  <SettingsIcon className="h-4 w-4 text-brand" /> Settings
                </button>
                <button
                  onClick={() => {
                    s.toggleTheme()
                    setMenu(false)
                  }}
                  className="flex min-h-[48px] items-center gap-3 rounded-2xl px-4 text-left text-sm font-semibold hover:bg-raised"
                >
                  {s.theme === 'dark' ? <Sun className="h-4 w-4 text-brand" /> : <Moon className="h-4 w-4 text-brand" />}
                  {s.theme === 'dark' ? 'Light' : 'Dark'}
                </button>
              </div>
              <p className="px-4 pt-3 text-xs font-semibold text-mute">Resources</p>
              <div className="grid grid-cols-2 gap-1">
                {RESOURCES.map((r) => (
                  <button key={r.page} onClick={() => go(r.page)} aria-current={s.page === r.page ? 'page' : undefined} className={clsx('flex min-h-[48px] items-center justify-between gap-2 rounded-2xl px-4 text-left text-sm font-semibold hover:bg-raised', s.page === r.page && 'bg-raised')}>
                    {r.label}
                  </button>
                ))}
              </div>
              <div aria-disabled="true" className="flex min-h-[48px] items-center justify-between gap-2 rounded-2xl px-4 text-sm font-semibold opacity-80">
                Liquidity Hub
                <Badge tone="accent">Soon</Badge>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Outside the header: inside it, its blur would hold this "fixed" layer to the header's own box. */}
      {menu && <div className="fixed inset-0 top-[calc(var(--header-h)+env(safe-area-inset-top))] z-30 bg-black/30 lg:hidden" onClick={() => setMenu(false)} aria-hidden="true" />}
    </>
  )
}
