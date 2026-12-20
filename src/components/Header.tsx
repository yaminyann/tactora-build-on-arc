import { useEffect, useRef, useState } from 'react'
import { useAccount, useSwitchChain } from 'wagmi'
import { ChevronDown, Menu, Moon, Settings as SettingsIcon, ShieldCheck, Sun, X } from 'lucide-react'
import { clsx } from 'clsx'
import { BRAND } from '@/brand'
import { RESOURCES } from '@/content/nav'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { NETWORK_LIST, type NetworkConfig } from '@/trading/networks'
import { useSettings, type Page } from '@/trading/settings'
import { useBalances } from '@/trading/hooks'
import { useKnownAdminWallet } from '@/trading/platform'
import { formatToken } from '@/trading/math'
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

const iconBtn = 'press grid h-10 w-10 place-items-center md:h-9 md:w-9 rounded-full bg-panel text-ink shadow-card hover:bg-raised'

export function Header({ network }: { network: NetworkConfig }) {
  const s = useSettings()
  const { address, chainId, isConnected } = useAccount()
  const { switchChain, isPending } = useSwitchChain()
  const balances = useBalances(network, address)
  const usdc = balances.data?.[network.quote.address.toLowerCase()]
  const wrongChain = isConnected && chainId !== network.chainId
  // The server decides who is a platform admin and never says so for an address: the link is a convenience for a wallet that
  // has signed in to the admin in this browser before. The admin page asks for a signature again and refuses anyone else.
  const isPlatformAdmin = useKnownAdminWallet(address)
  const nav = [...usePageLinks().filter((l) => l.id !== 'home'), ...(isPlatformAdmin ? [{ id: 'admin' as Page, label: 'Admin' }] : [])]

  const [menu, setMenu] = useState(false)
  const menuRef = useRef<HTMLDivElement>(null)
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
  const balanceText = balances.isLoading ? null : `${formatToken(usdc ?? 0n, network.quote.decimals, 2)} USDC`

  return (
    <header className="sticky top-0 z-40 bg-white/30 pt-[env(safe-area-inset-top)] backdrop-blur-xl dark:bg-black/25">
      <div className="relative flex h-14 w-full items-center gap-2 px-3 sm:px-6 md:gap-3 lg:px-8">
        <button onClick={() => go(isConnected ? 'trade' : 'home')} aria-label={`${BRAND.name}, ${isConnected ? 'open Trade' : 'home'}`} className="flex min-h-[40px] shrink-0 items-center rounded-full pr-1">
          <Logo size={28} />
        </button>

        {/* The page links sit in the middle of the bar, like tabs on a pill. */}
        <nav className="hidden items-center gap-1 md:flex 2xl:absolute 2xl:left-1/2 2xl:-translate-x-1/2" aria-label="Pages">
          {nav.map((p) => {
            const active = s.page === p.id
            return (
              <button
                key={p.id}
                onClick={() => go(p.id)}
                aria-current={active ? 'page' : undefined}
                className={clsx('min-h-[36px] rounded-full px-3 text-sm font-semibold lg:px-4', active ? 'bg-panel text-ink shadow-card' : 'text-mute hover:bg-white/50 hover:text-ink dark:hover:bg-white/10')}
              >
                {p.label}
              </button>
            )
          })}
          <ResourcesMenu />
        </nav>

        <div className="ml-auto flex min-w-0 items-center gap-2">
          {isConnected && (
            <div className="num sensitive hidden h-9 items-center rounded-full bg-panel px-3.5 text-xs font-semibold shadow-card xl:flex" title="USDC balance (also your gas balance on Arc)">
              {balanceText ?? <Skeleton className="h-3 w-14" />}
            </div>
          )}

          {wrongChain && (
            <button onClick={() => switchChain({ chainId: network.chainId })} disabled={isPending} className="press h-9 whitespace-nowrap rounded-full bg-down px-3.5 text-xs font-semibold text-white">
              Switch network
            </button>
          )}

          <ConnectWalletButton className="h-10 px-4 text-xs md:h-9" />

          <div className="relative">
            <label className="sr-only" htmlFor="network">
              Network
            </label>
            <select
              id="network"
              value={s.networkKey}
              onChange={(e) => s.setNetworkKey(e.target.value as typeof s.networkKey)}
              className="h-10 cursor-pointer appearance-none rounded-full bg-panel py-0 pl-8 pr-8 md:h-9 text-xs font-semibold text-ink shadow-card hover:bg-raised"
            >
              {NETWORK_LIST.map((n) => (
                <option key={n.key} value={n.key}>
                  {n.isTestnet ? 'Testnet' : 'Mainnet'}
                </option>
              ))}
            </select>
            <span className={clsx('pointer-events-none absolute left-3.5 top-1/2 h-2.5 w-2.5 -translate-y-1/2 rounded-full', network.isTestnet ? 'bg-warn' : 'bg-up')} aria-hidden="true" />
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-mute" aria-hidden="true" />
          </div>

          <button aria-label="Switch between light and dark" onClick={s.toggleTheme} className={clsx(iconBtn, 'hidden lg:grid')}>
            {s.theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button
            aria-label="Open settings"
            aria-current={s.page === 'settings' ? 'page' : undefined}
            onClick={() => go('settings')}
            className={clsx(iconBtn, 'hidden lg:grid', s.page === 'settings' && 'bg-accent text-accent-ink hover:bg-accent')}
          >
            <SettingsIcon className="h-4 w-4" />
          </button>
          <button aria-label={menu ? 'Close menu' : 'Open menu'} aria-expanded={menu} aria-controls="mobile-menu" onClick={() => setMenu((v) => !v)} className={clsx(iconBtn, 'lg:hidden')}>
            {menu ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
          </button>
        </div>
      </div>

      {menu && (
        <>
          <div className="fixed inset-0 top-14 z-30 bg-black/30 lg:hidden" onClick={() => setMenu(false)} aria-hidden="true" />
          <div id="mobile-menu" ref={menuRef} className="absolute inset-x-3 top-full z-40 max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-[26px] bg-panel p-3 shadow-hard-lg lg:hidden">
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
        </>
      )}
    </header>
  )
}
