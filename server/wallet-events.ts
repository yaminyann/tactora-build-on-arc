/**
 * How people connect to the app, for the admin panel: which kind of wallet (passkey, browser wallet, WalletConnect), and for the passkey
 * wallet whether creating and signing in work, and why not when they do not.
 *
 * The browser reports each event, so this is a usage signal and not proof: anyone could post a made-up report. Nothing here moves money
 * or gives access to anything, and the admin panel labels the numbers "reported by the app". What is stored: the kind of wallet, the
 * action, whether it worked, how long it took, a short fixed error code and the public address. Never an error text, a credential id,
 * a public key, a name a person gave their wallet, or anything typed.
 *
 * Rows live in the agent_events table as kind 'wallet' (provider = wallet kind, model = action, detail = error code), so they share its
 * 30 day retention and its indexes. The one thing kept longer is the kind of each address (wallet_profiles, below), for the user counts.
 */
import type { Db } from './indexer/db'
import { queryEvents, recordEvent, type AgentEvent, type NewAgentEvent } from './agent-events'
import type { UserStat } from './platform-stats'

export const WALLET_KINDS = ['passkey', 'injected', 'walletconnect', 'coinbase', 'other'] as const
export type WalletKind = (typeof WALLET_KINDS)[number]
export const WALLET_ACTIONS = ['connected', 'register', 'login'] as const
export type WalletAction = (typeof WALLET_ACTIONS)[number]
/** The short reasons a passkey step can fail for; anything else is "other". Mirrors src/wallet/passkeyErrors.ts. */
export const WALLET_ERRORS = ['cancelled', 'exists', 'domain', 'unsupported', 'mainnet_policy', 'key_mismatch', 'chain_unsupported', 'owner_not_found', 'key_rejected', 'network', 'circle_error', 'other'] as const
export type WalletError = (typeof WALLET_ERRORS)[number]

const ADDRESS = /^0x[0-9a-fA-F]{40}$/

export type ParsedReport = { ok: true; event: NewAgentEvent } | { ok: false; message: string }

const has = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v)

/** Checks one browser report against the fixed lists. Free text is never accepted: an unknown value is refused, not stored. */
export function parseWalletReport(body: unknown): ParsedReport {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, message: 'Body must be a JSON object.' }
  const b = body as Record<string, unknown>
  if (!has(WALLET_KINDS, b.connector)) return { ok: false, message: `connector must be one of ${WALLET_KINDS.join(', ')}.` }
  if (!has(WALLET_ACTIONS, b.action)) return { ok: false, message: `action must be one of ${WALLET_ACTIONS.join(', ')}.` }
  if (b.action !== 'connected' && b.connector !== 'passkey') return { ok: false, message: 'register and login are passkey steps.' }
  const ok = b.ok !== false
  let detail: string | null = null
  if (!ok) {
    if (b.error !== undefined && !has(WALLET_ERRORS, b.error)) return { ok: false, message: `error must be one of ${WALLET_ERRORS.join(', ')}.` }
    detail = (b.error as WalletError | undefined) ?? 'other'
  }
  let wallet: string | null = null
  if (b.wallet !== undefined && b.wallet !== null) {
    if (typeof b.wallet !== 'string' || !ADDRESS.test(b.wallet)) return { ok: false, message: 'wallet must be a 0x address.' }
    wallet = b.wallet.toLowerCase()
  }
  const ms = typeof b.ms === 'number' && Number.isFinite(b.ms) && b.ms >= 0 && b.ms < 600_000 ? Math.round(b.ms) : null
  return { ok: true, event: { kind: 'wallet', ok, wallet, ms, provider: b.connector, model: b.action, detail } }
}

export function recordWalletReport(db: Db | null | undefined, report: NewAgentEvent): void {
  recordEvent(db, report)
  if (db && report.model === 'connected' && report.ok && report.wallet && ADDRESS.test(report.wallet)) {
    saveWalletProfile(db, report.wallet, report.provider as WalletKind, report.at ?? Date.now()).catch((e: unknown) => {
      console.error('[wallet] could not save the kind of a wallet:', e instanceof Error ? e.message.slice(0, 120) : 'error')
    })
  }
}

// ---- Which wallet is which. The events above are pruned after 30 days; this one row per address stays, so the admin's user counts
// can still tell a passkey wallet from a browser wallet.

export type UserKind = WalletKind | 'unknown'
export const USER_KINDS: readonly UserKind[] = [...WALLET_KINDS, 'unknown']

export interface WalletProfile {
  address: string
  kind: WalletKind
  /** Seconds, like the trade times the indexer stores. */
  firstSeen: number
  lastSeen: number
}

export async function saveWalletProfile(db: Db, address: string, kind: WalletKind, atMs = Date.now()): Promise<void> {
  await db`insert into wallet_profiles (address, kind, first_seen, last_seen) values (${address.toLowerCase()}, ${kind}, ${atMs}, ${atMs})
    on conflict (address) do update set kind = excluded.kind, last_seen = excluded.last_seen`
}

export async function walletProfiles(db: Db, address?: string): Promise<WalletProfile[]> {
  const a = address?.toLowerCase() ?? ''
  const rows = (await db`select address, kind, first_seen, last_seen from wallet_profiles where (${a} = '' or address = ${a})`) as { address: string; kind: string; first_seen: number | string; last_seen: number | string }[]
  return rows.map((r) => ({
    address: r.address,
    kind: has(WALLET_KINDS, r.kind) ? r.kind : 'other',
    firstSeen: Math.floor(Number(r.first_seen) / 1000),
    lastSeen: Math.floor(Number(r.last_seen) / 1000),
  }))
}

export interface WalletCounts {
  /** Every address that traded on this network or connected to the app, counted once. */
  all: number
  traded: number
  /** Connected, but nothing traded on this network. */
  connectedOnly: number
  /** Traded or connected in the last 7 days. */
  active7d: number
  byKind: Record<UserKind, { all: number; traded: number; active7d: number }>
}

/** `traded` maps each trading address (lower case) to the time of its last trade, in seconds. */
export function countWallets(traded: ReadonlyMap<string, number>, profiles: readonly WalletProfile[], nowSec: number): WalletCounts {
  const byKind = Object.fromEntries(USER_KINDS.map((k) => [k, { all: 0, traded: 0, active7d: 0 }])) as WalletCounts['byKind']
  const out: WalletCounts = { all: 0, traded: 0, connectedOnly: 0, active7d: 0, byKind }
  const weekAgo = nowSec - 7 * 86_400
  const count = (kind: UserKind, didTrade: boolean, lastSeen: number) => {
    out.all += 1
    byKind[kind].all += 1
    if (didTrade) {
      out.traded += 1
      byKind[kind].traded += 1
    } else out.connectedOnly += 1
    if (lastSeen >= weekAgo) {
      out.active7d += 1
      byKind[kind].active7d += 1
    }
  }
  const known = new Map(profiles.map((p) => [p.address.toLowerCase(), p]))
  for (const [address, lastTrade] of traded) {
    const p = known.get(address)
    count(p?.kind ?? 'unknown', true, Math.max(lastTrade, p?.lastSeen ?? 0))
  }
  for (const [address, p] of known) if (!traded.has(address)) count(p.kind, false, p.lastSeen)
  return out
}

export type ListedUser = UserStat & { kind: UserKind; traded: boolean }

/**
 * The admin's user list: the traders with the kind of wallet each one connects with, then the wallets that connected but have not
 * traded here. `everyTrader` holds all trading addresses, which can be more than the `top` rows listed.
 */
export function listUsers(top: readonly UserStat[], everyTrader: ReadonlyMap<string, number>, profiles: readonly WalletProfile[]): ListedUser[] {
  const known = new Map(profiles.map((p) => [p.address.toLowerCase(), p]))
  const rows: ListedUser[] = top.map((u) => ({ ...u, kind: known.get(u.address.toLowerCase())?.kind ?? 'unknown', traded: true }))
  for (const [address, p] of known) {
    if (everyTrader.has(address)) continue
    rows.push({ address, orders: 0, filled: 0, dcaPlans: 0, dcaRuns: 0, swaps: 0, volumeUnits: '0', firstSeen: p.firstSeen, lastSeen: p.lastSeen, kind: p.kind, traded: false })
  }
  return rows
}

export interface WalletStats {
  sinceMs: number
  /** Successful connections per kind of wallet, and how many different addresses made them. */
  connectors: { connector: string; connects: number; wallets: number }[]
  /** Different addresses that connected at all. */
  wallets: number
  passkey: {
    register: { total: number; failed: number }
    login: { total: number; failed: number }
    /** Why passkey steps failed, most common first. */
    errors: { code: string; count: number }[]
    avgMs: number | null
    lastOkAt: number | null
    lastFailAt: number | null
  }
  /** Connections per day (UTC), oldest first, for the chart. */
  daily: { day: string; connects: number; passkey: number }[]
  recent: AgentEvent[]
}

const n = (v: unknown) => Number(v ?? 0)

export async function walletStats(db: Db, sinceMs: number, days = 14): Promise<WalletStats> {
  const per = (await db`select provider, count(*) as n, count(distinct wallet) as w from agent_events where kind = 'wallet' and model = 'connected' and ok = 1 and at >= ${sinceMs} group by provider order by n desc`) as { provider: string | null; n: number | string; w: number | string }[]
  const all = (await db`select count(distinct wallet) as w from agent_events where kind = 'wallet' and model = 'connected' and ok = 1 and at >= ${sinceMs} and wallet is not null`) as { w: number | string }[]
  const steps = (await db`select model, count(*) as n, sum(case when ok = 1 then 0 else 1 end) as failed, avg(ms) as avg_ms from agent_events where kind = 'wallet' and provider = 'passkey' and model in ('register', 'login') and at >= ${sinceMs} group by model`) as { model: string; n: number | string; failed: number | string | null; avg_ms: number | string | null }[]
  const errs = (await db`select detail, count(*) as n from agent_events where kind = 'wallet' and provider = 'passkey' and ok = 0 and at >= ${sinceMs} group by detail order by n desc limit 12`) as { detail: string | null; n: number | string }[]
  const last = (await db`select max(case when ok = 1 then at end) as ok_at, max(case when ok = 0 then at end) as fail_at from agent_events where kind = 'wallet' and provider = 'passkey' and model in ('register', 'login')`) as { ok_at: number | string | null; fail_at: number | string | null }[]
  const dayStart = Date.now() - days * 24 * 3_600_000
  const rows = (await db`select at, provider from agent_events where kind = 'wallet' and model = 'connected' and ok = 1 and at >= ${dayStart}`) as { at: number | string; provider: string | null }[]
  const buckets = new Map<string, { connects: number; passkey: number }>()
  for (let i = days - 1; i >= 0; i--) buckets.set(new Date(Date.now() - i * 24 * 3_600_000).toISOString().slice(0, 10), { connects: 0, passkey: 0 })
  for (const r of rows) {
    const b = buckets.get(new Date(Number(r.at)).toISOString().slice(0, 10))
    if (!b) continue
    b.connects += 1
    if (r.provider === 'passkey') b.passkey += 1
  }
  const step = (name: string) => {
    const r = steps.find((x) => x.model === name)
    return { total: n(r?.n), failed: n(r?.failed) }
  }
  let weighted = 0
  let timed = 0
  for (const r of steps) {
    if (r.avg_ms !== null) {
      weighted += Number(r.avg_ms) * n(r.n)
      timed += n(r.n)
    }
  }
  const recent = (await queryEvents(db, { kind: 'wallet', limit: 15 })).rows
  return {
    sinceMs,
    connectors: per.map((p) => ({ connector: p.provider ?? 'other', connects: n(p.n), wallets: n(p.w) })),
    wallets: n(all[0]?.w),
    passkey: {
      register: step('register'),
      login: step('login'),
      errors: errs.map((e) => ({ code: e.detail ?? 'other', count: n(e.n) })),
      avgMs: timed > 0 ? Math.round(weighted / timed) : null,
      lastOkAt: last[0]?.ok_at == null ? null : Number(last[0].ok_at),
      lastFailAt: last[0]?.fail_at == null ? null : Number(last[0].fail_at),
    },
    daily: [...buckets].map(([day, v]) => ({ day, ...v })),
    recent,
  }
}
