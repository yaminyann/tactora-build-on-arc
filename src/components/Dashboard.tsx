import { useEffect, useRef, useState } from 'react'
import { useAccount } from 'wagmi'
import { clsx } from 'clsx'
import { ArrowDownToLine, ArrowLeftRight, ArrowUpFromLine, BarChart3, Check, Coins, Copy, ExternalLink, Eye, EyeOff, LayoutDashboard, ListChecks } from 'lucide-react'
import type { Address } from 'viem'
import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { pagePath, parsePath, usePath } from '@/lib/route'
import type { NetworkConfig } from '@/trading/networks'
import { useHoldings } from '@/trading/holdings'
import { useSettings } from '@/trading/settings'
import { usePnlStats, type Range } from '@/trading/stats'
import { useTokenList } from '@/trading/tokens'
import { preferDirection } from '@/trading/cctp'
import { NetworkBanner } from './NetworkBanner'
import { useBridgeDrawer } from './BridgeDrawer'
import { Button, Panel } from './ui'
import { shortAddress } from './dashboard/bits'
import { Overview } from './dashboard/Overview'
import { Analytics } from './dashboard/Analytics'
import { Assets } from './dashboard/Assets'
import { Activity } from './dashboard/Activity'

/** The sections of the Dashboard; the first is `/dashboard`, the rest `/dashboard/<id>`. */
const SECTIONS = [
  { id: '', label: 'Overview', icon: LayoutDashboard },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'assets', label: 'Assets', icon: Coins },
  { id: 'activity', label: 'Activity', icon: ListChecks },
] as const

type SectionId = (typeof SECTIONS)[number]['id']

/** The account's own page: value, holdings, trading statistics and every order and fill, in four sections. */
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
  const section: SectionId = SECTIONS.find((s) => s.id === sub)?.id ?? ''
  const holdings = useHoldings(network)
  const tokens = useTokenList(network).tokens
  const [range, setRange] = useState<Range>(30)
  const title = SECTIONS.find((s) => s.id === section)!.label

  // A section opened from the side starts at its top.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) {
      first.current = false
      return
    }
    window.scrollTo({ top: 0 })
  }, [section])

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-3">
      <NetworkBanner network={network} compact />
      <div className="lg:flex lg:items-start lg:gap-5">
        <nav aria-label="Dashboard sections" className="mb-3 lg:sticky lg:top-[calc(var(--header-h)+env(safe-area-inset-top)+0.5rem)] lg:mb-0 lg:w-44 lg:shrink-0">
          <ul className="flex gap-1 overflow-x-auto rounded-full bg-panel/60 p-1 lg:flex-col lg:rounded-[22px] lg:p-2">
            {SECTIONS.map(({ id, label, icon: Icon }) => (
              <li key={id} className="flex-1 lg:flex-none">
                <a
                  href={pagePath('dashboard', id)}
                  aria-current={section === id ? 'page' : undefined}
                  className={clsx(
                    'flex min-h-[38px] items-center justify-center gap-2 whitespace-nowrap rounded-full px-3 text-[13px] font-semibold lg:justify-start lg:rounded-2xl',
                    section === id ? 'bg-accent text-accent-ink lg:bg-panel lg:text-ink lg:shadow-card dark:lg:bg-raised' : 'text-mute hover:text-ink lg:hover:bg-panel/60',
                  )}
                >
                  <Icon className="hidden h-4 w-4 shrink-0 sm:block" aria-hidden="true" />
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="min-w-0 flex-1 space-y-4">
          <Head title={title} />
          {section === '' && <Profile network={network} address={address} />}
          {section === '' && <Overview network={network} holdings={holdings} account={holdings.account} owner={address} tokens={tokens} range={range} onRange={setRange} />}
          {section === 'analytics' && <Analytics network={network} owner={address} tokens={tokens} range={range} onRange={setRange} />}
          {section === 'assets' && <Assets network={network} holdings={holdings} owner={address} />}
          {section === 'activity' && <Activity network={network} holdings={holdings} />}
        </div>
      </div>
    </div>
  )
}

/** The section's name, the switch that blurs balances, and the three things people come here to do. */
function Head({ title }: { title: string }) {
  const s = useSettings()
  const bridge = useBridgeDrawer()
  const withdraw = () => {
    preferDirection('out')
    s.setPage('bridge')
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <button type="button" onClick={() => s.set('privacy', !s.privacy)} aria-pressed={s.privacy} aria-label={s.privacy ? 'Show balances' : 'Hide balances'} title={s.privacy ? 'Show balances' : 'Hide balances'} className="press grid h-8 w-8 place-items-center rounded-full text-mute hover:bg-panel hover:text-ink">
          {s.privacy ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
      <div className="flex gap-2">
        <Button variant="primary" className="min-h-[38px] px-4 text-[13px]" onClick={() => bridge.open()}>
          <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
          Deposit
        </Button>
        <Button className="min-h-[38px] px-4 text-[13px]" onClick={withdraw}>
          <ArrowUpFromLine className="h-4 w-4" aria-hidden="true" />
          Withdraw
        </Button>
        <Button className="min-h-[38px] px-4 text-[13px]" onClick={() => s.setPage('trade')}>
          <ArrowLeftRight className="h-4 w-4" aria-hidden="true" />
          Swap
        </Button>
      </div>
    </div>
  )
}

/** Who the page is about: the address, the wallet it is, and how long it has traded here. */
function Profile({ network, address }: { network: NetworkConfig; address: Address }) {
  const { connector } = useAccount()
  const all = usePnlStats(network.chainId, address, 0)
  const [copied, setCopied] = useState(false)
  const since = all.data?.firstTradeAt
  const copy = () => {
    void navigator.clipboard?.writeText(address).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  const icon = 'grid h-7 w-7 place-items-center rounded-full text-mute hover:bg-raised hover:text-ink'
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[22px] bg-panel px-4 py-3 shadow-card">
      <span className="num grid h-10 w-10 shrink-0 place-items-center rounded-full bg-raised text-xs font-semibold uppercase" aria-hidden="true">
        {address.slice(2, 4)}
      </span>
      <div className="min-w-0">
        <div className="flex items-center gap-1">
          <span className="num text-sm font-semibold" title={address}>
            {shortAddress(address)}
          </span>
          <button type="button" onClick={copy} aria-label="Copy the address" title="Copy the address" className={icon}>
            {copied ? <Check className="h-3.5 w-3.5 text-up" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          </button>
          <a href={buildAddressExplorerUrl(network.chainId, address)} target="_blank" rel="noopener noreferrer" aria-label="Open on the explorer" title="Open on the explorer" className={icon}>
            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
        <div className="text-[11px] text-mute">
          {connector?.name ?? 'Wallet'} on {network.label}
        </div>
      </div>
      <dl className="flex w-full gap-6 border-t border-line pt-2 sm:ml-auto sm:w-auto sm:border-0 sm:pt-0 sm:text-right">
        <div>
          <dt className="text-[11px] text-mute">Trading since</dt>
          <dd className="num text-sm font-semibold">{all.isLoading ? '-' : since ? new Date(since * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'No trades yet'}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-mute">All-time trades</dt>
          <dd className="num text-sm font-semibold">{all.data ? all.data.tradeCount : '-'}</dd>
        </div>
      </dl>
    </div>
  )
}
