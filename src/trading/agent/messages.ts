/**
 * The Agent conversation as data: the message types the page draws, and how each one is written to and read back from the
 * backend's chat store. The store keeps plain rows (role, content, metadata); everything the page needs to draw a message again
 * after a reload goes into the metadata.
 *
 * What is saved: what the trader typed, what the agent answered (text, tables, suggestion chips), each order proposal as it
 * was shown, and a short status note when a proposal ends (confirmed, failed, cancelled). What is never saved: the live
 * function that would run a proposal. A proposal loaded from an earlier visit is shown as history and cannot be run, so a stale
 * quote can never be signed; the trader asks again and gets a fresh one.
 *
 * Stored data is read back defensively: a damaged or unexpected row becomes a plain text message, never a crash.
 */
import type { AgentScope } from '../agent-permission'
import { cleanAiMeta, type AiMeta } from './context'
import { parseCommand, type Intent } from './parser'
import type { Suggestion } from './chat'
import type { PlanFees } from './fees'
import type { Lang } from './lang'
import type { BarList, Chart, Kpi, ReportData, Stack } from '../report'
import { validateStrategy, type Strategy } from './strategy'

export type ConfirmState = 'waiting' | 'running' | 'done' | 'failed' | 'cancelled'

export interface Chip {
  label: string
  /** One command of the strict grammar. Sending it goes through the same checks as typing it. */
  command: string
}

export interface TableData {
  head: string[]
  rows: string[][]
  page: number
  pages: number
  total: number
  kind: 'history' | 'fees' | 'data'
}

/** The part of a plan that can be drawn again later. The function that runs it is not part of this. */
export interface PlanSnapshot {
  scope: AgentScope
  title: string
  lines: [string, string][]
  warnings: string[]
  valueUsdc: number | null
  protective?: boolean
  fees?: PlanFees
  builtAt: number
}

export interface ConfirmResult {
  summary: string
  hashes: string[]
}

export type Msg =
  | { id: string; role: 'user'; text: string; /** Spoken into the microphone, then transcribed. Saved as text like any message. */ voice?: true }
  | {
      id: string
      role: 'agent'
      kind: 'text'
      text: string
      lines?: [string, string][]
      linesTitle?: string
      tone?: 'error'
      suggestions?: Suggestion[]
      table?: TableData
      /** KPI tiles, charts and bars, kept as data and drawn as SVG. */
      report?: ReportData
      note?: string
      chips?: Chip[]
      /** Written by the AI: its risk line, suggested order and the live figures it was given. */
      ai?: AiMeta
    }
  | {
      id: string
      role: 'agent'
      kind: 'confirm'
      intent: Intent
      command: string
      plan: PlanSnapshot
      state: ConfirmState
      auto: boolean
      lang: Lang
      progress?: string
      result?: ConfirmResult
      error?: string
      note?: string
    }
  | { id: string; role: 'agent'; kind: 'grant'; pending: string | null; open: boolean }
  /** A strategy read from a sentence (phase proposal) or one just activated (phase created). The live status comes from the saved list, by id. */
  | { id: string; role: 'agent'; kind: 'strategy'; strategy: Strategy; lang: Lang; phase: 'proposal' | 'created'; quote: string }

/**
 * The messages of the current chat: everything after the message "New chat" was pressed on. The thread itself is never cut; if
 * that message is not among the loaded ones, it is older than all of them, so they all belong to the current chat.
 */
export function sinceMark(messages: Msg[], mark: string | null): Msg[] {
  if (!mark) return messages
  const i = messages.findIndex((m) => m.id === mark)
  return i < 0 ? messages : messages.slice(i + 1)
}

/** A message before it has an id. Distributes over the union so each variant keeps its own fields. */
export type NewMsg = Msg extends infer M ? (M extends { id: string } ? Omit<M, 'id'> : never) : never

/** What the store holds and returns. */
export interface StoredMessage {
  id: string
  role: 'user' | 'agent'
  content: string
  metadata: Record<string, unknown>
  createdAt?: number
}

/** 32 hex characters: accepted by the store's id check, and unique enough to make a retry harmless. */
export function newId(): string {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '')
  return Array.from({ length: 4 }, () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')).join('')
}

const TX_HASH = /^0x[0-9a-fA-F]{64}$/

const isStr = (v: unknown): v is string => typeof v === 'string'
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const strArr = (v: unknown): string[] => (Array.isArray(v) ? v.filter(isStr) : [])
const pairs = (v: unknown): [string, string][] => (Array.isArray(v) ? v.filter((p): p is [string, string] => Array.isArray(p) && p.length === 2 && isStr(p[0]) && isStr(p[1])) : [])
const chips = (v: unknown): Chip[] => (Array.isArray(v) ? v.filter((c): c is Chip => isObj(c) && isStr(c.label) && isStr(c.command) && parseCommand(c.command).ok).slice(0, 3) : [])

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const tone3 = (v: unknown): 'up' | 'down' | 'mute' | undefined => (v === 'up' || v === 'down' || v === 'mute' ? v : undefined)

/** A saved report read back defensively: anything that is not the right shape is dropped, and a report with nothing left is no report. */
export function cleanReport(raw: unknown): ReportData | undefined {
  if (!isObj(raw) || !isStr(raw.title) || !(raw.kind === 'pnl' || raw.kind === 'volume' || raw.kind === 'fees' || raw.kind === 'allocation')) return undefined
  const kpis: Kpi[] = Array.isArray(raw.kpis) ? raw.kpis.filter((k): k is Record<string, unknown> => isObj(k) && isStr(k.label) && isStr(k.value)).slice(0, 12).map((k) => ({ label: k.label as string, value: k.value as string, tone: k.tone === 'up' || k.tone === 'down' ? k.tone : undefined, hint: isStr(k.hint) ? k.hint : undefined })) : []
  const charts: Chart[] = Array.isArray(raw.charts)
    ? raw.charts
        .filter((c): c is Record<string, unknown> => isObj(c) && (c.kind === 'line' || c.kind === 'bars') && isStr(c.title) && isStr(c.unit) && Array.isArray(c.points))
        .slice(0, 4)
        .map((c) => ({ kind: c.kind as 'line' | 'bars', title: c.title as string, unit: c.unit as string, points: (c.points as unknown[]).filter((p): p is { x: string; y: number } => isObj(p) && isStr(p.x) && num(p.y)).slice(0, 120).map((p) => ({ x: p.x, y: p.y })) }))
        .filter((c) => c.points.length > 0)
    : []
  const lists: BarList[] = Array.isArray(raw.lists)
    ? raw.lists
        .filter((l): l is Record<string, unknown> => isObj(l) && isStr(l.title) && Array.isArray(l.items))
        .slice(0, 4)
        .map((l) => ({
          title: l.title as string,
          items: (l.items as unknown[])
            .filter((b): b is Record<string, unknown> => isObj(b) && isStr(b.name) && isStr(b.display) && num(b.value) && num(b.share))
            .slice(0, 40)
            .map((b) => ({ name: b.name as string, display: b.display as string, value: b.value as number, share: Math.max(0, Math.min(1, b.share as number)), tone: tone3(b.tone), sub: isStr(b.sub) ? b.sub : undefined })),
        }))
    : []
  const stacks: Stack[] = Array.isArray(raw.stacks)
    ? raw.stacks
        .filter((s): s is Record<string, unknown> => isObj(s) && isStr(s.title) && isStr(s.unit) && Array.isArray(s.parts))
        .slice(0, 4)
        .map((s) => ({ title: s.title as string, unit: s.unit as string, parts: (s.parts as unknown[]).filter((p): p is { name: string; value: number; display: string } => isObj(p) && isStr(p.name) && num(p.value) && isStr(p.display)).slice(0, 8).map((p) => ({ name: p.name, value: p.value, display: p.display })) }))
    : []
  if (kpis.length + charts.length + lists.length + stacks.length === 0) return undefined
  return { kind: raw.kind, title: raw.title, kpis, charts, lists, stacks, notes: strArr(raw.notes).slice(0, 6), spoken: isStr(raw.spoken) ? raw.spoken : '' }
}

/** The row to save for a message, or null for messages that are only for this visit (the permission form). */
export function toStored(m: Msg): { id: string; role: 'user' | 'agent'; content: string; metadata: Record<string, unknown> } | null {
  if (m.role === 'user') return { id: m.id, role: 'user', content: m.text, metadata: m.voice ? { voice: true } : {} }
  if (m.kind === 'grant') return null
  if (m.kind === 'text') {
    const metadata: Record<string, unknown> = { kind: 'text' }
    if (m.lines) metadata.lines = m.lines
    if (m.linesTitle) metadata.linesTitle = m.linesTitle
    if (m.tone) metadata.tone = m.tone
    if (m.suggestions) metadata.suggestions = m.suggestions
    if (m.table) metadata.table = m.table
    if (m.report) metadata.report = m.report
    if (m.note) metadata.note = m.note
    if (m.chips) metadata.chips = m.chips
    if (m.ai) metadata.ai = m.ai
    return { id: m.id, role: 'agent', content: m.text || m.linesTitle || '(no text)', metadata }
  }
  if (m.kind === 'strategy') return { id: m.id, role: 'agent', content: `Strategy: ${m.strategy.name}`.slice(0, 200), metadata: { kind: 'strategy', strategy: m.strategy, lang: m.lang, phase: m.phase, quote: m.quote } }
  return { id: m.id, role: 'agent', content: `Proposal: ${m.plan.title}`, metadata: { kind: 'confirm', command: m.command, plan: m.plan, auto: m.auto, lang: m.lang, note: m.note } }
}

/** The note saved when a proposal ends. It carries the outcome, so the proposal itself is never edited. */
export function statusRow(m: Extract<Msg, { kind: 'confirm' }>): { id: string; role: 'agent'; content: string; metadata: Record<string, unknown> } {
  const text = m.state === 'done' ? `Confirmed: ${m.result?.summary ?? m.plan.title}` : m.state === 'failed' ? `Failed: ${m.error ?? 'nothing was completed'}` : `Not sent: ${m.plan.title}`
  return { id: newId(), role: 'agent', content: text.slice(0, 600), metadata: { kind: 'status', ref: m.id, state: m.state, result: m.result, error: m.error, note: m.note } }
}

function textOf(s: StoredMessage): Msg {
  return { id: s.id, role: 'agent', kind: 'text', text: s.content }
}

/** One stored row back into a message. */
export function fromStored(s: StoredMessage): Msg {
  const md = isObj(s.metadata) ? s.metadata : {}
  if (s.role === 'user') return md.voice === true ? { id: s.id, role: 'user', text: s.content, voice: true } : { id: s.id, role: 'user', text: s.content }
  if (md.kind === 'text') {
    const t = md.table
    const table: TableData | undefined =
      isObj(t) && Array.isArray(t.head) && Array.isArray(t.rows)
        ? { head: strArr(t.head), rows: t.rows.filter(Array.isArray).map((r) => strArr(r)), page: Number(t.page) || 1, pages: Number(t.pages) || 1, total: Number(t.total) || 0, kind: t.kind === 'fees' ? 'fees' : t.kind === 'data' ? 'data' : 'history' }
        : undefined
    const sugg = Array.isArray(md.suggestions) ? (md.suggestions.filter((x): x is Suggestion => isObj(x) && isStr(x.label) && isStr(x.command) && isStr(x.why) && (x.mode === 'run' || x.mode === 'fill'))) : undefined
    return {
      id: s.id,
      role: 'agent',
      kind: 'text',
      text: s.content === '(no text)' ? '' : s.content,
      lines: md.lines ? pairs(md.lines) : undefined,
      linesTitle: isStr(md.linesTitle) ? md.linesTitle : undefined,
      tone: md.tone === 'error' ? 'error' : undefined,
      suggestions: sugg?.length ? sugg : undefined,
      table,
      report: cleanReport(md.report),
      note: isStr(md.note) ? md.note : undefined,
      chips: chips(md.chips).length ? chips(md.chips) : undefined,
      ai: cleanAiMeta(md.ai),
    }
  }
  if (md.kind === 'strategy' && isStr(md.quote)) {
    // Read back through the same validation as any strategy; a row that no longer passes shows as plain text.
    const v = validateStrategy(md.strategy, { quote: md.quote, tokens: [] })
    if (!v.ok) return textOf(s)
    const lang = (['en', 'bn', 'banglish', 'hi', 'hinglish'] as const).find((l) => l === md.lang) ?? 'en'
    return { id: s.id, role: 'agent', kind: 'strategy', strategy: v.strategy, lang, phase: md.phase === 'created' ? 'created' : 'proposal', quote: md.quote }
  }
  if (md.kind === 'confirm' && isStr(md.command) && isObj(md.plan)) {
    const parsed = parseCommand(md.command)
    const p = md.plan
    if (!parsed.ok || !isStr(p.title)) return textOf(s)
    const lang = (['en', 'bn', 'banglish', 'hi', 'hinglish'] as const).find((l) => l === md.lang) ?? 'en'
    return {
      id: s.id,
      role: 'agent',
      kind: 'confirm',
      intent: parsed.intent,
      command: md.command,
      plan: {
        scope: (isStr(p.scope) ? p.scope : 'swap') as AgentScope,
        title: p.title,
        lines: pairs(p.lines),
        warnings: strArr(p.warnings),
        valueUsdc: typeof p.valueUsdc === 'number' ? p.valueUsdc : null,
        protective: p.protective === true ? true : undefined,
        fees: isObj(p.fees) ? (p.fees as unknown as PlanFees) : undefined,
        builtAt: Number(p.builtAt) || 0,
      },
      // A proposal read back from the store has no function to run it, so it is never "waiting": the status note, when there
      // is one, sets the outcome, and without one it shows as an earlier proposal.
      state: 'cancelled',
      auto: md.auto === true,
      lang,
      note: isStr(md.note) ? md.note : undefined,
    }
  }
  return textOf(s)
}

/** Reads a status note's outcome into the proposal it refers to, and hides the note when its proposal is on the page. */
export function foldStatus(rows: StoredMessage[], defaultNote: (lang: Lang) => string): Msg[] {
  const statuses = new Map<string, Record<string, unknown>>()
  for (const r of rows) if (r.role === 'agent' && isObj(r.metadata) && r.metadata.kind === 'status' && isStr(r.metadata.ref)) statuses.set(r.metadata.ref, r.metadata)
  const ids = new Set(rows.map((r) => r.id))
  const out: Msg[] = []
  for (const r of rows) {
    const md = isObj(r.metadata) ? r.metadata : {}
    if (md.kind === 'status' && isStr(md.ref) && ids.has(md.ref)) continue
    const m = fromStored(r)
    if (m.role === 'agent' && m.kind === 'confirm') {
      const st = statuses.get(m.id)
      if (st) {
        const state: ConfirmState = st.state === 'done' ? 'done' : st.state === 'failed' ? 'failed' : 'cancelled'
        const res = isObj(st.result) ? { summary: isStr(st.result.summary) ? st.result.summary : '', hashes: strArr(st.result.hashes).filter((h) => TX_HASH.test(h)) } : undefined
        out.push({ ...m, state, result: state === 'done' ? res : undefined, error: isStr(st.error) ? st.error : undefined, note: isStr(st.note) ? st.note : m.note })
        continue
      }
      out.push({ ...m, note: m.note ?? defaultNote(m.lang) })
      continue
    }
    out.push(m)
  }
  return out
}

/** The last turns as plain text for the language model. Proposals read as one line; tables and fields are left out. */
export function contextOf(messages: Msg[], count = 10): { role: 'user' | 'agent'; content: string }[] {
  const out: { role: 'user' | 'agent'; content: string }[] = []
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text })
    else if (m.kind === 'text' && m.text) out.push({ role: 'agent', content: m.text })
    else if (m.kind === 'confirm') out.push({ role: 'agent', content: `Proposal: ${m.plan.title} (${m.state})` })
    else if (m.kind === 'strategy') out.push({ role: 'agent', content: `Strategy ${m.phase}: ${m.strategy.name}` })
  }
  return out.slice(-count)
}
