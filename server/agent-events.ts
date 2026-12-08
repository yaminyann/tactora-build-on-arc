/**
 * The persistent record of what the Agent's backend did, for the admin panel: every model call, voice clip, self-test and admin
 * action, one row each, with who (the wallet, when signed in), whether it worked, how long it took, which model and how many tokens.
 *
 * What is never stored: the text anyone typed or said, the audio, a model's reply, or any key. A row says "a chat model call by wallet
 * 0x12.. through openrouter/some-model took 840 ms and used 1,180 tokens". Rows older than 30 days are deleted.
 *
 * Writes are fire and forget (a database hiccup must never fail a chat), and reads are paged on the server with the indexes on
 * (at desc), (kind, at desc) and (wallet, at desc), added in schema version 5.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from './indexer/db'

export type EventKind = 'chat' | 'voice' | 'test' | 'admin' | 'error' | 'wallet'

export interface AgentEvent {
  id: string
  at: number
  kind: EventKind
  wallet: string | null
  ok: boolean
  ms: number | null
  provider: string | null
  model: string | null
  stream: boolean
  lang: string | null
  tokensIn: number | null
  tokensOut: number | null
  /** A short machine-written note (an error class, an admin action). Never user text. */
  detail: string | null
}

export type NewAgentEvent = Partial<Omit<AgentEvent, 'id' | 'at' | 'kind' | 'ok'>> & { kind: EventKind; ok: boolean; at?: number }

export const RETENTION_MS = 30 * 24 * 3_600_000

const clip = (s: string | null | undefined, n: number) => (s ? s.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, n) : null)
const WALLET = /^0x[0-9a-fA-F]{40}$/

/** Saves one event. Never throws and never waits for the caller: the chat does not care whether the log write worked. */
export function recordEvent(db: Db | null | undefined, e: NewAgentEvent): void {
  if (!db) return
  const wallet = e.wallet && WALLET.test(e.wallet) ? e.wallet.toLowerCase() : null
  void (async () => {
    try {
      await db`insert into agent_events (id, at, kind, wallet, ok, ms, provider, model, stream, lang, tokens_in, tokens_out, detail)
        values (${randomUUID()}, ${e.at ?? Date.now()}, ${e.kind}, ${wallet}, ${e.ok ? 1 : 0}, ${e.ms ?? null}, ${clip(e.provider, 40)}, ${clip(e.model, 120)}, ${e.stream ? 1 : 0}, ${clip(e.lang, 16)}, ${e.tokensIn ?? null}, ${e.tokensOut ?? null}, ${clip(e.detail, 300)})`
    } catch (err) {
      console.error('[agent-events] could not save an event:', err instanceof Error ? err.message.slice(0, 120) : 'error')
    }
  })()
}

interface Row {
  id: string
  at: number | string | bigint
  kind: string
  wallet: string | null
  ok: number | boolean
  ms: number | null
  provider: string | null
  model: string | null
  stream: number | boolean
  lang: string | null
  tokens_in: number | null
  tokens_out: number | null
  detail: string | null
}

const toEvent = (r: Row): AgentEvent => ({
  id: r.id,
  at: Number(r.at),
  kind: (['chat', 'voice', 'test', 'admin', 'error', 'wallet'].includes(r.kind) ? r.kind : 'error') as EventKind,
  wallet: r.wallet,
  ok: Number(r.ok) === 1 || r.ok === true,
  ms: r.ms === null ? null : Number(r.ms),
  provider: r.provider,
  model: r.model,
  stream: Number(r.stream) === 1 || r.stream === true,
  lang: r.lang,
  tokensIn: r.tokens_in === null ? null : Number(r.tokens_in),
  tokensOut: r.tokens_out === null ? null : Number(r.tokens_out),
  detail: r.detail,
})

export interface EventQuery {
  kind?: EventKind
  /** Only failures (false), only successes (true), or both (undefined). */
  ok?: boolean
  /** Part of a wallet address. */
  wallet?: string
  page?: number
  limit?: number
}

export interface EventPage {
  rows: AgentEvent[]
  page: number
  limit: number
  total: number
  pages: number
}

const KINDS = new Set(['chat', 'voice', 'test', 'admin', 'error', 'wallet'])

/** Newest first. Every condition is a bound value, so nothing typed in the admin panel is ever part of the SQL text. */
export async function queryEvents(db: Db, q: EventQuery = {}): Promise<EventPage> {
  const kind = q.kind && KINDS.has(q.kind) ? q.kind : ''
  const okFilter = q.ok === undefined ? -1 : q.ok ? 1 : 0
  const wallet = (q.wallet ?? '').toLowerCase().replace(/[^0-9a-fx]/g, '').slice(0, 42)
  const like = `%${wallet}%`
  const limit = Math.min(100, Math.max(1, Math.floor(q.limit ?? 20) || 20))
  // A search made only of characters a wallet cannot contain finds nothing (it must not quietly mean "everything").
  if ((q.wallet ?? '').trim() !== '' && wallet === '') return { rows: [], page: 1, limit, total: 0, pages: 1 }
  const t = (await db`select count(*) as n from agent_events where (${kind} = '' or kind = ${kind}) and (${okFilter} < 0 or ok = ${okFilter}) and (${wallet} = '' or wallet like ${like})`) as { n: number | string }[]
  const total = Number(t[0]?.n ?? 0)
  const pages = Math.max(1, Math.ceil(total / limit))
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1) || 1), pages)
  const rows = (await db`select * from agent_events where (${kind} = '' or kind = ${kind}) and (${okFilter} < 0 or ok = ${okFilter}) and (${wallet} = '' or wallet like ${like})
    order by at desc limit ${limit} offset ${(page - 1) * limit}`) as Row[]
  return { rows: rows.map(toEvent), page, limit, total, pages }
}

export interface ModelUsage {
  provider: string
  model: string
  calls: number
  failures: number
  avgMs: number | null
  tokensIn: number
  tokensOut: number
}

export interface EventStats {
  sinceMs: number
  byKind: Record<string, { total: number; failed: number; avgMs: number | null }>
  models: ModelUsage[]
  wallets: number
}

/** Totals since `sinceMs`, per kind and per model. One grouped read each, so it stays cheap on a big table. */
export async function eventStats(db: Db, sinceMs: number): Promise<EventStats> {
  const kinds = (await db`select kind, count(*) as n, sum(case when ok = 1 then 0 else 1 end) as failed, avg(ms) as avg_ms from agent_events where at >= ${sinceMs} and kind <> 'wallet' group by kind`) as { kind: string; n: number | string; failed: number | string | null; avg_ms: number | string | null }[]
  const models = (await db`select provider, model, count(*) as n, sum(case when ok = 1 then 0 else 1 end) as failed, avg(ms) as avg_ms, sum(coalesce(tokens_in, 0)) as tin, sum(coalesce(tokens_out, 0)) as tout
    from agent_events where at >= ${sinceMs} and kind in ('chat', 'test') and model is not null group by provider, model order by n desc`) as { provider: string; model: string; n: number | string; failed: number | string | null; avg_ms: number | string | null; tin: number | string | null; tout: number | string | null }[]
  const w = (await db`select count(distinct wallet) as n from agent_events where at >= ${sinceMs} and wallet is not null and kind <> 'wallet'`) as { n: number | string }[]
  return {
    sinceMs,
    byKind: Object.fromEntries(kinds.map((k) => [k.kind, { total: Number(k.n), failed: Number(k.failed ?? 0), avgMs: k.avg_ms === null ? null : Math.round(Number(k.avg_ms)) }])),
    models: models.map((m) => ({ provider: m.provider ?? '', model: m.model, calls: Number(m.n), failures: Number(m.failed ?? 0), avgMs: m.avg_ms === null ? null : Math.round(Number(m.avg_ms)), tokensIn: Number(m.tin ?? 0), tokensOut: Number(m.tout ?? 0) })),
    wallets: Number(w[0]?.n ?? 0),
  }
}

/** Deletes rows past the retention window. Returns how many went. */
export async function pruneEvents(db: Db, now = Date.now()): Promise<number> {
  const res = (await db`delete from agent_events where at < ${now - RETENTION_MS}`) as { count?: number; affectedRows?: number }
  return Number(res?.count ?? res?.affectedRows ?? 0)
}

/** What the agent log holds about one wallet since `sinceMs`: counts per kind, failures, average time and the last time. No text, no audio. */
export async function walletEventStats(db: Db, wallet: string, sinceMs: number): Promise<{ total: number; failed: number; byKind: Record<string, number>; avgMs: number | null; lastAt: number | null }> {
  const w = wallet.toLowerCase()
  if (!WALLET.test(w)) throw new Error('invalid wallet address')
  const kinds = (await db`select kind, count(*) as n, sum(case when ok = 1 then 0 else 1 end) as failed, avg(ms) as avg_ms, max(at) as last_at from agent_events where wallet = ${w} and at >= ${sinceMs} and kind <> 'wallet' group by kind`) as { kind: string; n: number | string; failed: number | string | null; avg_ms: number | string | null; last_at: number | string | null }[]
  let total = 0
  let failed = 0
  let weighted = 0
  let timed = 0
  let lastAt: number | null = null
  for (const k of kinds) {
    const n = Number(k.n)
    total += n
    failed += Number(k.failed ?? 0)
    if (k.avg_ms !== null) {
      weighted += Number(k.avg_ms) * n
      timed += n
    }
    const at = k.last_at === null ? null : Number(k.last_at)
    if (at !== null && (lastAt === null || at > lastAt)) lastAt = at
  }
  return { total, failed, byKind: Object.fromEntries(kinds.map((k) => [k.kind, Number(k.n)])), avgMs: timed > 0 ? Math.round(weighted / timed) : null, lastAt }
}
