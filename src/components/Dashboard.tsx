import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import { useAccount } from 'wagmi'
import { clsx } from 'clsx'
import { ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, BarChart3, Coins, Eye, EyeOff, Fuel, History, LayoutDashboard, ListChecks, Repeat } from 'lucide-react'
import type { Address } from 'viem'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { pagePath, parsePath, usePath } from '@/lib/route'
import type { NetworkConfig } from '@/trading/networks'
import { useHoldings } from '@/trading/holdings'
import { pickMarketForTrade } from '@/trading/markets'
import { useSettings } from '@/trading/settings'
import type { Range } from '@/trading/stats'
import { useTokenList } from '@/trading/tokens'
import { preferDirection } from '@/trading/cctp'
import { NetworkBanner } from './NetworkBanner'
import { MarketTradeTicker } from './MarketTradeTicker'
import { useBridgeDrawer } from './BridgeDrawer'
import { Panel } from './ui'
import { RangeTabs } from './dashboard/bits'
import { Overview } from './dashboard/Overview'
import { Analytics } from './dashboard/Analytics'
import { Assets } from './dashboard/Assets'
import { Activity } from './dashboard/Activity'
import { Fees } from './dashboard/Fees'

/** The pages of the Dashboard, in the side menu's two groups. The first is `/dashboard`, the rest `/dashboard/<id>`. */
const GROUPS = [
  [
    { id: '', label: 'Overview', icon: LayoutDashboard },
    { id: 'analytics', label: 'Analytics', icon: BarChart3 },
    { id: 'assets', label: 'Assets', icon: Coins },
  ],
  [
    { id: 'orders', label: 'Orders', icon: ListChecks },
    { id: 'trades', label: 'Trade history', icon: History },
    { id: 'dca', label: 'DCA plans', icon: Repeat },
    { id: 'fees', label: 'Fees and gas', icon: Fuel },
  ],
] as const

const SECTIONS = GROUPS.flat()
type SectionId = (typeof SECTIONS)[number]['id']

/** Addresses used before, which still open. */
const ALIAS: Record<string, SectionId> = { activity: 'orders' }

/** The account's own page: value, holdings, trading statistics and every order and fill. */
export function Dashboard({ network }: { network: NetworkConfig }) {
  const { address, isConnected } = useAccount()

  if (!isConnected || !address) {
    return (
      <div className="space-y-4">
        <NetworkBanner network={network} />
        <Panel glass className="mx-auto max-w-xl p-8 text-center sm:p-12">
          <h1 className="text-3xl font-semibold">Your dashboard</h1>
          <p className="mx-auto mt-2 max-w-sm text-sm text-mute">Connect a wallet to see your balances, trading statistics, orders and history on {network.label}.</p>
          <ConnectWalletButton className="mt-5 min-h-[48px] px-6 text-sm" />
        </Panel>
      </div>
    )
  }
  return <Account network={network} address={address} />
}

function Account({ network, address }: { network: NetworkConfig; address: Address }) {
  const sub = parsePath(usePath()).sub[0] ?? ''
  const section: SectionId = ALIAS[sub] ?? SECTIONS.find((s) => s.id === sub)?.id ?? ''
  const holdings = useHoldings(network)
  const tokens = useTokenList(network).tokens
  const { setPage } = useSettings()
  const [range, setRange] = useState<Range>(30)
  const title = SECTIONS.find((s) => s.id === section)!.label

  // A page opened from the side starts at its top.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    window.scrollTo({ top: 0 })
  }, [section])

  return (
    <div className="lg:flex">
      <SideNav section={section} />
      {/* The bottom padding keeps the last card clear of the price strip. */}
      <div className="flex min-w-0 flex-1 flex-col gap-3 lg:min-h-[calc(100dvh-var(--header-h)-env(safe-area-inset-top))] lg:px-4 lg:pb-14 lg:pt-3">
        <NetworkBanner network={network} compact />
        <Head title={title}>{(section === 'analytics' || section === 'fees') && <RangeTabs value={range} onChange={setRange} />}</Head>
        {section === '' && <Overview network={network} holdings={holdings} owner={address} tokens={tokens} range={range} onRange={setRange} />}
        {section === 'analytics' && <Analytics network={network} owner={address} tokens={tokens} range={range} />}
        {section === 'assets' && <Assets network={network} holdings={holdings} owner={address} />}
        {(section === 'orders' || section === 'trades' || section === 'dca') && <Activity network={network} holdings={holdings} owner={address} view={section} />}
        {section === 'fees' && <Fees network={network} owner={address} range={range} />}
      </div>
      {/* Live prices along the bottom edge, as on Markets: pressing a coin opens it on Trade. */}
      <MarketTradeTicker
        selected={undefined}
        onSelect={(token) => {
          pickMarketForTrade(token)
          setPage('trade')
        }}
      />
    </div>
  )
}

/** The side menu: a column against the left edge from lg, a row of pills that scrolls sideways below it. */
function SideNav({ section }: { section: SectionId }) {
  const active = useRef<HTMLAnchorElement>(null)
  // On a narrow screen the chosen pill is brought into view.
  useEffect(() => {
    const pill = active.current
    const row = pill?.closest('ul')
    if (pill && row) row.scrollLeft += pill.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - pill.offsetWidth) / 2
  }, [section])
  return (
    <nav aria-label="Dashboard sections" className="mb-3 lg:sticky lg:top-[calc(var(--header-h)+env(safe-area-inset-top))] lg:mb-0 lg:h-[calc(100dvh-var(--header-h)-env(safe-area-inset-top))] lg:w-52 lg:shrink-0 lg:self-start lg:overflow-y-auto lg:border-r lg:border-line lg:bg-panel/70 lg:backdrop-blur-xl">
      <ul className="flex gap-1 overflow-x-auto rounded-full bg-panel/60 p-1 [scrollbar-width:none] lg:flex-col lg:gap-0.5 lg:rounded-none lg:bg-transparent lg:p-3 [&::-webkit-scrollbar]:hidden">
        {GROUPS.map((group, g) => (
          <Fragment key={g}>
            {g > 0 && <li aria-hidden="true" className="hidden border-t border-line lg:mx-1 lg:my-2 lg:block" />}
            {group.map(({ id, label, icon: Icon }) => (
              <li key={id} className="flex-1 lg:flex-none">
                <a
                  ref={section === id ? active : undefined}
                  href={pagePath('dashboard', id)}
                  aria-current={section === id ? 'page' : undefined}
                  className={clsx(
                    'flex min-h-[36px] items-center justify-center gap-2.5 whitespace-nowrap rounded-full px-3 text-[13px] font-semibold lg:justify-start lg:rounded-lg',
                    section === id ? 'bg-accent text-accent-ink lg:bg-raised lg:text-ink' : 'text-mute hover:text-ink lg:hover:bg-raised/60',
                  )}
                >
                  <Icon className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" />
                  {label}
                </a>
              </li>
            ))}
          </Fragment>
        ))}
      </ul>
    </nav>
  )
}

/** The page's name, the switch that blurs balances, and the three things people come here to do. */
function Head({ title, children }: { title: string; children?: ReactNode }) {
  const s = useSettings()
  const bridge = useBridgeDrawer()
  const withdraw = () => {
    preferDirection('out')
    s.setPage('bridge')
  }
  const action = 'press inline-flex min-h-[34px] items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold'
  const quiet = clsx(action, 'border border-line bg-panel shadow-card hover:bg-raised')
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-1.5">
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        <button type="button" onClick={() => s.set('privacy', !s.privacy)} aria-pressed={s.privacy} aria-label={s.privacy ? 'Show balances' : 'Hide balances'} title={s.privacy ? 'Show balances' : 'Hide balances'} className="press grid h-8 w-8 place-items-center rounded-full text-mute hover:bg-panel hover:text-ink">
          {s.privacy ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <button type="button" className={clsx(action, 'bg-accent text-accent-ink hover:opacity-90')} onClick={() => bridge.open()}>
          <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
          Deposit
        </button>
        <button type="button" className={quiet} onClick={withdraw}>
          <ArrowUpFromLine className="h-4 w-4" aria-hidden="true" />
          Withdraw
        </button>
        <button type="button" className={quiet} onClick={() => s.setPage('trade')}>
          <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
          Swap
        </button>
      </div>
    </div>
  )
}
