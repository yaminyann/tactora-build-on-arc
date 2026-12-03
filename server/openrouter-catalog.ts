/**
 * OpenRouter's public model list, made usable for choosing the Agent's chat model: parsed, searchable, sortable and paged on the
 * server, with a short list of suggestions that favour low cost.
 *
 * What the Agent asks of a model is small and fixed: a ~1,200 token prompt (rules and facts) plus a short message in, a ~150 token JSON
 * answer out, and the answer must be valid JSON. So the best model for it is not the biggest: it is a cheap, fast, non-reasoning one that
 * follows JSON instructions. A "reasoning" model spends many hidden tokens before it answers (slow and dearer), so it is marked and never
 * suggested. The cost shown for every model is what 1,000 Agent messages would cost at its listed price; nothing is guessed beyond that.
 */
export const PROMPT_TOKENS = 1_200
export const ANSWER_TOKENS = 150

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{1,120}$/

export interface CatalogModel {
  id: string
  name: string
  /** Context window in tokens (0 when not listed). */
  context: number
  /** US dollars per million tokens. */
  inPerM: number
  outPerM: number
  free: boolean
  /** Lists JSON output or structured output among its supported parameters. */
  json: boolean
  /** Thinks before answering: slower and dearer for a short task. */
  reasoning: boolean
  /** Dollars for 1,000 Agent messages at this model's price. */
  per1000: number
}

export interface Suggestion {
  model: CatalogModel
  /** Why it is on the list, in plain words. */
  reasons: string[]
}

const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : NaN
}

export const cost1000 = (inPerM: number, outPerM: number) => ((PROMPT_TOKENS * inPerM + ANSWER_TOKENS * outPerM) / 1_000_000) * 1_000

/** Reads the raw /api/v1/models answer. Text-in, text-out models with a readable id and price only. */
export function parseCatalog(raw: unknown): CatalogModel[] {
  const list = (raw as { data?: unknown[] } | null)?.data
  if (!Array.isArray(list)) return []
  const out: CatalogModel[] = []
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue
    const m = item as { id?: unknown; name?: unknown; context_length?: unknown; pricing?: { prompt?: unknown; completion?: unknown }; architecture?: { input_modalities?: unknown; output_modalities?: unknown }; supported_parameters?: unknown }
    if (typeof m.id !== 'string' || !MODEL_ID.test(m.id)) continue
    const inM = num(m.pricing?.prompt) * 1_000_000
    const outM = num(m.pricing?.completion) * 1_000_000
    if (Number.isNaN(inM) || Number.isNaN(outM)) continue
    const outputs = Array.isArray(m.architecture?.output_modalities) ? (m.architecture?.output_modalities as unknown[]) : ['text']
    const inputs = Array.isArray(m.architecture?.input_modalities) ? (m.architecture?.input_modalities as unknown[]) : ['text']
    // Text in and text only out: a model that also produces audio or images is a different tool, not a chat model for short JSON.
    if (outputs.length !== 1 || outputs[0] !== 'text' || !inputs.includes('text')) continue
    const params = Array.isArray(m.supported_parameters) ? (m.supported_parameters as unknown[]).filter((p): p is string => typeof p === 'string') : []
    const id = m.id
    const reasoning = params.includes('reasoning') || params.includes('include_reasoning') || /(^|[/-])(o1|o3|o4)(-|$)|thinking|reasoner|-r1(-|$|:)/i.test(id)
    out.push({
      id,
      name: typeof m.name === 'string' && m.name ? m.name.slice(0, 80) : id,
      context: Number.isFinite(Number(m.context_length)) ? Math.max(0, Math.floor(Number(m.context_length))) : 0,
      inPerM: Number(inM.toFixed(4)),
      outPerM: Number(outM.toFixed(4)),
      free: id.endsWith(':free') || (inM === 0 && outM === 0),
      json: params.includes('structured_outputs') || params.includes('response_format'),
      reasoning,
      per1000: Number(cost1000(inM, outM).toFixed(5)),
    })
  }
  return out
}

/** Names whose makers are known to follow short JSON instructions well. A tie-breaker only. */
const TRUSTED = /^(google\/gemma|google\/gemini|openai\/gpt-4|openai\/gpt-5|openai\/gpt-oss|mistralai\/|meta-llama\/llama-3|qwen\/qwen|anthropic\/claude)/i
const UNSETTLED = /preview|beta|exp(erimental)?\b|alpha|:extended|:nitro|:batch|-online|vision|image|audio|guard|embed|rerank|moderat|toolcall|schematron|coder|math|roleplay|uncensored/i

/**
 * Up to `max` models worth trying for the Agent, cheapest sensible first: the best free ones, then the cheapest paid ones that list JSON output.
 * A model is only suggested when it is not a reasoning model, has at least a 16,000 token context and is not marked preview or experimental.
 */
export function suggest(models: CatalogModel[], max = 6): Suggestion[] {
  const ok = models.filter((m) => !m.reasoning && m.context >= 16_000 && !UNSETTLED.test(m.id))
  // Known makers first: the very cheapest model on the list is often one nobody has heard of, and a trader-facing Agent should not depend on it.
  const known = (m: CatalogModel) => TRUSTED.test(m.id)
  const byCost = (a: CatalogModel, b: CatalogModel) => a.per1000 - b.per1000 || b.context - a.context
  const byJson = (a: CatalogModel, b: CatalogModel) => Number(b.json) - Number(a.json) || b.context - a.context
  const free = [...ok.filter((m) => m.free && known(m)).sort(byJson), ...ok.filter((m) => m.free && !known(m)).sort(byJson)]
  const paid = [...ok.filter((m) => !m.free && m.json && known(m)).sort(byCost), ...ok.filter((m) => !m.free && m.json && !known(m)).sort(byCost)]
  const picked: Suggestion[] = []
  const why = (m: CatalogModel, extra: string[]): string[] => {
    const r = [...extra]
    if (m.json) r.push('Lists JSON output')
    if (m.context >= 100_000) r.push(`${Math.round(m.context / 1000)}k context`)
    if (!m.free) r.push(`about $${m.per1000 < 0.01 ? m.per1000.toFixed(4) : m.per1000.toFixed(3)} per 1,000 messages`)
    return r
  }
  for (const m of free.slice(0, Math.ceil(max / 3))) picked.push({ model: m, reasons: why(m, ['Free (rate limited)']) })
  for (const m of paid) {
    if (picked.length >= max) break
    if (picked.some((p) => p.model.id === m.id)) continue
    picked.push({ model: m, reasons: why(m, [picked.some((p) => !p.model.free) ? 'Low cost' : 'Cheapest paid option']) })
  }
  return picked.slice(0, max)
}

export type CatalogSort = 'cost' | 'name' | 'context'

export interface CatalogQuery {
  q?: string
  sort?: CatalogSort
  onlyFree?: boolean
  onlyJson?: boolean
  /** Hide reasoning models. */
  noReasoning?: boolean
  page?: number
  limit?: number
}

export interface CatalogPage {
  rows: CatalogModel[]
  page: number
  limit: number
  total: number
  pages: number
}

/** Search, filter, sort and cut one page. The server does this so the browser never holds the whole list (about 400 models). */
export function queryCatalog(models: CatalogModel[], q: CatalogQuery = {}): CatalogPage {
  const needle = q.q?.trim().toLowerCase()
  let rows = models.filter((m) => (!needle || m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle)) && (!q.onlyFree || m.free) && (!q.onlyJson || m.json) && (!q.noReasoning || !m.reasoning))
  const sort = q.sort ?? 'cost'
  rows = [...rows].sort((a, b) => (sort === 'name' ? a.id.localeCompare(b.id) : sort === 'context' ? b.context - a.context || a.per1000 - b.per1000 : a.per1000 - b.per1000 || b.context - a.context || a.id.localeCompare(b.id)))
  const limit = Math.min(50, Math.max(1, Math.floor(q.limit ?? 15) || 15))
  const pages = Math.max(1, Math.ceil(rows.length / limit))
  const page = Math.min(Math.max(1, Math.floor(q.page ?? 1) || 1), pages)
  return { rows: rows.slice((page - 1) * limit, page * limit), page, limit, total: rows.length, pages }
}

/** What a day of calls cost, from token counts and a model's listed price. null when the model is not in the list. */
export function costOfTokens(tokensIn: number, tokensOut: number, model: Pick<CatalogModel, 'inPerM' | 'outPerM'> | undefined): number | null {
  if (!model) return null
  return (tokensIn * model.inPerM + tokensOut * model.outPerM) / 1_000_000
}
