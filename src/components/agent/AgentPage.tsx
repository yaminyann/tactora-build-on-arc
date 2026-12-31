/**
 * The Agent page: a menu on the left (chat, strategies, permission, commands) and one clean view beside it. On a phone the menu
 * is a tab row with an options sheet.
 */
import type { ReactNode } from 'react'
import { History, MessageSquare, SlidersHorizontal, Sparkles, SquarePen, TerminalSquare, type LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'
import { canEdit, duplicate } from '@/trading/agent/strategyStore'
import { ErrorBoundary } from '../ErrorBoundary'
import { StrategyHistory } from '../StrategyHistory'
import { StrategyStudio } from '../StrategyStudio'
import { Composer } from './Composer'
import { Conversation } from './Conversation'
import { PermissionRow, SAFETY, Toggles } from './options'
import type { AgentSession, AgentView } from './useAgentSession'

const VIEWS: { id: AgentView; label: string; short: string; icon: LucideIcon }[] = [
  { id: 'chat', label: 'Chat', short: 'Chat', icon: MessageSquare },
  { id: 'builder', label: 'Strategy Builder', short: 'Builder', icon: Sparkles },
  { id: 'history', label: 'Strategy History', short: 'History', icon: History },
]

function MenuItem({ icon: Icon, label, active, count, onClick, view }: { icon: LucideIcon; label: string; active?: boolean; count?: number; onClick: () => void; view?: AgentView }) {
  return (
    <button type="button" onClick={onClick} aria-current={active ? 'page' : undefined} data-view={view} className={clsx('press flex min-h-[38px] w-full items-center gap-2.5 rounded-2xl px-2.5 text-left text-[13px] font-semibold', active ? 'bg-panel text-ink shadow-card' : 'text-mute hover:bg-panel/70 hover:text-ink')}>
      <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="num rounded-full bg-raised px-1.5 text-[11px] text-mute">{count}</span> : null}
    </button>
  )
}

function SideMenu({ a }: { a: AgentSession }) {
  return (
    <aside className="glass thin-scroll hidden min-h-0 flex-col overflow-y-auto rounded-[28px] p-3 lg:flex" aria-label="Agent menu">
      <div className="flex items-center gap-2.5 px-1.5 pb-3 pt-0.5">
        <span className="grid h-9 w-9 shrink-0 place-items-center rounded-2xl bg-panel shadow-card">
          <img src="/tactora-mark-128.webp" alt="" aria-hidden="true" className="h-5 w-auto" />
        </span>
        <span className="text-lg font-semibold">Agent</span>
      </div>
      <button type="button" onClick={a.newChat} disabled={!a.canNewChat} className="press flex h-10 shrink-0 items-center justify-center gap-2 rounded-full bg-accent text-[13px] font-semibold text-accent-ink hover:brightness-110 disabled:opacity-40">
        <SquarePen className="h-4 w-4" aria-hidden="true" /> New chat
      </button>
      <nav className="mt-3 space-y-0.5" aria-label="Agent sections">
        {VIEWS.map((v) => (
          <MenuItem key={v.id} view={v.id} icon={v.icon} label={v.label} active={a.view === v.id} count={v.id === 'history' ? a.strat.items.length : undefined} onClick={() => a.setView(v.id)} />
        ))}
      </nav>
      <div className="mx-2.5 my-3 h-px shrink-0 bg-line" />
      <PermissionRow a={a} />
      <MenuItem icon={TerminalSquare} label="Commands" onClick={() => a.setSheet('commands')} />
      <div className="mt-auto px-2.5 pt-3">
        <Toggles a={a} />
        <p className="pt-2 text-[11px] leading-relaxed text-mute">{SAFETY}</p>
      </div>
    </aside>
  )
}

/** Small screens: the three views as tabs, with New chat and the options beside them. */
function TopTabs({ a }: { a: AgentSession }) {
  const round = 'press grid h-10 w-10 shrink-0 place-items-center rounded-full bg-panel text-ink shadow-card disabled:opacity-40'
  return (
    <div className="flex shrink-0 items-center gap-1.5 lg:hidden">
      <div className="flex min-w-0 flex-1 gap-1 rounded-full bg-raised/80 p-1" role="tablist" aria-label="Agent sections">
        {VIEWS.map((v) => (
          <button key={v.id} type="button" role="tab" aria-selected={a.view === v.id} aria-label={v.label} data-view={v.id} onClick={() => a.setView(v.id)} className={clsx('min-h-[32px] flex-1 rounded-full px-2 text-xs font-semibold', a.view === v.id ? 'bg-accent text-accent-ink' : 'text-ink')}>
            {v.short}
          </button>
        ))}
      </div>
      <button type="button" aria-label="New chat" title="New chat" onClick={a.newChat} disabled={!a.canNewChat} className={round}>
        <SquarePen className="h-4 w-4" aria-hidden="true" />
      </button>
      <button type="button" aria-label="Agent options" title="Agent options" onClick={() => a.setSheet('options')} className={round}>
        <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  )
}

const Fill = ({ children }: { children: ReactNode }) => <div className="flex min-h-0 min-w-0 flex-1 flex-col [&>*]:min-h-0 [&>*]:flex-1">{children}</div>

export function AgentPage({ a }: { a: AgentSession }) {
  const { network, strat } = a
  return (
    <div className="flex h-[calc(100dvh-11rem)] min-h-[480px] w-full flex-col gap-2 md:h-[calc(100dvh-var(--header-h)-env(safe-area-inset-top)-2rem)] lg:grid lg:grid-cols-[248px_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)] lg:gap-3">
      <SideMenu a={a} />
      <TopTabs a={a} />
      <Fill>
        {a.view === 'builder' ? (
          <ErrorBoundary widget="The Strategy Builder" resetKey={a.view}>
            <StrategyStudio network={network} env={a.stratEnv} items={strat.items} draft={a.draft} setDraft={a.setDraft} store={strat.store} runner={a.runner} nl={a.nlCtx} onFix={a.onFix} onShowChat={() => a.setView('chat')} />
          </ErrorBoundary>
        ) : a.view === 'history' ? (
          <ErrorBoundary widget="Strategy History" resetKey={a.view}>
            <StrategyHistory network={network} items={strat.items} chain={a.stratEnv.chain} store={strat.store} sync={strat.sync} signedIn={a.chat.mode === 'cloud'} canStore={Boolean(a.chat.address)} onSignIn={() => void a.chat.signIn()} onOpen={(st) => a.openInBuilder(canEdit(st) ? st : duplicate(st))} />
          </ErrorBoundary>
        ) : (
          <section className="glass flex min-w-0 flex-col overflow-hidden rounded-[28px]" aria-label="Agent chat">
            <h1 className="sr-only">Agent</h1>
            <Conversation a={a} variant="page" />
            <Composer a={a} variant="page" />
          </section>
        )}
      </Fill>
    </div>
  )
}
