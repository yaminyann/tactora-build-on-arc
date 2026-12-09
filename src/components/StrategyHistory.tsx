import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { clsx } from 'clsx'
import { ChevronDown, Cloud, CloudOff, History as HistoryIcon, Loader2, Pencil } from 'lucide-react'
import type { NetworkConfig } from '@/trading/networks'
import { describeEntry, type Strategy, type StrategyStatus } from '@/trading/agent/strategy'
import { canEdit, progressOf, type ChainView, type LogsView, type StrategyStore } from '@/trading/agent/strategyStore'
import type { SyncState } from '@/trading/agent/strategySync'
import { Badge } from './ui'
import { Pager } from './Pager'
import { StatusBadge } from './StrategyStudio'

/** Strategies per page. Small enough to read without scrolling far, large enough that most people have one page. */
export const HISTORY_PAGE = 6

export type HistoryFilter = 'all' | StrategyStatus

export const FILTERS: { id: HistoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'active', label: 'Active' },
  { id: 'paused', label: 'Paused' },
  { id: 'draft', label: 'Draft' },
  { id: 'completed', label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
]

/** A strategy waiting for a signature counts as a draft in the filter, as it does in the list. */
const bucket = (s: Strategy): StrategyStatus => (s.status === 'pending' ? 'draft' : s.status)

export function countByStatus(items: Strategy[]): Record<HistoryFilter, number> {
  const out: Record<HistoryFilter, number> = { all: items.length, active: 0, paused: 0, draft: 0, pending: 0, completed: 0, cancelled: 0 }
  for (const s of items) out[bucket(s)] += 1
  return out
}

/** The filtered, newest-first slice for one page, and the page actually shown (a page past the end is clamped, not empty). */
export function pageOf(items: Strategy[], filter: HistoryFilter, page: number, perPage = HISTORY_PAGE) {
  const filtered = (filter === 'all' ? items : items.filter((s) => bucket(s) === filter)).slice().sort((a, b) => b.updatedAt - a.updatedAt)
  const pages = Math.max(1, Math.ceil(filtered.length / perPage))
  const shown = Math.min(pages, Math.max(1, page))
  return { rows: filtered.slice((shown - 1) * perPage, shown * perPage), page: shown, pages, total: filtered.length }
}

const when = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function SyncNote({ sync, signedIn, onSignIn, canStore }: { sync: SyncState; signedIn: boolean; onSignIn: () => void; canStore: boolean }) {
  if (!signedIn) {
    return (
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-mute" role="status" data-sync="off">
        <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
        {canStore ? 'Kept on this device only.' : 'Connect a wallet to save your strategies to your account.'}
        {canStore && (
          <button onClick={onSignIn} className="min-h-[32px] font-semibold text-ink underline underline-offset-2">
            Sign in to save them to your account
          </button>
        )}
      </p>
    )
  }
  const text = { off: 'Kept on this device only (this backend has no database).', syncing: 'Saving to your account...', synced: 'Saved to your account.', offline: 'The account service is not reachable. Your changes are kept and sent when it is back.' }[sync]
  return (
    <p className="flex items-center gap-1.5 text-xs text-mute" role="status" data-sync={sync}>
      {sync === 'syncing' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : sync === 'synced' ? <Cloud className="h-3.5 w-3.5 text-up" aria-hidden="true" /> : <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />}
      {text}
    </p>
  )
}

const KIND_LABEL: Record<string, string> = {
  created: 'Created',
  saved: 'Saved',
  activation_requested: 'Activation requested',
  activated: 'Activated',
  activation_failed: 'Not activated',
  paused: 'Paused',
  resumed: 'Resumed',
  cancelled: 'Cancelled',
  completed: 'Completed',
  order_linked: 'On chain',
  execution: 'Execution',
  error: 'Problem',
  note: 'Note',
}

/** One strategy's activity: what happened and when, a page at a time. Lines come from the account when signed in, else from this browser. */
function ActivityLog({ store, id, refreshKey }: { store: StrategyStore; id: string; refreshKey: number }) {
  const [page, setPage] = useState(1)
  const [loaded, setLoaded] = useState<{ key: string; view: LogsView } | null>(null)
  const key = `${id}:${page}:${refreshKey}`
  useEffect(() => {
    let live = true
    void store.loadLogs(id, page, 6).then((v) => live && setLoaded({ key, view: v }))
    return () => {
      live = false
    }
  }, [store, id, page, key])
  const view = loaded?.view ?? null
  const busy = loaded?.key !== key
  if (!view) return <p className="px-1 py-2 text-xs text-mute">Loading the activity...</p>
  return (
    <div data-activity={id}>
      {view.logs.length === 0 ? (
        <p className="px-1 py-2 text-xs text-mute">No activity yet.</p>
      ) : (
        <ol className="space-y-1.5">
          {view.logs.map((l) => (
            <li key={l.id} className="rounded-xl bg-raised px-3 py-2 text-xs" data-log-kind={l.kind}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{KIND_LABEL[l.kind] ?? l.kind}</span>
                <span className="num text-[11px] text-mute">{when(l.createdAt)}</span>
              </div>
              <p className="mt-0.5 break-words text-mute">{l.message}</p>
            </li>
          ))}
        </ol>
      )}
      <Pager page={view.page} pages={view.pages} total={view.total} onPage={setPage} busy={busy} className="mt-1 flex items-center justify-between gap-2 px-1 py-1 text-xs text-mute" />
      <p className="px-1 pt-1 text-[11px] text-mute">{view.source === 'account' ? 'From your account.' : 'From this device.'}</p>
    </div>
  )
}

export interface HistoryProps {
  network: NetworkConfig
  items: Strategy[]
  chain: ChainView
  store: StrategyStore
  sync: SyncState
  signedIn: boolean
  canStore: boolean
  onSignIn: () => void
  onOpen: (s: Strategy) => void
  toggle: ReactNode
  /** Phones: leave room for the bottom bar. */
  className?: string
}

export function StrategyHistory({ network, items, chain, store, sync, signedIn, canStore, onSignIn, onOpen, toggle, className }: HistoryProps) {
  const [filter, setFilter] = useState<HistoryFilter>('all')
  const [page, setPage] = useState(1)
  const [open, setOpen] = useState<string | null>(null)
  const counts = useMemo(() => countByStatus(items), [items])
  const view = useMemo(() => pageOf(items, filter, page), [items, filter, page])

  return (
    <section className={clsx('glass flex min-h-0 min-w-0 flex-col overflow-hidden rounded-[28px]', className)} aria-label="Strategy History">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-white/50 px-4 py-3 dark:border-white/10 sm:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl bg-panel shadow-card">
            <HistoryIcon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h1 className="text-xl font-semibold leading-tight sm:text-2xl">Strategy History</h1>
            <p className="truncate text-xs text-mute">Every strategy on {network.label}, what it did and when.</p>
          </div>
        </div>
        <Badge tone="mute">{counts.all} saved</Badge>
      </header>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/50 px-4 py-2 dark:border-white/10 sm:px-5">{toggle}</div>

      <div className="flex shrink-0 flex-col gap-2 border-b border-white/50 px-4 py-2.5 dark:border-white/10 sm:px-5">
        <SyncNote sync={sync} signedIn={signedIn} onSignIn={onSignIn} canStore={canStore} />
        <div className="thin-scroll -mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5" role="tablist" aria-label="Filter by status">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              role="tab"
              aria-selected={filter === f.id}
              data-filter={f.id}
              onClick={() => {
                setFilter(f.id)
                setPage(1)
                setOpen(null)
              }}
              className={clsx('press inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full px-3 text-xs font-semibold', filter === f.id ? 'bg-accent text-accent-ink' : 'bg-raised/80 text-ink hover:bg-raised')}
            >
              {f.label}
              <span className={clsx('num rounded-full px-1.5 py-0.5 text-[10px]', filter === f.id ? 'bg-white/20' : 'bg-panel')}>{counts[f.id]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="thin-scroll min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-5" data-strategy-history>
        {view.total === 0 ? (
          <p className="rounded-2xl bg-raised px-4 py-8 text-center text-sm text-mute" data-empty>
            {items.length === 0 ? 'No strategies yet. Build one in the Strategy Builder or describe it in the chat. It will show up here with its full activity.' : `No ${filter} strategies.`}
          </p>
        ) : (
          <ul className="space-y-2">
            {view.rows.map((s) => {
              const p = progressOf(s, chain)
              const isOpen = open === s.id
              return (
                <li key={s.id} className="rounded-2xl border border-line bg-panel p-3.5" data-strategy={s.id} data-status={s.status}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-sm font-semibold">{s.name}</div>
                      <div className="num text-[11px] text-mute">Updated {when(s.updatedAt)}</div>
                    </div>
                    <StatusBadge status={s.status} />
                  </div>
                  <p className="mt-1.5 text-xs">{describeEntry(s)}</p>
                  <p className="mt-1 text-[11px] text-mute">
                    {p ? p.label : 'Not started'}
                    {s.linked.orders.length + s.linked.dcas.length > 0 && ` · ${[...s.linked.orders.map((i) => `order #${i}`), ...s.linked.dcas.map((i) => `DCA #${i}`)].join(', ')}`}
                  </p>
                  {s.lastError && s.status !== 'active' && <p className="mt-1.5 text-[11px] font-medium text-down">{s.lastError}</p>}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <button
                      onClick={() => setOpen(isOpen ? null : s.id)}
                      aria-expanded={isOpen}
                      className="press inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-raised px-3 text-xs font-semibold hover:bg-line/60"
                    >
                      Activity <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform', isOpen && 'rotate-180')} aria-hidden="true" />
                    </button>
                    <button onClick={() => onOpen(s)} className="press inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-raised px-3 text-xs font-semibold hover:bg-line/60">
                      <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                      {canEdit(s) ? 'Open in Builder' : 'Edit a copy'}
                    </button>
                  </div>
                  {isOpen && (
                    <div className="mt-2.5 border-t border-line pt-2.5">
                      <ActivityLog store={store} id={s.id} refreshKey={s.updatedAt} />
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </div>
      <Pager page={view.page} pages={view.pages} total={view.total} onPage={setPage} className="flex shrink-0 items-center justify-between gap-2 border-t border-white/50 px-3 py-2 text-xs text-mute dark:border-white/10" />
    </section>
  )
}
