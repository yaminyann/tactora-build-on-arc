import { useCallback, useState, type ReactNode } from 'react'
import { Activity, Bot, Cpu, FileCode2, KeyRound, LayoutDashboard, LogOut, Mic, ScrollText, Server, Wallet } from 'lucide-react'
import { clsx } from 'clsx'
import type { NetworkConfig } from '@/trading/networks'
import { useAdminGet, type OverviewDto } from '@/trading/adminApi'
import { shortAddr } from '@/trading/format'
import { Admin } from '../Admin'
import { SystemSection } from '../AdminSystem'
import { ApiKeys, PlatformDashboard } from '../Platform'
import { Button } from '../ui'
import { AgentChatTab } from './AgentChat'
import { LogsTab } from './Logs'
import { ModelsTab } from './Models'
import { OverviewTab } from './Overview'
import { VoiceTab } from './Voice'

type Tab = 'overview' | 'agent' | 'models' | 'voice' | 'logs' | 'workers' | 'platform' | 'keys' | 'contract'

const NAV: { group: string; items: { id: Tab; label: string; hint: string; icon: typeof Activity }[] }[] = [
  {
    group: 'Monitor',
    items: [
      { id: 'overview', label: 'Overview', hint: 'Is everything working, and a self-test', icon: LayoutDashboard },
      { id: 'logs', label: 'Logs and audit', hint: 'Server log, agent events, admin actions', icon: ScrollText },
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
      { id: 'platform', label: 'Platform', hint: 'Volume, revenue, users', icon: Wallet },
      { id: 'keys', label: 'API keys', hint: 'Model, speech and quote keys', icon: KeyRound },
      { id: 'contract', label: 'Contract', hint: 'Owner controls (wallet signs)', icon: FileCode2 },
    ],
  },
]
const ALL = NAV.flatMap((g) => g.items)
const KEY = 'tactora-admin-tab'

function readTab(): Tab {
  try {
    const t = sessionStorage.getItem(KEY)
    return ALL.some((i) => i.id === t) ? (t as Tab) : 'overview'
  } catch {
    return 'overview'
  }
}

/** One status line at the top of every tab, from the same overview the first tab shows. */
function Health({ token, go }: { token: string; go: (t: Tab) => void }) {
  const q = useAdminGet<OverviewDto>(token, '/admin/overview', { refetchMs: 8_000 })
  const o = q.data
  if (!o) return <span className="rounded-full bg-raised px-3 py-1.5 text-xs font-semibold text-mute">Checking...</span>
  const n = o.health.problems.length
  const errors = o.health.problems.filter((p) => p.severity === 'error').length
  return (
    <button onClick={() => go('overview')} className={clsx('press inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-semibold', n === 0 ? 'bg-up/15 text-up' : errors ? 'bg-down/15 text-down' : 'bg-warn/20 text-warn')}>
      <span className={clsx('h-2 w-2 rounded-full', n === 0 ? 'bg-up' : errors ? 'bg-down' : 'bg-warn')} aria-hidden="true" />
      {n === 0 ? 'All systems working' : `${n} ${n === 1 ? 'problem' : 'problems'}`}
    </button>
  )
}

/**
 * The management dashboard: a navigation column (a scrolling row of pills on a phone), a status line, and one tab at a time.
 * Every number on it comes from the backend as it is now; nothing is cached on the page beyond a few seconds.
 */
export function AdminDashboard({ network, token, address, onSignOut }: { network: NetworkConfig; token: string; address: string; onSignOut: () => void }) {
  const [tab, setTabState] = useState<Tab>(readTab)
  const setTab = useCallback((t: Tab) => {
    setTabState(t)
    try {
      sessionStorage.setItem(KEY, t)
    } catch {
      /* the choice is only a convenience */
    }
    window.scrollTo({ top: 0 })
  }, [])
  const current = ALL.find((i) => i.id === tab) ?? ALL[0]
  const goKeys = useCallback(() => setTab('keys'), [setTab])
  const go = useCallback((t: string) => setTab(ALL.some((i) => i.id === t) ? (t as Tab) : 'overview'), [setTab])

  let body: ReactNode
  switch (tab) {
    case 'overview':
      body = <OverviewTab token={token} go={go} />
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
    case 'platform':
      body = <PlatformDashboard token={token} network={network.key} embedded />
      break
    case 'keys':
      body = <ApiKeys token={token} />
      break
    case 'contract':
      body = <Admin network={network} />
      break
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[236px_minmax(0,1fr)]">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <nav aria-label="Admin sections" className="glass rounded-[24px] p-2 lg:p-3">
          <div className="thin-scroll flex gap-1 overflow-x-auto lg:block lg:space-y-4 lg:overflow-visible">
            {NAV.map((g) => (
              <div key={g.group} className="flex gap-1 lg:block lg:space-y-1">
                <div className="hidden px-3 pb-0.5 pt-1 text-[11px] font-semibold uppercase tracking-wide text-mute lg:block">{g.group}</div>
                {g.items.map((i) => {
                  const Icon = i.icon
                  const active = tab === i.id
                  return (
                    <button
                      key={i.id}
                      onClick={() => setTab(i.id)}
                      aria-current={active ? 'page' : undefined}
                      title={i.hint}
                      className={clsx('press flex min-h-[42px] shrink-0 items-center gap-2.5 whitespace-nowrap rounded-full px-3.5 text-sm font-semibold lg:w-full', active ? 'bg-accent text-accent-ink' : 'text-mute hover:bg-panel/70 hover:text-ink')}
                    >
                      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                      {i.label}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          <div className="mt-3 hidden border-t border-white/50 px-3 pt-3 dark:border-white/10 lg:block">
            <div className="text-[11px] text-mute">Signed in as</div>
            <div className="num text-sm font-semibold">{shortAddr(address)}</div>
            <div className="mt-0.5 text-[11px] text-mute">{network.label}</div>
            <Button variant="ghost" className="mt-2 min-h-[38px] w-full text-xs" onClick={onSignOut}>
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" /> Sign out
            </Button>
          </div>
        </nav>
      </aside>

      <div className="min-w-0 space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold sm:text-3xl">{current.label}</h1>
            <p className="text-xs text-mute">{current.hint}</p>
          </div>
          <div className="flex items-center gap-2">
            <Health token={token} go={setTab} />
            <Button variant="ghost" className="min-h-[36px] px-3 text-xs lg:hidden" onClick={onSignOut}>
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" /> Sign out
            </Button>
          </div>
        </header>
        {body}
      </div>
    </div>
  )
}
