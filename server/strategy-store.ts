/**
 * Strategies and their execution log, kept per wallet and per network.
 *
 * A strategy is data (its rules, its status, the ids of the orders it created). The browser owns the rules and the wallet signs every
 * transaction, so the server only stores what the browser sends after the wallet has signed in, and it never acts on it.
 *
 * Protections:
 *   - a strategy id belongs to the first wallet that saved it; another wallet writing the same id is refused, not merged
 *   - writing is idempotent: the same save again changes nothing, and an older copy never overwrites a newer one (`updated_at` wins)
 *   - log lines carry a client-chosen id, so a retry of the same line is stored once
 *   - sizes are bounded (one strategy 24,000 characters, 60 log lines per request) and every field is checked
 *   - removing a strategy hides it (`removed = 1`); its log stays, so the history of what ran is never lost
 */
import { randomUUID } from 'node:crypto'
import type { Db } from './indexer/db'

export const STATUSES = ['draft', 'pending', 'active', 'paused', 'completed', 'cancelled'] as const
export type StrategyStatus = (typeof STATUSES)[number]

export const MAX_STRATEGY_CHARS = 24_000
export const MAX_STRATEGIES_PER_SYNC = 100
export const MAX_LOG_BATCH = 60
export const MAX_LOG_META_CHARS = 4_000
export const MAX_MESSAGE_CHARS = 400
export const DEFAULT_PAGE = 10
export const MAX_PAGE = 50

const ID_RE = /^[A-Za-z0-9_-]{6,64}$/
const WALLET_RE = /^0x[0-9a-f]{40}$/
const LOG_KINDS = ['created', 'saved', 'activation_requested', 'activated', 'activation_failed', 'paused', 'resumed', 'cancelled', 'completed', 'order_linked', 'execution', 'error', 'note'] as const
export type LogKind = (typeof LOG_KINDS)[number]

export const normalizeWallet = (w: string): string | null => {
  const a = w.trim().toLowerCase()
  return WALLET_RE.test(a) ? a : null
}

export interface StoredStrategy {
  id: string
  chainId: number
  status: StrategyStatus
  name: string
  strategy: Record<string, unknown>
  createdAt: number
  updatedAt: number
}

export interface StrategyLog {
  id: string
  strategyId: string
  chainId: number
  kind: LogKind
  message: string
  meta: Record<string, unknown>
  createdAt: number
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 4_102_444_800_000 ? Math.floor(v) : null)

export function parseChainId(raw: unknown): number | null {
  const n = typeof raw === 'string' ? Number(raw) : raw
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n < 2 ** 31 ? n : null
}

/** One strategy as the browser sends it. The wallet is the signed-in one, so a strategy that names another owner is refused. */
export function parseStrategy(raw: unknown, wallet: string): Parsed<StoredStrategy & { chainId: number }> {
  if (!isObj(raw)) return { ok: false, message: 'A strategy must be an object.' }
  const text = JSON.stringify(raw)
  if (text.length > MAX_STRATEGY_CHARS) return { ok: false, message: `A strategy is limited to ${MAX_STRATEGY_CHARS} characters.` }
  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return { ok: false, message: 'A strategy needs an id of 6 to 64 letters, digits, - or _.' }
  if (typeof raw.status !== 'string' || !(STATUSES as readonly string[]).includes(raw.status)) return { ok: false, message: 'Unknown strategy status.' }
  if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 120) return { ok: false, message: 'A strategy needs a name of up to 120 characters.' }
  const created = num(raw.createdAt)
  const updated = num(raw.updatedAt)
  if (created === null || updated === null) return { ok: false, message: 'createdAt and updatedAt must be times in milliseconds.' }
  if (raw.owner !== null && raw.owner !== undefined && (typeof raw.owner !== 'string' || raw.owner.toLowerCase() !== wallet)) return { ok: false, message: 'This strategy names a different wallet as its owner.' }
  return { ok: true, value: { id: raw.id, chainId: 0, status: raw.status as StrategyStatus, name: raw.name.trim(), strategy: raw, createdAt: created, updatedAt: updated } }
}

export function parseStrategyBatch(body: unknown, wallet: string): Parsed<{ chainId: number; strategies: StoredStrategy[] }> {
  if (!isObj(body)) return { ok: false, message: 'Body must be an object.' }
  const chainId = parseChainId(body.chainId)
  if (chainId === null) return { ok: false, message: 'chainId must be a positive integer.' }
  if (!Array.isArray(body.strategies) || body.strategies.length === 0) return { ok: false, message: 'strategies must be a non-empty array.' }
  if (body.strategies.length > MAX_STRATEGIES_PER_SYNC) return { ok: false, message: `At most ${MAX_STRATEGIES_PER_SYNC} strategies per request.` }
  const out: StoredStrategy[] = []
  const seen = new Set<string>()
  for (const raw of body.strategies) {
    const p = parseStrategy(raw, wallet)
    if (!p.ok) return p
    if (seen.has(p.value.id)) continue
    seen.add(p.value.id)
    out.push({ ...p.value, chainId })
  }
  return { ok: true, value: { chainId, strategies: out } }
}

export function parseLogs(body: unknown): Parsed<{ chainId: number; logs: Omit<StrategyLog, 'createdAt'>[] }> {
  if (!isObj(body)) return { ok: false, message: 'Body must be an object.' }
  const chainId = parseChainId(body.chainId)
  if (chainId === null) return { ok: false, message: 'chainId must be a positive integer.' }
  if (!Array.isArray(body.logs) || body.logs.length === 0) return { ok: false, message: 'logs must be a non-empty array.' }
  if (body.logs.length > MAX_LOG_BATCH) return { ok: false, message: `At most ${MAX_LOG_BATCH} log lines per request.` }
  const logs: Omit<StrategyLog, 'createdAt'>[] = []
  for (const raw of body.logs) {
    if (!isObj(raw)) return { ok: false, message: 'Each log line must be an object.' }
    if (typeof raw.strategyId !== 'string' || !ID_RE.test(raw.strategyId)) return { ok: false, message: 'strategyId is not valid.' }
    if (typeof raw.kind !== 'string' || !(LOG_KINDS as readonly string[]).includes(raw.kind)) return { ok: false, message: 'Unknown log kind.' }
    if (typeof raw.message !== 'string' || raw.message.length === 0) return { ok: false, message: 'A log line needs a message.' }
    let meta: Record<string, unknown> = {}
    if (raw.meta !== undefined) {
      if (!isObj(raw.meta) || JSON.stringify(raw.meta).length > MAX_LOG_META_CHARS) return { ok: false, message: 'meta must be a small object.' }
      meta = raw.meta
    }
    const id = typeof raw.id === 'string' && /^[A-Za-z0-9_:.-]{8,96}$/.test(raw.id) ? raw.id : randomUUID()
    logs.push({ id, strategyId: raw.strategyId, chainId, kind: raw.kind as LogKind, message: raw.message.slice(0, MAX_MESSAGE_CHARS), meta })
  }
  return { ok: true, value: { chainId, logs } }
}

interface Row {
  id: string
  chain_id: number | string
  status: string
  name: string
  data_json: string
  created_at: number | string | bigint
  updated_at: number | string | bigint
}

const toStored = (r: Row): StoredStrategy | null => {
  try {
    const parsed: unknown = JSON.parse(r.data_json)
    if (!isObj(parsed)) return null
    return { id: r.id, chainId: Number(r.chain_id), status: r.status as StrategyStatus, name: r.name, strategy: parsed, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) }
  } catch {
    return null
  }
}

export type SaveOutcome = 'saved' | 'unchanged' | 'stale' | 'foreign'

/**
 * Saves one strategy. `saved`: written. `unchanged`: the server already holds this exact version (a retry). `stale`: the server has a
 * newer one, which the caller should take instead. `foreign`: the id belongs to another wallet.
 */
export async function saveStrategy(db: Db, wallet: string, s: StoredStrategy): Promise<SaveOutcome> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  const existing = (await db`select wallet_address, updated_at, status from agent_strategies where id = ${s.id}`) as { wallet_address: string; updated_at: number | string | bigint; status: string }[]
  const current = existing[0]
  if (current) {
    if (current.wallet_address !== w) return 'foreign'
    const at = Number(current.updated_at)
    if (at > s.updatedAt) return 'stale'
    if (at === s.updatedAt && current.status === s.status) return 'unchanged'
  }
  const json = JSON.stringify(s.strategy)
  // The where clause repeats the checks above, so two saves racing each other still cannot let an older copy win or another wallet in.
  await db`insert into agent_strategies (id, wallet_address, chain_id, status, name, data_json, created_at, updated_at, removed)
    values (${s.id}, ${w}, ${s.chainId}, ${s.status}, ${s.name}, ${json}, ${s.createdAt}, ${s.updatedAt}, 0)
    on conflict (id) do update set status = excluded.status, name = excluded.name, data_json = excluded.data_json, updated_at = excluded.updated_at, removed = 0
    where agent_strategies.wallet_address = excluded.wallet_address and agent_strategies.updated_at <= excluded.updated_at`
  return 'saved'
}

export interface StrategyPage {
  items: StoredStrategy[]
  page: number
  pages: number
  total: number
  perPage: number
  counts: Record<StrategyStatus, number> & { all: number }
  /** Strategies hidden with Delete, so another device can drop its copy instead of pushing it back. Newest 200. */
  removed: { id: string; updatedAt: number }[]
}

export const emptyCounts = (): StrategyPage['counts'] => ({ all: 0, draft: 0, pending: 0, active: 0, paused: 0, completed: 0, cancelled: 0 })

/** A page of a wallet's strategies on one network, newest change first, optionally of one status or a group of them. */
export async function listStrategies(db: Db, wallet: string, chainId: number, opts: { status?: string | null; page?: number; limit?: number } = {}): Promise<StrategyPage> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  const perPage = Math.min(MAX_PAGE, Math.max(1, Math.floor(opts.limit ?? DEFAULT_PAGE) || DEFAULT_PAGE))
  const statuses = filterStatuses(opts.status)
  const countRows = (await db`select status, count(*) as n from agent_strategies where wallet_address = ${w} and chain_id = ${chainId} and removed = 0 group by status`) as { status: string; n: number | string }[]
  const counts = emptyCounts()
  for (const r of countRows) if ((STATUSES as readonly string[]).includes(r.status)) counts[r.status as StrategyStatus] = Number(r.n)
  counts.all = STATUSES.reduce((n, s) => n + counts[s], 0)
  const total = statuses ? statuses.reduce((n, s) => n + counts[s], 0) : counts.all
  const pages = Math.max(1, Math.ceil(total / perPage))
  const page = Math.min(pages, Math.max(1, Math.floor(opts.page ?? 1) || 1))
  const offset = (page - 1) * perPage
  const rows = (statuses
    ? await db`select id, chain_id, status, name, data_json, created_at, updated_at from agent_strategies
        where wallet_address = ${w} and chain_id = ${chainId} and removed = 0 and status in ${db(statuses)}
        order by updated_at desc, id desc limit ${perPage} offset ${offset}`
    : await db`select id, chain_id, status, name, data_json, created_at, updated_at from agent_strategies
        where wallet_address = ${w} and chain_id = ${chainId} and removed = 0
        order by updated_at desc, id desc limit ${perPage} offset ${offset}`) as Row[]
  const items = rows.map(toStored).filter((x): x is StoredStrategy => x !== null)
  const gone = (await db`select id, updated_at from agent_strategies where wallet_address = ${w} and chain_id = ${chainId} and removed = 1 order by updated_at desc limit 200`) as { id: string; updated_at: number | string | bigint }[]
  return { items, page, pages, total, perPage, counts, removed: gone.map((r) => ({ id: r.id, updatedAt: Number(r.updated_at) })) }
}

/** `all`, one status, or a comma list. Anything else is "no filter" so a typo shows everything, not nothing. */
export function filterStatuses(raw: string | null | undefined): StrategyStatus[] | null {
  if (!raw || raw === 'all') return null
  const list = raw.split(',').map((x) => x.trim()).filter((x): x is StrategyStatus => (STATUSES as readonly string[]).includes(x))
  return list.length > 0 ? Array.from(new Set(list)) : null
}

/** Hides a strategy that is finished or never started. Its rows stay for the log. Returns false when it may not be removed. */
export async function removeStrategy(db: Db, wallet: string, id: string): Promise<'removed' | 'missing' | 'active'> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  const rows = (await db`select status from agent_strategies where id = ${id} and wallet_address = ${w}`) as { status: string }[]
  if (!rows[0]) return 'missing'
  if (!['draft', 'completed', 'cancelled'].includes(rows[0].status)) return 'active'
  await db`update agent_strategies set removed = 1, updated_at = ${Date.now()} where id = ${id} and wallet_address = ${w}`
  return 'removed'
}

interface LogRow {
  id: string
  strategy_id: string
  chain_id: number | string
  kind: string
  message: string
  meta_json: string
  created_at: number | string | bigint
}

const toLog = (r: LogRow): StrategyLog => {
  let meta: Record<string, unknown> = {}
  try {
    const p: unknown = JSON.parse(r.meta_json)
    if (isObj(p)) meta = p
  } catch {
    /* a damaged meta column must not hide the line */
  }
  return { id: r.id, strategyId: r.strategy_id, chainId: Number(r.chain_id), kind: r.kind as LogKind, message: r.message, meta, createdAt: Number(r.created_at) }
}

/** Stores log lines. A line whose id is already there is skipped (a retry). Lines of a strategy that is not this wallet's are refused. */
export async function appendLogs(db: Db, wallet: string, chainId: number, logs: Omit<StrategyLog, 'createdAt'>[], now: () => number = Date.now): Promise<{ saved: number; refused: number }> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  const ids = Array.from(new Set(logs.map((l) => l.strategyId)))
  const owned = (await db`select id from agent_strategies where wallet_address = ${w} and id in ${db(ids)}`) as { id: string }[]
  const mine = new Set(owned.map((r) => r.id))
  let t = now()
  let saved = 0
  let refused = 0
  for (const l of logs) {
    if (!mine.has(l.strategyId)) {
      refused += 1
      continue
    }
    const res = (await db`insert into agent_strategy_logs (id, strategy_id, wallet_address, chain_id, kind, message, meta_json, created_at)
      values (${l.id}, ${l.strategyId}, ${w}, ${chainId}, ${l.kind}, ${l.message}, ${JSON.stringify(l.meta)}, ${t})
      on conflict (id) do nothing`) as { count?: number; affectedRows?: number } & unknown[]
    const changed = typeof res?.count === 'number' ? res.count : typeof res?.affectedRows === 'number' ? res.affectedRows : 1
    if (changed > 0) saved += 1
    t += 1
  }
  return { saved, refused }
}

export interface LogPage {
  logs: StrategyLog[]
  page: number
  pages: number
  total: number
  perPage: number
}

/** A page of log lines of a wallet on one network, newest first, for one strategy or all of them. */
export async function listLogs(db: Db, wallet: string, chainId: number, opts: { strategyId?: string | null; page?: number; limit?: number } = {}): Promise<LogPage> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  const perPage = Math.min(MAX_PAGE, Math.max(1, Math.floor(opts.limit ?? 20) || 20))
  const sid = opts.strategyId && ID_RE.test(opts.strategyId) ? opts.strategyId : null
  const c = (sid
    ? await db`select count(*) as n from agent_strategy_logs where wallet_address = ${w} and chain_id = ${chainId} and strategy_id = ${sid}`
    : await db`select count(*) as n from agent_strategy_logs where wallet_address = ${w} and chain_id = ${chainId}`) as { n: number | string }[]
  const total = Number(c[0]?.n ?? 0)
  const pages = Math.max(1, Math.ceil(total / perPage))
  const page = Math.min(pages, Math.max(1, Math.floor(opts.page ?? 1) || 1))
  const offset = (page - 1) * perPage
  const rows = (sid
    ? await db`select id, strategy_id, chain_id, kind, message, meta_json, created_at from agent_strategy_logs
        where wallet_address = ${w} and chain_id = ${chainId} and strategy_id = ${sid} order by created_at desc, id desc limit ${perPage} offset ${offset}`
    : await db`select id, strategy_id, chain_id, kind, message, meta_json, created_at from agent_strategy_logs
        where wallet_address = ${w} and chain_id = ${chainId} order by created_at desc, id desc limit ${perPage} offset ${offset}`) as LogRow[]
  return { logs: rows.map(toLog), page, pages, total, perPage }
}

/** Counts for the admin panel: how many strategies exist per status and how many log lines, never their content. */
export async function strategyTotals(db: Db): Promise<{ strategies: number; wallets: number; logs: number }> {
  const [s, l] = (await Promise.all([db`select count(*) as n, count(distinct wallet_address) as w from agent_strategies where removed = 0`, db`select count(*) as n from agent_strategy_logs`])) as [{ n: number | string; w: number | string }[], { n: number | string }[]]
  return { strategies: Number(s[0]?.n ?? 0), wallets: Number(s[0]?.w ?? 0), logs: Number(l[0]?.n ?? 0) }
}
