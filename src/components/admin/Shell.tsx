import { useCallback, useEffect, useRef, type ReactNode } from 'react'
import { Activity, ArrowDownToLine, BarChart3, Bot, Coins, Cpu, FileCode2, Fingerprint, KeyRound, LayoutDashboard, ListChecks, LogOut, Mic, ScrollText, Server, Users } from 'lucide-react'
import { clsx } from 'clsx'
import { NETWORKS, type NetworkConfig, type NetworkKey } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { useAdminGet, type OverviewDto } from '@/trading/adminApi'
import { shortAddr } from '@/trading/format'
import { Admin } from '../Admin'
import { SystemSection } from '../AdminSystem'
import { ApiKeys } from '../Platform'
import { AgentChatTab } from './AgentChat'
import { BridgeTab } from './Bridge'
import { LogsTab } from './Logs'
import { MarketsTab } from './Markets'
import { ModelsTab } from './Models'
import { OverviewTab } from './Overview'
import { navigate } from '@/lib/route'
import { subPath } from '@/lib/subpath'
import { ADMIN_TABS, adminPath, useAdminRoute, type AdminTab } from './route'
import { StatisticsTab } from './Statistics'
import { StrategiesTab } from './Strategies'
import { UsersTab } from './Users'
import { VoiceTab } from './Voice'
import { WalletsTab } from './Wallets'

const NAV: { group: string; items: { id: AdminTab; label: string; hint: string; icon: typeof Activity }[] }[] = [
  {
    group: 'Monitor',
    items: [
      { id: 'overview', label: 'Overview', hint: 'Is everything working, and a self-test', icon: LayoutDashboard },
      { id: 'logs', label: 'Logs and audit', hint: 'Server log, agent events, admin actions', icon: ScrollText },
    ],
  },
  {
    group: 'Business',
    items: [
      { id: 'users', label: 'Users', hint: 'Every wallet, with its orders, swaps, profit and agent use', icon: Users },
      { id: 'stats', label: 'Statistics', hint: 'Volume, revenue, orders, DCA and swaps', icon: BarChart3 },
      { id: 'strategies', label: 'Strategies', hint: 'Strategy Builder: states, templates, history and owners', icon: ListChecks },
      { id: 'bridge', label: 'Bridge', hint: 'Deposits, fees earned and the bridge receiver', icon: ArrowDownToLine },
      { id: 'wallets', label: 'Wallets', hint: 'Passkey and other wallets: connections, failures, gasless relayers', icon: Fingerprint },
      { id: 'markets', label: 'Coin data', hint: 'Listed coins, pools, data services and a live check', icon: Coins },
    ],
  },
  {
    group: 'Agent',
    items: [
      { id: 'agent', label: 'Agent and chat', hint: 'Conversations and model calls', icon: Bot },
      { id: 'models', label: 'Models', hint: 'Choose, test and cost the chat model', icon: Cpu },
      { id: 'voice', label: 'Voice', hint: 'Speech to text switch and test', icon: Mic },
    ],
  },
  {
    group: 'Operations',
    items: [
      { id: 'workers', label: 'Workers', hint: 'Keeper and indexer, restart and pause', icon: Server },
      { id: 'keys', label: 'API keys', hint: 'Model, speech and quote keys', icon: KeyRound },
      { id: 'contract', label: 'Contract', hint: 'Owner controls (wallet signs)', icon: FileCode2 },
    ],
  },
]
const ALL = NAV.flatMap((g) => g.items)

/** One status line in the top bar, from the same overview the first tab shows. A fixed width, so it never moves the bar when its text changes. */
function Health({ token, go }: { token: string; go: (t: AdminTab) => void }) {
  const q = useAdminGet<OverviewDto>(token, '/admin/overview', { refetchMs: 8_000 })
  const o = q.data
  const n = o?.health.problems.length ?? 0
  const errors = o?.health.problems.filter((p) => p.severity === 'error').length ?? 0
  return (
    <button
      onClick={() => go('overview')}
      className={clsx('press inline-flex min-h-[34px] w-[104px] items-center justify-center gap-2 rounded-full px-2 text-xs font-semibold sm:w-[148px] sm:px-3', !o ? 'bg-raised text-mute' : n === 0 ? 'bg-up/15 text-up' : errors ? 'bg-down/15 text-down' : 'bg-warn/20 text-warn')}
    >
      <span className={clsx('h-2 w-2 shrink-0 rounded-full', !o ? 'bg-mute' : n === 0 ? 'bg-up' : errors ? 'bg-down' : 'bg-warn')} aria-hidden="true" />
      <span className="truncate">{!o ? 'Checking...' : n === 0 ? 'All working' : `${n} ${n === 1 ? 'problem' : 'problems'}`}</span>
    </button>
  )
}

function NetworkSwitch({ value, onChange }: { value: NetworkKey; onChange: (k: NetworkKey) => void }) {
  const keys = Object.keys(NETWORKS) as NetworkKey[]
  return (
    <div role="group" aria-label="Network" className="inline-flex rounded-full bg-raised p-0.5">
      {keys.map((k) => (
        <button
          key={k}
          onClick={() => onChange(k)}
          aria-pressed={value === k}
          className={clsx('press min-h-[30px] rounded-full px-2 text-xs font-semibold sm:px-3', value === k ? 'bg-accent text-accent-ink' : 'text-mute hover:text-ink')}
        >
          {k === 'arc' ? 'Mainnet' : 'Testnet'}
        </button>
      ))}
    </div>
  )
}

/**
 * The management dashboard as a full page of its own: a thin top bar (status, network, sign out), a navigation column and one screen at a time.
 * The page itself never scrolls; the navigation and the screen scroll on their own, with a reserved scrollbar gutter, so nothing jumps when a list
 * gets longer. Every screen has its own address (/admin/users, /admin/stats, /admin/users/0x...).
 * Every number on it comes from the backend as it is now; nothing is cached on the page beyond a few seconds.
 */
export function AdminDashboard({ network, token, address, onSignOut }: { network: NetworkConfig; token: string; address: string; onSignOut: () => void }) {
  const { setNetworkKey } = useSettings()
  const { route, go } = useAdminRoute()
  const tab = route.tab
  const scroller = useRef<HTMLDivElement>(null)
  const current = ALL.find((i) => i.id === tab) ?? ALL[0]
  const goKeys = useCallback(() => go('keys'), [go])
  const goTab = useCallback((t: string) => go((ADMIN_TABS as readonly string[]).includes(t) ? (t as AdminTab) : 'overview'), [go])

  // A new screen starts at the top, and a bare /admin gets its full address.
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 })
    if (subPath()[0]?.toLowerCase() !== tab) navigate(adminPath(tab, route.arg), { replace: true })
  }, [tab, route.arg])

  let body: ReactNode
  switch (tab) {
    case 'overview':
      body = <OverviewTab token={token} network={network.key} go={goTab} />
      break
    case 'users':
      body = <UsersTab token={token} network={network} address={route.arg} />
      break
    case 'stats':
      body = <StatisticsTab token={token} network={network.key} />
      break
    case 'strategies':
      body = <StrategiesTab key={network.key} token={token} network={network} />
      break
    case 'bridge':
      body = <BridgeTab token={token} network={network.key} go={go} />
      break
    case 'wallets':
      body = <WalletsTab token={token} />
      break
    case 'markets':
      body = <MarketsTab token={token} />
      break
    case 'agent':
      body = <AgentChatTab token={token} />
      break
    case 'models':
      body = <ModelsTab token={token} goKeys={goKeys} />
      break
    case 'voice':
      body = <VoiceTab token={token} goKeys={goKeys} />
      break
    case 'logs':
      body = <LogsTab token={token} />
      break
    case 'workers':
      body = <SystemSection network={network} token={token} />
      break
    case 'keys':
      body = <ApiKeys token={token} />
      break
    case 'contract':
      body = <Admin network={network} />
      break
  }

  return (
    <div className="fixed inset-0 flex flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-white/50 bg-panel/60 px-3 backdrop-blur dark:border-white/10 sm:gap-3 sm:px-5">
        <a href="/trade" className="press flex min-h-[36px] items-center gap-2 rounded-full pr-2" title="Back to the app">
          <img src="/tactora-mark.png" alt="" className="h-7 w-7 shrink-0 rounded-lg" />
          <span className="hidden text-sm font-semibold sm:inline">Tactora Admin</span>
        </a>
        <div className="ml-auto flex items-center gap-2">
          <Health token={token} go={go} />
          <NetworkSwitch value={network.key} onChange={setNetworkKey} />
          <span className="num hidden text-xs font-semibold text-mute md:inline">{shortAddr(address)}</span>
          <a href="/trade" className="press hidden min-h-[34px] items-center rounded-full border border-line bg-panel px-3 text-xs font-semibold sm:inline-flex">
            Open app
          </a>
          <button onClick={onSignOut} className="press inline-flex min-h-[34px] items-center gap-1.5 rounded-full border border-line bg-panel px-3 text-xs font-semibold" title="Sign out of the admin">
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <nav aria-label="Admin sections" className="shrink-0 border-b border-white/50 bg-panel/40 dark:border-white/10 lg:w-[208px] lg:overflow-y-auto lg:border-b-0 lg:border-r lg:py-3">
          <div className="thin-scroll flex gap-1 overflow-x-auto px-2 py-2 lg:block lg:space-y-3 lg:overflow-visible lg:px-3 lg:py-0">
            {NAV.map((g) => (
              <div key={g.group} className="flex gap-1 lg:block lg:space-y-0.5">
                <div className="hidden px-2.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wide text-mute lg:block">{g.group}</div>
                {g.items.map((i) => {
                  const Icon = i.icon
                  const active = tab === i.id
                  return (
                    <a
                      key={i.id}
                      href={adminPath(i.id)}
                      aria-current={active ? 'page' : undefined}
                      title={i.hint}
                      className={clsx('press flex min-h-[38px] shrink-0 items-center gap-2 whitespace-nowrap rounded-full px-3 text-[13px] font-semibold lg:w-full', active ? 'bg-accent text-accent-ink' : 'text-mute hover:bg-panel/70 hover:text-ink')}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {i.label}
                    </a>
                  )
                })}
              </div>
            ))}
          </div>
        </nav>

        <div ref={scroller} className="min-h-0 min-w-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
          <main id="main" className="mx-auto w-full max-w-[1400px] space-y-3 px-3 pb-8 pt-3 sm:px-5 sm:pt-4">
            <div className="min-h-[44px]">
              <h1 className="text-xl font-semibold sm:text-2xl">{route.arg ? 'User' : current.label}</h1>
              <p className="truncate text-xs text-mute">{route.arg ? 'One wallet: its trades, profit and loss, and agent use' : current.hint}</p>
            </div>
            {body}
          </main>
        </div>
      </div>
    </div>
  )
}
