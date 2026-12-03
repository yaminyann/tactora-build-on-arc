/**
 * The Agent conversation, one continuous thread per wallet.
 *
 * Every message a wallet sends or receives is kept for good: there is no delete, no edit and no second thread, here or in the
 * API, and nothing in this file removes a row. The page loads the newest messages first (a page of 30) and older ones on
 * request, so opening the Agent costs one indexed read whatever the length of the history. The index
 * (wallet_address, created_at desc) answers both reads without scanning the table.
 *
 * Messages are written once. A client-chosen id makes a retry harmless: the same id again changes nothing.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from './indexer/db'

export type ChatRole = 'user' | 'agent'

export interface ChatMessage {
  id: string
  role: ChatRole
  content: string
  metadata: Record<string, unknown>
  createdAt: number
}

export interface NewChatMessage {
  id?: string
  role: ChatRole
  content: string
  metadata?: Record<string, unknown>
}

/** A message that passed the checks: every field present. */
export interface ParsedMessage {
  id: string
  role: ChatRole
  content: string
  metadata: Record<string, unknown>
}

export const MAX_CONTENT_CHARS = 8_000
export const MAX_METADATA_CHARS = 20_000
export const MAX_BATCH = 20
export const DEFAULT_PAGE = 30
export const MAX_PAGE = 50

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/
const WALLET_RE = /^0x[0-9a-f]{40}$/

export const normalizeWallet = (w: string): string | null => {
  const a = w.trim().toLowerCase()
  return WALLET_RE.test(a) ? a : null
}

/** Checks what a client sent. Returns the cleaned messages, or the reason the whole request is refused. */
export function parseNewMessages(body: unknown): { ok: true; messages: ParsedMessage[] } | { ok: false; message: string } {
  const list = typeof body === 'object' && body !== null ? (body as { messages?: unknown }).messages : undefined
  if (!Array.isArray(list) || list.length === 0) return { ok: false, message: 'messages must be a non-empty array.' }
  if (list.length > MAX_BATCH) return { ok: false, message: `At most ${MAX_BATCH} messages per request.` }
  const out: ParsedMessage[] = []
  for (const raw of list) {
    if (typeof raw !== 'object' || raw === null) return { ok: false, message: 'Each message must be an object.' }
    const m = raw as Record<string, unknown>
    if (m.role !== 'user' && m.role !== 'agent') return { ok: false, message: 'role must be "user" or "agent".' }
    if (typeof m.content !== 'string' || m.content.length === 0) return { ok: false, message: 'content must be a non-empty string.' }
    if (m.content.length > MAX_CONTENT_CHARS) return { ok: false, message: `content is limited to ${MAX_CONTENT_CHARS} characters.` }
    const id = typeof m.id === 'string' && ID_RE.test(m.id) ? m.id : randomUUID()
    let metadata: Record<string, unknown> = {}
    if (m.metadata !== undefined) {
      if (typeof m.metadata !== 'object' || m.metadata === null || Array.isArray(m.metadata)) return { ok: false, message: 'metadata must be an object.' }
      if (JSON.stringify(m.metadata).length > MAX_METADATA_CHARS) return { ok: false, message: 'metadata is too large.' }
      metadata = m.metadata as Record<string, unknown>
    }
    out.push({ id, role: m.role, content: m.content, metadata })
  }
  return { ok: true, messages: out }
}

interface Row {
  id: string
  role: string
  content: string
  metadata_json: string
  created_at: number | string | bigint
}

const toMessage = (r: Row): ChatMessage => {
  let metadata: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(r.metadata_json)
    if (typeof parsed === 'object' && parsed !== null) metadata = parsed as Record<string, unknown>
  } catch {
    /* a damaged metadata column must not hide the message */
  }
  return { id: r.id, role: r.role === 'user' ? 'user' : 'agent', content: r.content, metadata, createdAt: Number(r.created_at) }
}

/** Saves messages for a wallet. Order inside one request is kept: each gets a later timestamp than the one before. */
export async function appendMessages(db: Db, wallet: string, messages: ParsedMessage[], now: () => number = Date.now): Promise<{ saved: number }> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  let t = now()
  let saved = 0
  for (const m of messages) {
    const res = (await db`insert into chat_messages (id, wallet_address, role, content, metadata_json, created_at)
      values (${m.id}, ${w}, ${m.role}, ${m.content}, ${JSON.stringify(m.metadata)}, ${t})
      on conflict (id) do nothing`) as { count?: number; affectedRows?: number } & unknown[]
    // A retry of a message that is already stored changes nothing and is not counted.
    const changed = typeof res?.count === 'number' ? res.count : typeof res?.affectedRows === 'number' ? res.affectedRows : 1
    if (changed > 0) saved += 1
    t += 1
  }
  return { saved }
}

/** A cursor is "<created_at>:<id>" of the oldest message already shown. */
export function parseCursor(raw: string | null | undefined): { at: number; id: string } | null {
  if (!raw) return null
  const i = raw.indexOf(':')
  if (i < 1) return null
  const at = Number(raw.slice(0, i))
  const id = raw.slice(i + 1)
  return Number.isFinite(at) && at >= 0 && ID_RE.test(id) ? { at, id } : null
}

export const cursorOf = (m: ChatMessage) => `${m.createdAt}:${m.id}`

/**
 * The newest `limit` messages, or the `limit` before `before`. Returned oldest first so the page can append them as they read.
 * `next` is the cursor for the next older page, or null when there is nothing older.
 */
export async function latestMessages(db: Db, wallet: string, limit: number = DEFAULT_PAGE, before?: string | null): Promise<{ messages: ChatMessage[]; next: string | null }> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  const n = Math.min(MAX_PAGE, Math.max(1, Math.floor(limit) || DEFAULT_PAGE))
  const cur = parseCursor(before)
  // One extra row says whether anything older exists, without a second query.
  const rows = (cur
    ? await db`select id, role, content, metadata_json, created_at from chat_messages
        where wallet_address = ${w} and (created_at < ${cur.at} or (created_at = ${cur.at} and id < ${cur.id}))
        order by created_at desc, id desc limit ${n + 1}`
    : await db`select id, role, content, metadata_json, created_at from chat_messages
        where wallet_address = ${w} order by created_at desc, id desc limit ${n + 1}`) as Row[]
  const more = rows.length > n
  const page = rows.slice(0, n).map(toMessage).reverse()
  return { messages: page, next: more && page.length > 0 ? cursorOf(page[0]) : null }
}

/** The last few messages, oldest first: what the language model gets as context instead of the whole history. */
export async function recentContext(db: Db, wallet: string, count = 12): Promise<ChatMessage[]> {
  const { messages } = await latestMessages(db, wallet, Math.min(MAX_PAGE, Math.max(1, count)))
  return messages
}

/** Counts and times for one wallet's conversation, never what was said. */
export async function chatStatsFor(db: Db, wallet: string): Promise<{ messages: number; voice: number; firstAt: number | null; lastAt: number | null }> {
  const w = normalizeWallet(wallet)
  if (!w) throw new Error('invalid wallet address')
  const rows = (await db`select count(*) as n, min(created_at) as first_at, max(created_at) as last_at, sum(case when metadata_json like ${'%"voice":true%'} then 1 else 0 end) as voice from chat_messages where wallet_address = ${w}`) as { n: number | string; first_at: number | string | null; last_at: number | string | null; voice: number | string | null }[]
  const r = rows[0]
  return { messages: Number(r?.n ?? 0), voice: Number(r?.voice ?? 0), firstAt: r?.first_at == null ? null : Number(r.first_at), lastAt: r?.last_at == null ? null : Number(r.last_at) }
}
