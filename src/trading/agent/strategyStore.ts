/**
 * Saved strategies: their life cycle, how they are kept between visits, and how they follow what happens on chain.
 *
 * A strategy is only ever data: it lives in this browser and, once a wallet is signed in, in the backend database too (see strategySync.ts).
 * The state machine below is the one place that says which status can follow which, so a
 * double tap on Activate, Pause, Resume or Cancel cannot do anything twice: a repeat is answered with `noop` and the caller does nothing.
 * What is kept: the strategy and the ids of the orders and DCA plans it created. What is not: any key, signature or permission.
 */
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { newStrategyId, scheduleRuns, validateStrategy, type Strategy, type StrategyStatus } from './strategy'
import { strategyApi, syncRetryDelay, type LogKind, type LogLine, type RemoteStrategy, type SyncState } from './strategySync'

export type LifecycleAction = 'request_activation' | 'confirm' | 'fail' | 'pause' | 'resume' | 'cancel' | 'complete'

export type TransitionResult = { ok: true; strategy: Strategy; noop: boolean } | { ok: false; error: string }

const LABEL: Record<StrategyStatus, string> = { draft: 'a draft', pending: 'waiting for your confirmation', active: 'active', paused: 'paused', completed: 'completed', cancelled: 'cancelled' }

/** The status that each action leads to, and the statuses it may start from. */
const TABLE: Record<LifecycleAction, { from: StrategyStatus[]; to: StrategyStatus }> = {
  request_activation: { from: ['draft', 'paused'], to: 'pending' },
  confirm: { from: ['pending'], to: 'active' },
  fail: { from: ['pending'], to: 'draft' },
  pause: { from: ['active'], to: 'paused' },
  resume: { from: ['paused'], to: 'active' },
  cancel: { from: ['draft', 'pending', 'active', 'paused'], to: 'cancelled' },
  complete: { from: ['active', 'paused'], to: 'completed' },
}

/**
 * One step of the life cycle. A repeat of an action that already happened (pause a paused strategy, cancel a cancelled one) is a no-op, not
 * an error and not a second effect. `resume` is only for a strategy paused on chain (a DCA plan); one whose orders were cancelled to pause it
 * must go through `request_activation`, so the trader sees and signs the new orders again.
 */
export function transition(s: Strategy, action: LifecycleAction, patch: Partial<Strategy> = {}, now = Date.now()): TransitionResult {
  const rule = TABLE[action]
  if (s.status === rule.to && action !== 'request_activation') return { ok: true, strategy: s, noop: true }
  if (action === 'request_activation' && s.status === 'pending') return { ok: true, strategy: s, noop: true }
  if (!rule.from.includes(s.status)) return { ok: false, error: `This strategy is ${LABEL[s.status]}, so it cannot be ${verb(action)} now.` }
  if (action === 'resume' && s.pausedAs !== 'dca') return { ok: false, error: 'Its orders were cancelled to pause it, so resuming means placing them again. Use Activate and review the new orders.' }
  const next: Strategy = { ...s, ...patch, status: rule.to, updatedAt: now }
  if (action === 'pause' || action === 'resume' || action === 'confirm') next.lastError = null
  if (action === 'resume') next.pausedAs = null
  if (action === 'cancel' || action === 'complete') next.pausedAs = null
  return { ok: true, strategy: next, noop: false }
}

const verb = (a: LifecycleAction) => ({ request_activation: 'activated', confirm: 'confirmed', fail: 'marked failed', pause: 'paused', resume: 'resumed', cancel: 'cancelled', complete: 'completed' })[a]

/** Whether the rules of a strategy may be edited: not while it waits for a signature or runs. */
export const canEdit = (s: Strategy) => s.status === 'draft' || s.status === 'paused'
export const canPause = (s: Strategy) => s.status === 'active'
export const canResume = (s: Strategy) => s.status === 'paused'
export const canCancel = (s: Strategy) => s.status === 'draft' || s.status === 'pending' || s.status === 'active' || s.status === 'paused'
export const canActivate = (s: Strategy) => s.status === 'draft' || (s.status === 'paused' && s.pausedAs === 'orders')
export const canRemove = (s: Strategy) => s.status === 'draft' || s.status === 'completed' || s.status === 'cancelled'

/** A copy of a strategy as a new draft (used to edit one that is running without touching it). */
export function duplicate(s: Strategy, now = Date.now()): Strategy {
  return { ...s, id: newStrategyId(), name: s.name.slice(0, 54) + ' (copy)', status: 'draft', owner: null, baseline: null, linked: { orders: [], dcas: [] }, txHashes: [], pausedAs: null, lastError: null, createdAt: now, updatedAt: now }
}

export const GROUPS: { id: 'active' | 'paused' | 'draft' | 'done'; label: string; statuses: StrategyStatus[] }[] = [
  { id: 'active', label: 'Active', statuses: ['active'] },
  { id: 'paused', label: 'Paused', statuses: ['paused'] },
  { id: 'draft', label: 'Draft / Pending approval', statuses: ['draft', 'pending'] },
  { id: 'done', label: 'Completed / Cancelled', statuses: ['completed', 'cancelled'] },
]

// ---------------------------------------------------------------- following the chain

export interface ChainOrder {
  id: string
  base: string
  status: 'open' | 'executed' | 'cancelled' | 'expired' | 'other'
}
export interface ChainDca {
  id: string
  base: string
  status: 'active' | 'paused' | 'completed' | 'cancelled'
  executions: number
}
export interface ChainView {
  orders: ChainOrder[]
  dcas: ChainDca[]
}

const gt = (a: string, b: string) => BigInt(a) > BigInt(b)

/** The ids that appeared on chain after a strategy was activated, for its token. */
export function findCreated(s: Strategy, view: ChainView, tokenAddress: string): LinkedItemsPatch {
  if (!s.baseline) return { orders: [], dcas: [] }
  const base = tokenAddress.toLowerCase()
  return {
    orders: view.orders.filter((o) => o.base.toLowerCase() === base && gt(o.id, s.baseline!.order)).map((o) => o.id),
    dcas: view.dcas.filter((d) => d.base.toLowerCase() === base && gt(d.id, s.baseline!.dca)).map((d) => d.id),
  }
}
type LinkedItemsPatch = { orders: string[]; dcas: string[] }

/**
 * Brings a strategy in line with what its orders and DCA plans did on chain: filled ones complete it, a plan paused or resumed elsewhere
 * is followed, and orders cancelled or expired without a fill end it. Returns the same object when nothing changed.
 */
export function reconcile(s: Strategy, view: ChainView, now = Date.now()): Strategy {
  if ((s.status !== 'active' && s.status !== 'paused') || (s.linked.orders.length === 0 && s.linked.dcas.length === 0)) return s
  const orders = s.linked.orders.map((id) => view.orders.find((o) => o.id === id)).filter((o): o is ChainOrder => Boolean(o))
  const dcas = s.linked.dcas.map((id) => view.dcas.find((d) => d.id === id)).filter((d): d is ChainDca => Boolean(d))
  // Not read yet (the list has not loaded): change nothing rather than guess.
  if (orders.length + dcas.length < s.linked.orders.length + s.linked.dcas.length) return s
  const live = orders.some((o) => o.status === 'open') || dcas.some((d) => d.status === 'active' || d.status === 'paused')
  if (live) {
    const dcaPaused = dcas.length > 0 && dcas.every((d) => d.status === 'paused' || d.status === 'completed' || d.status === 'cancelled') && dcas.some((d) => d.status === 'paused')
    if (s.status === 'active' && dcaPaused && orders.every((o) => o.status !== 'open')) return { ...s, status: 'paused', pausedAs: 'dca', updatedAt: now }
    if (s.status === 'paused' && s.pausedAs === 'dca' && dcas.some((d) => d.status === 'active')) return { ...s, status: 'active', pausedAs: null, updatedAt: now }
    return s
  }
  if (s.status === 'paused' && s.pausedAs === 'orders') return s // cancelled on purpose to pause it
  const anyDone = orders.some((o) => o.status === 'executed') || dcas.some((d) => d.executions > 0 || d.status === 'completed')
  return { ...s, status: anyDone ? 'completed' : 'cancelled', pausedAs: null, lastError: anyDone ? null : 'Its orders ended without a fill (cancelled or expired).', updatedAt: now }
}

export interface Progress {
  done: number
  total: number
  label: string
}

/** How far a strategy has got, from the chain view, as "3 of 30 buys" or "1 of 2 orders filled". */
export function progressOf(s: Strategy, view: ChainView): Progress | null {
  if (s.status === 'draft' || s.status === 'pending') return null
  const dcas = s.linked.dcas.map((id) => view.dcas.find((d) => d.id === id)).filter((d): d is ChainDca => Boolean(d))
  if (dcas.length > 0 && s.entryCondition.type === 'schedule') {
    const total = scheduleRuns(s.entryCondition.every, s.entryCondition.days)
    const done = dcas.reduce((n, d) => n + d.executions, 0)
    return { done: Math.min(done, total), total, label: `${Math.min(done, total)} of ${total} buys` }
  }
  const orders = s.linked.orders.map((id) => view.orders.find((o) => o.id === id)).filter((o): o is ChainOrder => Boolean(o))
  if (orders.length > 0) {
    const done = orders.filter((o) => o.status === 'executed').length
    return { done, total: orders.length, label: `${done} of ${orders.length} order${orders.length === 1 ? '' : 's'} filled` }
  }
  if (s.status === 'completed') return { done: 1, total: 1, label: 'Ran once' }
  return { done: 0, total: 1, label: 'Looking for its orders on chain' }
}

// ---------------------------------------------------------------- persistence

type Storage2 = Pick<Storage, 'getItem' | 'setItem'>
export const STORAGE_PREFIX = 'tactora-strategies-v1'
const LOG_PREFIX = 'tactora-strategy-logs-v1'
const GONE_PREFIX = 'tactora-strategies-gone-v1'
const MAX_KEPT = 200
const MAX_LOGS = 400
const FLUSH_MS = 600
const BATCH = 10

interface LocalLog extends LogLine {
  sent: boolean
}

/** A link to the signed-in wallet's account on the backend. `token` is read at call time, so a renewed sign-in is picked up. */
export interface RemoteLink {
  wallet: string
  token: () => string | null
}

export interface LogsView {
  logs: LogLine[]
  page: number
  pages: number
  total: number
  /** Where the lines came from: the database, or only this browser (not signed in, or the backend is not reachable). */
  source: 'account' | 'device'
}

const LOG_KIND_BY_STATUS: Partial<Record<StrategyStatus, LogKind>> = { pending: 'activation_requested', paused: 'paused', completed: 'completed', cancelled: 'cancelled' }

/** The log line that a change from `prev` to `next` deserves, or null when it is only an edit. Pure, so it is tested without a browser. */
export function describeChange(prev: Strategy | undefined, next: Strategy): { kind: LogKind; message: string; meta: Record<string, unknown>; key: string } | null {
  const meta: Record<string, unknown> = {}
  if (next.txHashes.length > 0) meta.txHashes = next.txHashes.slice(-5)
  if (!prev) return { kind: 'created', message: `Saved as ${next.status === 'draft' ? 'a draft' : next.status}.`, meta, key: `c${next.createdAt}` }
  if (prev.status !== next.status) {
    let kind: LogKind | undefined = LOG_KIND_BY_STATUS[next.status]
    if (next.status === 'active') kind = prev.status === 'paused' ? 'resumed' : 'activated'
    if (next.status === 'draft') kind = prev.status === 'pending' ? 'activation_failed' : 'saved'
    if (!kind) return null
    const base = { pending: 'Waiting for your confirmation in the wallet.', active: prev.status === 'paused' ? 'Resumed.' : 'Activated. Its orders are on chain.', paused: next.pausedAs === 'dca' ? 'Paused (the DCA plan is paused on chain).' : 'Paused (its orders were cancelled and the funds returned).', completed: 'Completed.', cancelled: 'Cancelled.', draft: prev.status === 'pending' ? 'Activation did not go through. Nothing was placed.' : 'Back to a draft.' }[next.status]
    const why = next.lastError && (next.status === 'cancelled' || next.status === 'draft') ? ` ${next.lastError}` : ''
    return { kind, message: `${base}${why}`.slice(0, 400), meta, key: `s${next.updatedAt}` }
  }
  const was = [...prev.linked.orders, ...prev.linked.dcas].join(',')
  const now = [...next.linked.orders, ...next.linked.dcas].join(',')
  if (was !== now && now.length > 0) {
    const label = [...next.linked.orders.map((i) => `order #${i}`), ...next.linked.dcas.map((i) => `DCA #${i}`)].join(', ')
    return { kind: 'order_linked', message: `Found on chain: ${label}.`.slice(0, 400), meta: { orders: next.linked.orders, dcas: next.linked.dcas }, key: `l${next.updatedAt}` }
  }
  if (next.lastError && next.lastError !== prev.lastError) return { kind: 'error', message: next.lastError.slice(0, 400), meta: {}, key: `e${next.updatedAt}` }
  return null
}

/** The saved list of one network, with a cached snapshot so React sees a stable array until something changes. */
export class StrategyStore {
  private cache: Strategy[] | null = null
  private logCache: LocalLog[] | null = null
  private listeners = new Set<() => void>()
  private link: RemoteLink | null = null
  private state: SyncState = 'off'
  private dirty = new Set<string>()
  private gone: Set<string>
  private timer: ReturnType<typeof setTimeout> | null = null
  private failures = 0
  private running = false
  private generation = 0
  private readonly api: ReturnType<typeof strategyApi>

  constructor(
    readonly chainId: number,
    private quote: string,
    private storage: Storage2 | null,
    fetcher?: (input: string, init?: RequestInit) => Promise<Response>,
  ) {
    this.api = strategyApi(fetcher)
    this.gone = new Set(this.readJson<string[]>(this.goneKey, []).filter((x) => typeof x === 'string'))
  }

  private get key() {
    return `${STORAGE_PREFIX}:${this.chainId}`
  }
  private get logKey() {
    return `${LOG_PREFIX}:${this.chainId}`
  }
  private get goneKey() {
    return `${GONE_PREFIX}:${this.chainId}`
  }

  private readJson<T>(key: string, fallback: T): T {
    try {
      const raw = this.storage?.getItem(key)
      return raw ? (JSON.parse(raw) as T) : fallback
    } catch {
      return fallback
    }
  }
  private writeJson(key: string, value: unknown) {
    try {
      this.storage?.setItem(key, JSON.stringify(value))
    } catch {
      /* a full or blocked store only costs persistence; the list still works on this page */
    }
  }

  /** A confirmation that was waiting when the page closed can no longer finish (its plan lived in memory), so it goes back to a draft. */
  private settle = (s: Strategy): Strategy => (s.status === 'pending' ? { ...s, status: 'draft' as const, lastError: 'The page was closed before you confirmed. Review it and activate again.' } : s)

  list = (): Strategy[] => {
    if (this.cache) return this.cache
    let out: Strategy[] = []
    const raw = this.readJson<unknown>(this.key, [])
    if (Array.isArray(raw)) {
      for (const r of raw.slice(0, MAX_KEPT)) {
        const v = validateStrategy(r, { quote: this.quote, tokens: [] })
        if (v.ok) out.push(v.strategy)
      }
    }
    out = out.map(this.settle)
    this.cache = out
    return out
  }

  subscribe = (cb: () => void) => {
    this.listeners.add(cb)
    return () => void this.listeners.delete(cb)
  }

  private emit() {
    for (const l of this.listeners) l()
  }

  private commit(next: Strategy[]) {
    this.cache = next.slice(0, MAX_KEPT)
    this.writeJson(this.key, this.cache)
    this.emit()
  }

  get = (id: string) => this.list().find((s) => s.id === id)

  /** Saves a strategy. A change of status, a link to orders or an error also writes a line in its log, and the account copy is queued. */
  upsert = (s: Strategy) => {
    const prev = this.get(s.id)
    const rest = this.list().filter((x) => x.id !== s.id)
    this.commit([s, ...rest].sort((a, b) => b.updatedAt - a.updatedAt))
    this.gone.delete(s.id)
    this.afterChange(prev, s)
  }

  remove = (id: string): boolean => {
    const s = this.get(id)
    if (!s || !canRemove(s)) return false
    this.commit(this.list().filter((x) => x.id !== id))
    this.dirty.delete(id)
    if (this.link) {
      this.gone.add(id)
      this.writeJson(this.goneKey, [...this.gone])
      this.schedule(FLUSH_MS)
    }
    return true
  }

  /** Applies one life-cycle step and saves it. A repeat does nothing and says so. */
  apply = (id: string, action: LifecycleAction, patch: Partial<Strategy> = {}): TransitionResult => {
    const s = this.get(id)
    if (!s) return { ok: false, error: 'That strategy no longer exists.' }
    const r = transition(s, action, patch)
    if (r.ok && !r.noop) this.upsert(r.strategy)
    return r
  }

  /** Saves a change that is not a status step (a link to its orders, a note) without touching the order of the list. */
  patch = (id: string, patch: Partial<Strategy>) => {
    const s = this.get(id)
    if (!s) return
    const next = { ...s, ...patch, updatedAt: Date.now() }
    this.commit(this.list().map((x) => (x.id === id ? next : x)))
    this.afterChange(s, next)
  }

  /** Re-reads storage (another tab changed it). */
  reload = () => {
    this.cache = null
    this.logCache = null
    this.emit()
  }

  // ------------------------------------------------------------ the execution log

  private logs = (): LocalLog[] => {
    if (!this.logCache) {
      const raw = this.readJson<unknown>(this.logKey, [])
      this.logCache = Array.isArray(raw) ? (raw as LocalLog[]).filter((l) => l && typeof l.id === 'string' && typeof l.strategyId === 'string' && typeof l.message === 'string' && typeof l.createdAt === 'number').slice(0, MAX_LOGS) : []
    }
    return this.logCache
  }

  /**
   * Adds a line to a strategy's log. `key` makes it idempotent: the same key for the same strategy and kind is stored once, here and in the
   * database, however often it is reported (a re-render, a second tab, a retry).
   */
  log = (strategyId: string, kind: LogKind, message: string, meta: Record<string, unknown> = {}, key: string = String(Date.now()), notify = true) => {
    const id = `${strategyId}:${kind}:${key}`.slice(0, 96)
    const all = this.logs()
    if (all.some((l) => l.id === id)) return
    const line: LocalLog = { id, strategyId, kind, message: message.slice(0, 400), meta, createdAt: Date.now(), sent: false }
    this.logCache = [line, ...all].slice(0, MAX_LOGS)
    this.writeJson(this.logKey, this.logCache)
    if (notify) this.emit()
    if (this.link) this.schedule(FLUSH_MS)
  }

  private afterChange(prev: Strategy | undefined, next: Strategy) {
    const d = describeChange(prev, next)
    if (d) this.log(next.id, d.kind, d.message, d.meta, d.key, false) // the change itself was announced by commit()
    if (this.link) {
      this.dirty.add(next.id)
      this.schedule(FLUSH_MS)
    }
  }

  /** A page of one strategy's log: from the account when signed in and reachable, else what this browser kept. */
  loadLogs = async (strategyId: string, page = 1, limit = 8): Promise<LogsView> => {
    const token = this.link?.token()
    if (token) {
      const r = await this.api.logs(token, this.chainId, { strategyId, page, limit })
      if (r.ok) return { logs: r.data.logs, page: r.data.page, pages: r.data.pages, total: r.data.total, source: 'account' }
    }
    const mine = this.logs().filter((l) => l.strategyId === strategyId)
    const pages = Math.max(1, Math.ceil(mine.length / limit))
    const p = Math.min(pages, Math.max(1, page))
    return { logs: mine.slice((p - 1) * limit, p * limit), page: p, pages, total: mine.length, source: 'device' }
  }

  // ------------------------------------------------------------ the account copy

  syncState = (): SyncState => this.state

  private setState(s: SyncState) {
    if (this.state === s) return
    this.state = s
    this.emit()
  }

  /** Signs the store in to (or out of) an account. On sign-in the account's strategies are read and merged, then local ones are sent. */
  connect = (link: RemoteLink | null) => {
    this.generation += 1
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.link = link
    this.failures = 0
    if (!link) {
      this.setState('off')
      return
    }
    this.setState('syncing')
    void this.pull(this.generation)
  }

  private schedule(ms: number) {
    if (!this.link || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.flush()
    }, ms)
  }

  private fail(kind: 'auth' | 'no-storage' | 'offline') {
    // No database on the backend, or the sign-in ended: stop quietly (the browser copy keeps working). A dropped network is retried.
    if (kind !== 'offline') {
      this.setState('off')
      return
    }
    this.failures += 1
    this.setState('offline')
    this.schedule(syncRetryDelay(this.failures))
  }

  /** Reads every page of the account's strategies and merges them by `updatedAt`. */
  private async pull(gen: number) {
    const token = this.link?.token()
    if (!token) return this.setState('off')
    const remote: RemoteStrategy[] = []
    let removed: { id: string; updatedAt: number }[] = []
    for (let page = 1; page <= 6; page++) {
      const r = await this.api.list(token, this.chainId, { page, limit: 50 })
      if (gen !== this.generation) return
      if (!r.ok) return this.fail(r.kind)
      remote.push(...r.data.items)
      removed = r.data.removed
      if (page >= r.data.pages) break
    }
    const local = new Map(this.list().map((s) => [s.id, s]))
    const take: Strategy[] = []
    for (const item of remote) {
      const v = validateStrategy(item.strategy, { quote: this.quote, tokens: [] })
      if (!v.ok) continue
      const mine = local.get(v.strategy.id)
      if (!mine || v.strategy.updatedAt > mine.updatedAt) take.push(this.settle(v.strategy))
    }
    const goneRemote = new Map(removed.map((x) => [x.id, x.updatedAt]))
    let next = this.list().filter((s) => {
      const at = goneRemote.get(s.id)
      return at === undefined || s.updatedAt > at
    })
    if (take.length > 0) {
      const ids = new Set(take.map((s) => s.id))
      next = [...take, ...next.filter((s) => !ids.has(s.id))]
    }
    next.sort((a, b) => b.updatedAt - a.updatedAt)
    if (take.length > 0 || next.length !== this.list().length) this.commit(next)
    // What the account does not have yet, or has older, goes up.
    const remoteAt = new Map(remote.map((r) => [r.id, r.updatedAt]))
    for (const s of this.list()) if ((remoteAt.get(s.id) ?? -1) < s.updatedAt && !goneRemote.has(s.id)) this.dirty.add(s.id)
    for (const s of this.list()) if (goneRemote.has(s.id) && s.updatedAt > (goneRemote.get(s.id) ?? 0)) this.dirty.add(s.id)
    this.failures = 0
    await this.flush()
  }

  /** Sends what changed: strategies in batches, removals, then log lines. Safe to call at any time; one run at a time. */
  flush = async () => {
    if (this.running || !this.link) return
    const token = this.link.token()
    if (!token) return this.setState('off')
    const gen = this.generation
    this.running = true
    this.setState('syncing')
    try {
      const wallet = this.link.wallet.toLowerCase()
      while (this.dirty.size > 0) {
        const ids = [...this.dirty].slice(0, BATCH)
        const batch = ids.map((id) => this.get(id)).filter((s): s is Strategy => s !== undefined && (s.owner === null || s.owner === wallet))
        for (const id of ids) this.dirty.delete(id)
        if (batch.length === 0) continue
        const r = await this.api.save(token, this.chainId, batch)
        if (gen !== this.generation) return
        if (!r.ok) {
          for (const s of batch) this.dirty.add(s.id)
          return this.fail(r.kind)
        }
        // A newer copy exists in the account: read it instead of overwriting it.
        if (Object.values(r.data.results).includes('stale')) void this.pull(gen)
      }
      for (const id of [...this.gone]) {
        const r = await this.api.remove(token, id)
        if (gen !== this.generation) return
        if (!r.ok) return this.fail(r.kind)
        this.gone.delete(id)
        this.writeJson(this.goneKey, [...this.gone])
      }
      for (;;) {
        const unsent = this.logs().filter((l) => !l.sent).slice(-50).reverse()
        if (unsent.length === 0) break
        const r = await this.api.appendLogs(token, this.chainId, unsent.map(({ id, strategyId, kind, message, meta }) => ({ id, strategyId, kind, message, meta })))
        if (gen !== this.generation) return
        if (!r.ok) return this.fail(r.kind)
        // A refused line belongs to a strategy the account does not hold (deleted, or another wallet's): sending it again would never help.
        const sent = new Set(unsent.map((l) => l.id))
        this.logCache = this.logs().map((l) => (sent.has(l.id) ? { ...l, sent: true } : l))
        this.writeJson(this.logKey, this.logCache)
      }
      this.failures = 0
      this.setState('synced')
    } finally {
      this.running = false
      if (this.dirty.size > 0 || this.gone.size > 0) this.schedule(FLUSH_MS)
    }
  }
}

const stores = new Map<string, StrategyStore>()

/** One store per network and quote symbol, shared by every component. */
export function storeFor(chainId: number, quote: string, storage: Storage2 | null = typeof localStorage === 'undefined' ? null : localStorage): StrategyStore {
  const k = `${chainId}:${quote}`
  let s = stores.get(k)
  if (!s) {
    s = new StrategyStore(chainId, quote, storage)
    stores.set(k, s)
    if (typeof window !== 'undefined') window.addEventListener('storage', (e) => e.key === `${STORAGE_PREFIX}:${chainId}` && s!.reload())
  }
  return s
}

const NONE: Strategy[] = []

/** The saved strategies of a network, live. `owner`: only drafts and the ones this wallet activated. */
export function useStrategies(chainId: number, quote: string, owner: string | undefined) {
  const store = storeFor(chainId, quote)
  const all = useSyncExternalStore(store.subscribe, store.list, () => NONE)
  const sync = useSyncExternalStore(store.subscribe, store.syncState, (): SyncState => 'off')
  const mine = useMemo(() => all.filter((s) => s.owner === null || (owner !== undefined && s.owner === owner.toLowerCase())), [all, owner])
  const upsert = useCallback((s: Strategy) => store.upsert(s), [store])
  return { store, items: mine, all, upsert, sync }
}
