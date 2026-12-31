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
 * Reading rows back is in restore.ts, so the parts that run everywhere do not carry the parser and the strategy rules.
 */
import type { AgentScope } from '../agent-permission'
import type { AiMeta } from './context'
import type { Intent } from './parser'
import type { Suggestion } from './chat'
import type { PlanFees } from './fees'
import type { Lang } from './lang'
import type { ReportData } from '../report'
import type { Strategy } from './strategy'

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
