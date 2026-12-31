/**
 * Reading the stored conversation back (the other half is messages.ts). Stored data is read defensively: a damaged or
 * unexpected row becomes a plain text message, never a crash. A file of its own because it needs the command parser and the
 * strategy rules, which the chat store loads only when a saved conversation is opened.
 */
import type { AgentScope } from '../agent-permission'
import { cleanAiMeta } from './context'
import { parseCommand } from './parser'
import type { Suggestion } from './chat'
import type { PlanFees } from './fees'
import type { Lang } from './lang'
import type { BarList, Chart, Kpi, ReportData, Stack } from '../report'
import { validateStrategy } from './strategy'
import type { Chip, ConfirmState, Msg, StoredMessage, TableData } from './messages'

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
