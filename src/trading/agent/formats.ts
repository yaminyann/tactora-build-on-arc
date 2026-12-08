/**
 * Answer formats: the person says how they want an answer ("as a table", "in bullets", "as json", "short", "step by step") and the
 * Agent presents the same real data that way.
 *
 * Two small, pure steps:
 *  - extractFormat()  finds the wording in the message (English, Banglish, Hindi and Hinglish) and takes it out, so what is left is
 *                     an ordinary request for the normal parser ("show my orders as json" is the command "show my orders");
 *  - applyFormat()    rewrites an answer's data into the chosen shape. It only rearranges what the engine returned: a value that
 *                     was not in the answer cannot appear, and a format never changes what an action would do.
 *
 * Also here: what the wallet will ask for a proposal (walletPrompt) and the steps of a proposal in order (executionSteps), so
 * signing is explained in plain words next to the terms.
 */
import type { ReportData } from '../report'

export type OutputFormat = 'table' | 'bullets' | 'summary' | 'json' | 'steps'

export interface FormatTable {
  head: string[]
  rows: string[][]
  page: number
  pages: number
  total: number
  kind: 'history' | 'fees' | 'data'
}

/** The parts of an answer that formatting reads and writes. The engine's own answer type has these fields too. */
export interface FormattableAnswer {
  lines: [string, string][]
  text?: string
  table?: FormatTable
  note?: string
  report?: ReportData
  spoken?: string
}

const PATTERNS: [OutputFormat, RegExp][] = [
  ['json', /\b(?:as|in|into|to|with)\s+(?:a\s+|the\s+)?(?:json|code|raw data)(?:\s+(?:format|object|block))?\b|\bjson(?:\s+(?:format|output|object))?\b|\bjson\s+(?:e|mein|me)\b/gi],
  ['table', /\b(?:as|in|into|to|with|using)\s+(?:a\s+|the\s+)?(?:table|tabular|spreadsheet|grid)(?:\s+(?:format|form|view))?\b|\btable\s+(?:format|form|view)\b|\b(?:tabulate|tabular)\b|\btable\s+(?:e|mein|me|te)\b/gi],
  ['steps', /\b(?:step[\s-]*by[\s-]*step|walk me through(?: it)?|numbered(?: steps| list)?|one by one|in steps)\b|\bstep\s+(?:e|mein|me)\b/gi],
  ['bullets', /\b(?:as|in|into|with)\s+(?:a\s+|the\s+)?(?:bullet[\s-]*points?|bullets?|points|list|checklist)\b|\bbullet(?:ed)?(?:\s+points?|\s+list)?\b|\bbullet\s+(?:e|mein|me)\b/gi],
  ['summary', /\b(?:in short|in brief|briefly|short(?:ly)?(?:\s+(?:answer|summary|version))?|summar(?:y|ise|ize)|tl;?dr|one[\s-]*line(?:r)?|in (?:a )?(?:sentence|few words)|concise(?:ly)?|quick(?:ly)?(?:\s+summary)?)\b|\b(?:songkhepe|sonkhepe|sankshep(?:\s+mein)?|sankhep(?:\s+mein)?|chhoto kore|chhoto)\b/gi],
]

/** A request that is only a format ("as a table", "make it json"): it means "show the last answer that way". */
const FORMAT_ONLY = /^(?:please\s+|can you\s+|could you\s+)?(?:show|give|make|put|convert|display|print|send|do|redo|format|present|write|turn|change)?\s*(?:it|that|this|them|the same|that again|again|me)?\s*(?:please|pls)?$/i

export interface Extracted {
  /** The message with the format wording taken out. Never empty unless the whole message was only a format. */
  text: string
  format: OutputFormat | null
  /** The whole message was only a format request: reformat the previous answer. */
  reformatLast: boolean
}

export function extractFormat(raw: string): Extracted {
  let text = raw.trim()
  let format: OutputFormat | null = null
  for (const [id, re] of PATTERNS) {
    re.lastIndex = 0
    if (re.test(text)) {
      re.lastIndex = 0
      format ??= id
      text = text.replace(re, ' ')
    }
  }
  if (!format) return { text: raw.trim(), format: null, reformatLast: false }
  // What is left is tidied: stray joiners and punctuation where the wording used to be.
  text = text
    .replace(/\b(?:and|also|please|pls|plz|kindly)\s*$/i, '')
    .replace(/^\s*(?:and|also|then)\b/i, '')
    .replace(/\s*[,;:]\s*$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  const reformatLast = text === '' || FORMAT_ONLY.test(text)
  return { text: reformatLast ? '' : text, format, reformatLast }
}

// ---------------------------------------------------------------- applying a format

const clean = (s: string) => s.replace(/\s+/g, ' ').trim()

/** The answer's data as rows of cells: its table, else its label/value lines, else a report's tiles and lists. Null when there is none. */
export function answerRows(a: FormattableAnswer): { head: string[]; rows: string[][] } | null {
  if (a.table && a.table.rows.length > 0) return { head: a.table.head, rows: a.table.rows }
  if (a.lines.length > 0) return { head: ['Item', 'Value'], rows: a.lines.map(([k, v]) => [k, v]) }
  if (a.report) {
    const rows: string[][] = a.report.kpis.map((k) => [k.label, k.value])
    for (const l of a.report.lists) for (const b of l.items) rows.push([`${l.title}: ${b.name}`, b.display])
    return rows.length > 0 ? { head: ['Item', 'Value'], rows } : null
  }
  return null
}

function toJson(a: FormattableAnswer, data: { head: string[]; rows: string[][] }): string {
  const twoColumn = data.head.length === 2 && data.head[0] === 'Item'
  const body = twoColumn
    ? Object.fromEntries(data.rows.map(([k, v]) => [k, v]))
    : data.rows.map((r) => Object.fromEntries(data.head.map((h, i) => [h || `col${i + 1}`, r[i] ?? null])))
  const doc: Record<string, unknown> = a.text ? { title: a.text, data: body } : { data: body }
  if (a.note) doc.note = a.note
  return JSON.stringify(doc, null, 2)
}

function oneLine(a: FormattableAnswer, data: { head: string[]; rows: string[][] }): string {
  const twoColumn = data.head.length === 2 && data.head[0] === 'Item'
  if (twoColumn) {
    const shown = data.rows.slice(0, 4).map(([k, v]) => `${k}: ${v}`)
    const more = data.rows.length > 4 ? ` (and ${data.rows.length - 4} more)` : ''
    return `${a.text ? a.text + '. ' : ''}${shown.join('; ')}${more}.`
  }
  // A table: its first rows, the first cells that carry a name.
  const col = nameColumn(data.head)
  const rows = data.rows.slice(0, 3).map((r) => r.filter((_, i) => i !== col && r[i] && r[i] !== '-').slice(0, 2).join(', '))
  const names = data.rows.slice(0, 3).map((r) => r[col])
  const parts = names.map((n, i) => `${n} (${rows[i]})`)
  return `${a.text ? a.text + ': ' : ''}${parts.join('; ')}${data.rows.length > 3 ? `, and ${data.rows.length - 3} more` : ''}.`
}

/** The column that names each row (the pair, the metric, the type), or the first one. */
function nameColumn(head: string[]): number {
  const i = head.findIndex((h) => /pair|asset|token|name|metric|type|date/i.test(h))
  return i >= 0 ? i : head.findIndex((h) => h !== '#') >= 0 ? head.findIndex((h) => h !== '#') : 0
}

/** Writes a Markdown pipe table, which the chat draws as a table. */
export function pipeTable(head: string[], rows: string[][]): string {
  const cell = (s: string) => clean(s).replace(/\|/g, '/')
  return [`| ${head.map(cell).join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${head.map((_, i) => cell(r[i] ?? '-')).join(' | ')} |`)].join('\n')
}

/**
 * The answer in the shape asked for. An answer with no data (a sentence, an error) is returned unchanged, and a format that does
 * not suit the data falls back to the default view rather than to something invented.
 */
export function applyFormat(a: FormattableAnswer, format: OutputFormat | null): FormattableAnswer {
  if (!format) return a
  const data = answerRows(a)
  if (!data) return a
  const title = a.text ?? ''
  switch (format) {
    case 'table': {
      // Already a table: leave it (its pager and wording stay). Otherwise label/value lines and report tiles become one.
      if (a.table && a.table.rows.length > 0) return { ...a, report: undefined }
      return { ...a, lines: [], report: undefined, table: { head: data.head, rows: data.rows, page: 1, pages: 1, total: data.rows.length, kind: 'data' } }
    }
    case 'bullets': {
      const twoColumn = data.head.length === 2 && data.head[0] === 'Item'
      const col = nameColumn(data.head)
      const items = data.rows.map((r) => {
        if (twoColumn) return `- **${clean(r[0])}:** ${clean(r[1])}`
        const rest = data.head.map((h, i) => [h, r[i] ?? ''] as const).filter(([h, v], i) => i !== col && h !== '#' && v && v !== '-').slice(0, 5)
        return `- **${clean(r[col] ?? '')}:** ${rest.map(([h, v]) => `${h} ${clean(v)}`).join(', ')}`
      })
      return { ...a, lines: [], table: undefined, report: undefined, text: [title, items.join('\n')].filter(Boolean).join('\n\n') }
    }
    case 'steps': {
      const twoColumn = data.head.length === 2 && data.head[0] === 'Item'
      const items = data.rows.map((r, i) => (twoColumn ? `${i + 1}. ${clean(r[0])}: ${clean(r[1])}` : `${i + 1}. ${r.filter(Boolean).map(clean).join(', ')}`))
      return { ...a, lines: [], table: undefined, report: undefined, text: [title, items.join('\n')].filter(Boolean).join('\n\n') }
    }
    case 'summary':
      return { ...a, lines: [], table: undefined, report: undefined, text: oneLine(a, data), note: a.note }
    case 'json':
      return { ...a, lines: [], table: undefined, report: undefined, text: '```json\n' + toJson(a, data) + '\n```', note: undefined }
  }
}

// ---------------------------------------------------------------- signing, explained

/** The part of a plan that tells how it will be sent. */
interface PlanLike {
  title: string
  lines: [string, string][]
  warnings?: string[]
}

/**
 * What the wallet will ask for this proposal, in plain words. A gasless plan names itself on its "Network fee" line (the engine adds
 * that line only when the relayer covers it), so the text follows the plan and cannot disagree with it.
 */
export function walletPrompt(plan: PlanLike): { headline: string; detail: string } {
  const gasless = plan.lines.some(([k, v]) => /network fee/i.test(k) && /gasless/i.test(v))
  return gasless
    ? { headline: 'One gasless signature', detail: 'Your wallet shows a signature request, not a transaction. Tactora sends it and pays the network fee. Nothing is sent from your wallet and the signature cannot be used for anything else.' }
    : { headline: 'A normal wallet transaction', detail: 'Your wallet asks you to confirm each transaction (an approval first when the token needs one) and the network fee is paid in USDC from your wallet. You can reject any prompt and nothing happens.' }
}

/** The proposal's life in order, for "step by step". Honest about what is checked before, what you sign, and what is read back after. */
export function executionSteps(plan: PlanLike): string[] {
  const prompt = walletPrompt(plan)
  return [
    `**Check the terms.** ${plan.lines.slice(0, 3).map(([k, v]) => `${k}: ${v}`).join('; ')}.`,
    ...(plan.warnings && plan.warnings.length > 0 ? [`**Read the warnings.** ${plan.warnings.slice(0, 2).join(' ')}`] : []),
    `**Approve in your wallet.** ${prompt.headline}. ${prompt.detail}`,
    '**It is sent.** I show the progress as it runs, and the order is only created if the contract accepts it.',
    '**Read back.** I show the result with the transaction link so you can check it on the explorer.',
  ]
}
