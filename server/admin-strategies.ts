/**
 * Strategy Builder numbers for the admin panel: how many strategies there are in each state, which templates and sources they come
 * from, which wallet owns which, and what happened to them. Read only.
 *
 * Only what the trader's rules say is shown (action, token, entry, size, exits, status, order ids), as a sentence built here from the
 * checked rules. The names a trader typed are not returned. A strategy is data the browser saved after the wallet signed in; the
 * server never acts on it, and the chain is the proof of what actually ran.
 */
import type { Db } from './indexer/db'
import { redactSecrets } from './security'
import { STATUSES, type StrategyStatus } from './strategy-store'
import { walletProfiles, type UserKind } from './wallet-events'
import { TEMPLATE_NAMES, validateStrategy, type Strategy } from '../src/trading/agent/strategy'
import { summarize } from '../src/trading/agent/strategyNl'

/** The newest strategies read for the breakdowns. Status counts are exact however many there are. */
export const ADMIN_STRATEGY_CAP = 20_000
const WALLET_ROWS = 100

export interface AdminStrategyRow {
  id: string
  wallet: string
  walletKind: UserKind
  status: StrategyStatus
  what: string
  action: string
  source: string
  template: string | null
  /** Most USDC it may spend, or null for a sell. */
  budgetUsdc: number | null
  orders: number
  dcas: number
  txHashes: string[]
  createdAt: number
  updatedAt: number
  deleted: boolean
}

export interface AdminStrategyWallet {
  wallet: string
  walletKind: UserKind
  total: number
  active: number
  paused: number
  completed: number
  other: number
  updatedAt: number
}

export interface AdminStrategyEvent {
  id: string
  at: number
  wallet: string
  strategyId: string
  what: string
  kind: string
  message: string
  txHashes: string[]
}

export interface AdminStrategies {
  chainId: number
  totals: { strategies: number; wallets: number; deleted: number; logs: number; truncated: boolean }
  byStatus: Record<StrategyStatus, number>
  bySource: Record<string, number>
  byAction: Record<string, number>
  byTemplate: { id: string; name: string; total: number; active: number }[]
  byWalletKind: { kind: UserKind; wallets: number; strategies: number }[]
  wallets: AdminStrategyWallet[]
  list: { rows: AdminStrategyRow[]; page: number; pages: number; total: number }
  history: { rows: AdminStrategyEvent[]; page: number; pages: number; total: number }
}

interface Row {
  id: string
  wallet_address: string
  status: string
  data_json: string
  created_at: number | string | bigint
  updated_at: number | string | bigint
  removed: number | string
}

const TX = /^0x[0-9a-fA-F]{64}$/
const hashes = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && TX.test(x)).slice(-5) : [])
const safeStatus = (s: string): StrategyStatus => ((STATUSES as readonly string[]).includes(s) ? (s as StrategyStatus) : 'draft')

function read(json: string): Strategy | null {
  try {
    const v = validateStrategy(JSON.parse(json), { quote: 'USDC', tokens: [] })
    return v.ok ? v.strategy : null
  } catch {
    return null
  }
}

/** The template a strategy started from: its recorded id, or for one saved before that existed, its unchanged template name. */
function templateOf(s: Strategy): string | null {
  if (s.source !== 'template') return null
  if (s.template) return s.template
  return Object.keys(TEMPLATE_NAMES).find((id) => TEMPLATE_NAMES[id] === s.name) ?? 'unknown'
}

function toRow(r: Row, kind: UserKind): AdminStrategyRow {
  const s = read(r.data_json)
  return {
    id: r.id,
    wallet: r.wallet_address,
    walletKind: kind,
    status: safeStatus(r.status),
    what: s ? summarize(s) : 'This strategy could not be read.',
    action: s?.action ?? 'unknown',
    source: s?.source ?? 'unknown',
    template: s ? templateOf(s) : null,
    budgetUsdc: s?.sizing.maxTotalBudget ?? null,
    orders: s?.linked.orders.length ?? 0,
    dcas: s?.linked.dcas.length ?? 0,
    txHashes: hashes(s?.txHashes),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    deleted: Number(r.removed) === 1,
  }
}

const paging = (page: unknown, total: number, per: number) => {
  const pages = Math.max(1, Math.ceil(total / per))
  return { page: Math.min(pages, Math.max(1, Math.floor(Number(page)) || 1)), pages }
}

export async function adminStrategies(
  db: Db,
  q: { chainId: number; status?: string | null; wallet?: string | null; page?: unknown; logPage?: unknown; perPage?: number; cap?: number },
): Promise<AdminStrategies> {
  const per = Math.min(50, Math.max(1, Math.floor(q.perPage ?? 20) || 20))
  const cap = Math.max(1, q.cap ?? ADMIN_STRATEGY_CAP)
  const wallet = (q.wallet ?? '').trim().toLowerCase()
  const status = (STATUSES as readonly string[]).includes(q.status ?? '') ? (q.status as StrategyStatus) : ''

  const [statusRows, deletedRows, logCount, walletCount, rows, profiles] = await Promise.all([
    db`select status, count(*) as n from agent_strategies where chain_id = ${q.chainId} and removed = 0 group by status` as Promise<{ status: string; n: number | string }[]>,
    db`select count(*) as n from agent_strategies where chain_id = ${q.chainId} and removed = 1` as Promise<{ n: number | string }[]>,
    db`select count(*) as n from agent_strategy_logs where chain_id = ${q.chainId}` as Promise<{ n: number | string }[]>,
    db`select count(distinct wallet_address) as n from agent_strategies where chain_id = ${q.chainId} and removed = 0` as Promise<{ n: number | string }[]>,
    db`select id, wallet_address, status, data_json, created_at, updated_at, removed from agent_strategies where chain_id = ${q.chainId} order by updated_at desc, id desc limit ${cap}` as Promise<Row[]>,
    walletProfiles(db),
  ])
  const kindOf = new Map(profiles.map((p) => [p.address, p.kind as UserKind]))
  const kind = (w: string): UserKind => kindOf.get(w) ?? 'unknown'

  const byStatus = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<StrategyStatus, number>
  for (const r of statusRows) if ((STATUSES as readonly string[]).includes(r.status)) byStatus[r.status as StrategyStatus] = Number(r.n)

  const all = rows.map((r) => toRow(r, kind(r.wallet_address)))
  const live = all.filter((r) => !r.deleted)

  const bySource: Record<string, number> = {}
  const byAction: Record<string, number> = {}
  const templates = new Map<string, { total: number; active: number }>()
  const wallets = new Map<string, AdminStrategyWallet>()
  for (const r of live) {
    bySource[r.source] = (bySource[r.source] ?? 0) + 1
    byAction[r.action] = (byAction[r.action] ?? 0) + 1
    if (r.template) {
      const t = templates.get(r.template) ?? { total: 0, active: 0 }
      t.total += 1
      if (r.status === 'active') t.active += 1
      templates.set(r.template, t)
    }
    let w = wallets.get(r.wallet)
    if (!w) wallets.set(r.wallet, (w = { wallet: r.wallet, walletKind: r.walletKind, total: 0, active: 0, paused: 0, completed: 0, other: 0, updatedAt: 0 }))
    w.total += 1
    if (r.status === 'active') w.active += 1
    else if (r.status === 'paused') w.paused += 1
    else if (r.status === 'completed') w.completed += 1
    else w.other += 1
    if (r.updatedAt > w.updatedAt) w.updatedAt = r.updatedAt
  }
  const kinds = new Map<UserKind, { wallets: number; strategies: number }>()
  for (const w of wallets.values()) {
    const k = kinds.get(w.walletKind) ?? { wallets: 0, strategies: 0 }
    k.wallets += 1
    k.strategies += w.total
    kinds.set(w.walletKind, k)
  }

  const matching = all.filter((r) => (status ? r.status === status && !r.deleted : true) && (wallet ? r.wallet === wallet : true))
  const listAt = paging(q.page, matching.length, per)

  // The history page: newest first, for one wallet or all, with each line's strategy described the same way as the list.
  const historyTotal = wallet
    ? Number(((await db`select count(*) as n from agent_strategy_logs where chain_id = ${q.chainId} and wallet_address = ${wallet}`) as { n: number | string }[])[0]?.n ?? 0)
    : Number(logCount[0]?.n ?? 0)
  const histAt = paging(q.logPage, historyTotal, per)
  const offset = (histAt.page - 1) * per
  const logs = (await db`select id, strategy_id, wallet_address, kind, message, meta_json, created_at from agent_strategy_logs
    where chain_id = ${q.chainId} and (${wallet} = '' or wallet_address = ${wallet}) order by created_at desc, id desc limit ${per} offset ${offset}`) as { id: string; strategy_id: string; wallet_address: string; kind: string; message: string; meta_json: string; created_at: number | string | bigint }[]
  const known = new Map(all.map((r) => [r.id, r.what]))
  const missing = [...new Set(logs.map((l) => l.strategy_id))].filter((id) => !known.has(id))
  if (missing.length > 0) {
    const more = (await db`select id, wallet_address, status, data_json, created_at, updated_at, removed from agent_strategies where id in ${db(missing)}`) as Row[]
    for (const r of more) known.set(r.id, toRow(r, kind(r.wallet_address)).what)
  }

  return {
    chainId: q.chainId,
    totals: {
      strategies: STATUSES.reduce((n, s) => n + byStatus[s], 0),
      wallets: Number(walletCount[0]?.n ?? 0),
      deleted: Number(deletedRows[0]?.n ?? 0),
      logs: Number(logCount[0]?.n ?? 0),
      truncated: rows.length >= cap,
    },
    byStatus,
    bySource,
    byAction,
    byTemplate: [...templates].map(([id, v]) => ({ id, name: TEMPLATE_NAMES[id] ?? 'Unknown template', ...v })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
    byWalletKind: [...kinds].map(([k, v]) => ({ kind: k, ...v })).sort((a, b) => b.strategies - a.strategies || a.kind.localeCompare(b.kind)),
    wallets: [...wallets.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, WALLET_ROWS),
    list: { rows: matching.slice((listAt.page - 1) * per, listAt.page * per), page: listAt.page, pages: listAt.pages, total: matching.length },
    history: {
      rows: logs.map((l) => {
        let meta: { txHashes?: unknown } = {}
        try {
          meta = JSON.parse(l.meta_json) as { txHashes?: unknown }
        } catch {
          /* a damaged meta column must not hide the line */
        }
        // Log lines are written by the app, but the browser sends them: anything that looks like a key or a URL secret is removed.
        return { id: l.id, at: Number(l.created_at), wallet: l.wallet_address, strategyId: l.strategy_id, what: known.get(l.strategy_id) ?? 'Deleted strategy', kind: l.kind, message: redactSecrets(l.message), txHashes: hashes(meta.txHashes) }
      }),
      page: histAt.page,
      pages: histAt.pages,
      total: historyTotal,
    },
  }
}
