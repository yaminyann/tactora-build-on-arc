/**
 * Language-model providers for the Agent chat, chosen by the admin and used with a fallback.
 *
 * Orders and look-ups the Agent can read with its own rules still cost nothing; questions go to the model, with short-lived
 * caching (agent-cache.ts) and a daily budget keeping the cost down. Which model is used is an admin decision:
 *   - one slot switched on: that model is used;
 *   - two slots: the first is tried, and the second answers only if the first fails or times out.
 *
 * API keys live in the server environment (.env), never in this file and never in the browser. The admin page only
 * sees whether a key is present. The choice (provider and model per slot) is kept in a small JSON file in the data
 * directory so it survives restarts.
 *
 * What a model is given and may do is in agent-chat.ts: live page, market and (when allowed) account figures, and in
 * return a short reply, at most one command that must pass the strict command parser, and a suggested order that only
 * fills a form. It cannot send a transaction.
 */
import fs from 'node:fs'
import path from 'node:path'
import { ModelHttpError, askModel, askModelStream, type AgentChatConfig, type AgentChatInput, type AgentChatOutput, type TokenUsage } from './agent-chat'
import { BusyError, ConcurrencyLimit, intFrom } from './limiter'
import type { DocHooks } from './shared-doc'

export type ProviderId = 'openrouter' | 'openai' | 'gemini' | 'custom'

export interface Preset {
  model: string
  label: string
  /** Plain-words cost note. Prices change, so this is a guide and not a quote. */
  cost: string
}

export interface ProviderDef {
  id: ProviderId
  label: string
  baseUrl: string | null
  keyEnv: string
  /** A key is not needed (a local model server). */
  keyless?: boolean
  headers?: Record<string, string>
  signup: string
  note: string
  presets: Preset[]
}

export const PROVIDERS: readonly ProviderDef[] = [
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    keyEnv: 'OPENROUTER_API_KEY',
    headers: { 'x-title': 'Tactora' },
    signup: 'https://openrouter.ai/keys',
    note: 'One key, many models. Models ending in :free cost nothing and are rate-limited.',
    presets: [
      { model: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B (free)', cost: 'Free, limited requests per day' },
      { model: 'google/gemma-4-26b-a4b-it:free', label: 'Gemma 4 26B (free)', cost: 'Free, limited requests per day' },
      { model: 'openai/gpt-4o-mini', label: 'GPT-4o mini', cost: 'About $0.15 in, $0.60 out per million tokens' },
      { model: 'openai/gpt-4.1-nano', label: 'GPT-4.1 nano', cost: 'About $0.10 in, $0.40 out per million tokens' },
      { model: 'google/gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', cost: 'About $0.10 in, $0.40 out per million tokens' },
      { model: 'mistralai/mistral-nemo', label: 'Mistral Nemo', cost: 'About $0.03 in, $0.07 out per million tokens' },
      { model: 'openai/gpt-oss-20b', label: 'gpt-oss 20B', cost: 'About $0.03 in, $0.14 out per million tokens' },
    ],
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    signup: 'https://platform.openai.com/api-keys',
    note: 'Paid per use, no free tier. The small models below cost a fraction of a cent per chat message.',
    presets: [
      { model: 'gpt-4o-mini', label: 'GPT-4o mini', cost: 'About $0.15 in, $0.60 out per million tokens' },
      { model: 'gpt-4.1-nano', label: 'GPT-4.1 nano', cost: 'About $0.10 in, $0.40 out per million tokens' },
      { model: 'gpt-4.1-mini', label: 'GPT-4.1 mini', cost: 'About $0.40 in, $1.60 out per million tokens' },
    ],
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyEnv: 'GEMINI_API_KEY',
    signup: 'https://aistudio.google.com/apikey',
    note: 'The Google AI Studio key has a free tier with daily limits.',
    presets: [
      { model: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', cost: 'Free tier, limited requests per day' },
      { model: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', cost: 'Free tier, limited requests per day' },
    ],
  },
  {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    baseUrl: null,
    keyEnv: 'AGENT_LLM_API_KEY',
    keyless: true,
    signup: 'https://ollama.com',
    note: 'Any OpenAI-compatible endpoint set with AGENT_LLM_URL, for example a local Ollama server. No fee.',
    presets: [{ model: 'llama3.2:3b', label: 'Llama 3.2 3B (local)', cost: 'Free on your own machine' }],
  },
]

export interface Slot {
  provider: ProviderId
  model: string
}

export interface LlmConfig {
  enabled: boolean
  primary: Slot | null
  fallback: Slot | null
  updatedAt: number
}

export const DEFAULT_LLM_CONFIG: LlmConfig = { enabled: false, primary: null, fallback: null, updatedAt: 0 }

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/\-@]{0,99}$/
const providerIds = new Set<string>(PROVIDERS.map((p) => p.id))

function sanitizeSlot(raw: unknown): Slot | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.provider !== 'string' || !providerIds.has(r.provider)) return null
  if (typeof r.model !== 'string' || !MODEL_RE.test(r.model.trim())) return null
  return { provider: r.provider as ProviderId, model: r.model.trim() }
}

/** Reads whatever was stored or sent and keeps only valid values. Never throws. */
export function sanitizeLlmConfig(raw: unknown, now = Date.now()): LlmConfig {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const primary = sanitizeSlot(r.primary)
  let fallback = sanitizeSlot(r.fallback)
  // The same model twice is not a fallback.
  if (primary && fallback && primary.provider === fallback.provider && primary.model === fallback.model) fallback = null
  return { enabled: r.enabled === true && primary !== null, primary, fallback: primary ? fallback : null, updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : now }
}

type Env = Record<string, string | undefined>

export function providerDef(id: ProviderId): ProviderDef {
  return PROVIDERS.find((p) => p.id === id)!
}

/** The API key for a provider from the environment, or undefined. */
export function providerKey(id: ProviderId, env: Env = process.env): string | undefined {
  return env[providerDef(id).keyEnv]?.trim() || undefined
}

export function providerBaseUrl(id: ProviderId, env: Env = process.env): string | null {
  if (id === 'custom') {
    const u = env.AGENT_LLM_URL?.trim().replace(/\/+$/, '')
    return u && /^https?:\/\//.test(u) ? u : null
  }
  return providerDef(id).baseUrl
}

/** Whether a provider can be called right now: it has an endpoint, and a key unless it needs none. */
export function providerReady(id: ProviderId, env: Env = process.env): boolean {
  const def = providerDef(id)
  if (!providerBaseUrl(id, env)) return false
  return def.keyless ? true : Boolean(providerKey(id, env))
}

export function slotToConfig(slot: Slot, env: Env = process.env, timeoutMs = 12_000): AgentChatConfig | null {
  const baseUrl = providerBaseUrl(slot.provider, env)
  if (!baseUrl) return null
  const def = providerDef(slot.provider)
  const apiKey = providerKey(slot.provider, env)
  if (!def.keyless && !apiKey) return null
  // OpenRouter normalises a reasoning effort across models and ignores it for the ones that do not think; other providers may refuse an unknown field.
  const extraBody = slot.provider === 'openrouter' ? { reasoning: { effort: 'low' } } : undefined
  return { baseUrl, apiKey, model: slot.model, dailyCalls: 0, timeoutMs, headers: def.headers, extraBody }
}

/** The configuration used when nobody has chosen one yet: the older AGENT_LLM_URL and AGENT_LLM_MODEL pair, if set. */
export function legacyConfig(env: Env = process.env): LlmConfig {
  const model = env.AGENT_LLM_MODEL?.trim()
  if (!providerBaseUrl('custom', env) || !model) return DEFAULT_LLM_CONFIG
  return sanitizeLlmConfig({ enabled: true, primary: { provider: 'custom', model } })
}

/** The choice of providers, kept in a small JSON file so it survives a restart. */
export class LlmConfigStore {
  private cfg: LlmConfig
  private changed: (() => void) | undefined
  /** True once an admin's choice exists (a saved file, or one received from another replica). A choice that only follows the environment is not shared. */
  private explicit = false

  constructor(
    private readonly file: string,
    private readonly env: Env = process.env,
  ) {
    this.cfg = this.read()
  }

  private read(): LlmConfig {
    try {
      const saved = sanitizeLlmConfig(JSON.parse(fs.readFileSync(this.file, 'utf8')))
      this.explicit = true
      return saved
    } catch {
      return legacyConfig(this.env)
    }
  }

  get(): LlmConfig {
    return this.cfg
  }

  private save(next: LlmConfig): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2))
    fs.renameSync(tmp, this.file)
    this.cfg = next
    this.explicit = true
  }

  set(raw: unknown, now = Date.now()): LlmConfig {
    const next = sanitizeLlmConfig({ ...(typeof raw === 'object' && raw !== null ? raw : {}), updatedAt: now }, now)
    this.save(next)
    this.changed?.()
    return next
  }

  /** Called after every save made here, so the choice can be shared with the other API replicas (server/shared-doc.ts, M2-5). */
  onChange(fn: () => void): void {
    this.changed = fn
  }

  /** The hooks DocSync needs: the choice as text, and how to take a newer one from another replica. */
  sharing(): DocHooks {
    return { read: () => (this.explicit ? JSON.stringify(this.cfg) : null), apply: (raw) => this.save(sanitizeLlmConfig(JSON.parse(raw))) }
  }
}

export interface Attempt {
  slot: Slot
  role: 'primary' | 'fallback'
  ok: boolean
  ms: number
  error?: string
}

export interface ChainResult {
  out: AgentChatOutput | null
  used: Slot | null
  attempts: Attempt[]
  /** Token counts of the answering call, when the provider reported them. */
  usage?: TokenUsage
}

export interface UsageRow {
  provider: ProviderId
  model: string
  calls: number
  failures: number
  lastError: string | null
  /** Sum of the time of every call, for the average. */
  totalMs: number
  tokensIn: number
  tokensOut: number
  lastAt: number
}

/** Calls per provider and model today, so the admin can see what is being used and what fails. */
export class UsageTracker {
  private day = ''
  private rows = new Map<string, UsageRow>()
  constructor(private readonly now: () => number = Date.now) {}

  private roll() {
    const d = new Date(this.now()).toISOString().slice(0, 10)
    if (d !== this.day) {
      this.day = d
      this.rows.clear()
    }
  }

  record(slot: Slot, ok: boolean, error?: string, extra: { ms?: number; usage?: TokenUsage } = {}) {
    this.roll()
    const key = `${slot.provider}:${slot.model}`
    const row = this.rows.get(key) ?? { provider: slot.provider, model: slot.model, calls: 0, failures: 0, lastError: null, totalMs: 0, tokensIn: 0, tokensOut: 0, lastAt: 0 }
    row.calls += 1
    row.totalMs += extra.ms ?? 0
    row.tokensIn += extra.usage?.tokensIn ?? 0
    row.tokensOut += extra.usage?.tokensOut ?? 0
    row.lastAt = this.now()
    if (!ok) {
      row.failures += 1
      row.lastError = error ?? 'failed'
    }
    this.rows.set(key, row)
  }

  snapshot(): { day: string; rows: UsageRow[] } {
    this.roll()
    return { day: this.day, rows: [...this.rows.values()] }
  }
}

function errorText(e: unknown): string {
  const m = e instanceof Error ? e.message : 'failed'
  // Provider error text can echo a request. Keep it short and strip anything that looks like a key.
  return m.replace(/(sk|or|AIza)[-_A-Za-z0-9]{12,}/g, '[key]').slice(0, 160)
}

/** A failure that another attempt right away may not repeat: the provider's own error or a dropped connection. A timeout is not retried (it already waited), and "rate limited" moves on to the fallback instead. */
export function retryable(e: unknown): boolean {
  if (e instanceof ModelHttpError) return e.status >= 500 && e.status <= 504
  return e instanceof TypeError
}

/**
 * Which models are failing right now, so a dead one is not waited for on every message: after three failures in a row it is
 * skipped for half a minute, and after "rate limited" for as long as the provider asks (at most two minutes). It is only
 * skipped while another model can answer instead.
 */
export class ProviderHealth {
  private readonly state = new Map<string, { failures: number; openUntil: number }>()
  constructor(private readonly now: () => number = Date.now) {}

  private key(slot: Slot) {
    return `${slot.provider}:${slot.model}`
  }

  isOpen(slot: Slot): boolean {
    return (this.state.get(this.key(slot))?.openUntil ?? 0) > this.now()
  }

  success(slot: Slot): void {
    this.state.delete(this.key(slot))
  }

  failure(slot: Slot, e?: unknown): void {
    const s = this.state.get(this.key(slot)) ?? { failures: 0, openUntil: 0 }
    s.failures += 1
    if (e instanceof ModelHttpError && e.status === 429) s.openUntil = this.now() + Math.min(120_000, Math.max(5_000, e.retryAfterMs ?? 20_000))
    else if (s.failures >= 3) s.openUntil = this.now() + 30_000
    this.state.set(this.key(slot), s)
  }
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>

export interface ChainOptions {
  env?: Env
  fetchImpl?: Fetch
  usage?: UsageTracker
  timeoutMs?: number
  gate?: ConcurrencyLimit
  onDelta?: (text: string) => void
  signal?: AbortSignal
  /** Skips a model that keeps failing while another can answer. The server keeps one for all requests. */
  health?: ProviderHealth
  /** Further tries of the same model after a dropped connection or a server error (default 1). */
  retries?: number
  retryDelayMs?: number
}

/**
 * How many model calls run at once, all visitors together (AGENT_LLM_MAX_CONCURRENT, default 16), how many may wait (AGENT_LLM_QUEUE,
 * default 64) and for how long (AGENT_LLM_QUEUE_WAIT_MS, default 10 seconds). Beyond that a visitor is told the model is busy at once.
 */
export const llmGate = new ConcurrencyLimit(intFrom(process.env.AGENT_LLM_MAX_CONCURRENT, 16), intFrom(process.env.AGENT_LLM_QUEUE, 64, 0), intFrom(process.env.AGENT_LLM_QUEUE_WAIT_MS, 10_000, 100, 60_000))

/**
 * Asks the chosen model, then the fallback if the first failed. A model that answers with a reply and no command is a
 * success (the user asked a question); only an error, a timeout or an unreadable answer moves on to the fallback. A dropped
 * connection or a server error is tried once more first, and a model that keeps failing is skipped for a while (health).
 */
export async function runChain(cfg: LlmConfig, input: AgentChatInput, opts: ChainOptions = {}): Promise<ChainResult & { busy?: boolean }> {
  const env = opts.env ?? process.env
  const result: ChainResult & { busy?: boolean } = { out: null, used: null, attempts: [] }
  const gate = opts.gate ?? llmGate
  if (!cfg.enabled || !cfg.primary) return result
  let streamed = false
  let used: TokenUsage | undefined
  const slots: { slot: Slot; role: Attempt['role'] }[] = [{ slot: cfg.primary, role: 'primary' }, ...(cfg.fallback ? [{ slot: cfg.fallback, role: 'fallback' as const }] : [])]
  const ready = slots.filter((s) => slotToConfig(s.slot, env, opts.timeoutMs))
  const healthy = opts.health ? ready.filter((s) => !opts.health?.isOpen(s.slot)) : ready
  const skip = new Set(healthy.length ? ready.filter((s) => !healthy.includes(s)) : [])
  for (const entry of slots) {
    if (skip.has(entry)) continue
    const { slot, role } = entry
    const callCfg = slotToConfig(slot, env, opts.timeoutMs)
    const started = Date.now()
    if (!callCfg) {
      const error = `${providerDef(slot.provider).label} has no API key or endpoint on this server`
      result.attempts.push({ slot, role, ok: false, ms: 0, error })
      opts.usage?.record(slot, false, error)
      continue
    }
    for (let attempt = 0; ; attempt += 1) {
      try {
        // One slot in the gate per call. A streamed answer holds it until the last word, so a burst cannot open unbounded connections.
        const out = await gate.run(() =>
          opts.onDelta
            ? askModelStream(
                callCfg,
                input,
                (t) => {
                  streamed = true
                  opts.onDelta?.(t)
                },
                opts.fetchImpl,
                opts.signal,
                (u) => (used = u),
              )
            : askModel(callCfg, input, opts.fetchImpl, (u) => (used = u)),
        )
        if (out) {
          opts.health?.success(slot)
          result.attempts.push({ slot, role, ok: true, ms: Date.now() - started })
          opts.usage?.record(slot, true, undefined, { ms: Date.now() - started, usage: used })
          result.out = out
          result.used = slot
          if (used) result.usage = used
          return result
        }
        // The same question to the same model would read the same way, so an unreadable answer is not retried.
        opts.health?.failure(slot)
        const error = 'the model answer could not be read'
        result.attempts.push({ slot, role, ok: false, ms: Date.now() - started, error })
        opts.usage?.record(slot, false, error, { ms: Date.now() - started, usage: used })
      } catch (e) {
        if (e instanceof BusyError) {
          // The gate is shared by every slot, so the fallback would be refused too: report busy rather than trying it.
          result.busy = true
          return result
        }
        // The visitor left: nothing more is asked, and the model is not blamed for it.
        if (opts.signal?.aborted) return result
        if (!streamed && attempt < (opts.retries ?? 1) && retryable(e)) {
          await new Promise((done) => setTimeout(done, opts.retryDelayMs ?? 400))
          continue
        }
        opts.health?.failure(slot, e)
        const error = errorText(e)
        result.attempts.push({ slot, role, ok: false, ms: Date.now() - started, error })
        opts.usage?.record(slot, false, error, { ms: Date.now() - started })
        // Words already reached the visitor from this model: a second model answering over them would read as two voices.
        if (streamed) return result
      }
      break
    }
  }
  return result
}

/** What the admin page shows for each provider: whether it can be called, never the key itself. */
export function providerOverview(env: Env = process.env) {
  return PROVIDERS.map((p) => ({
    id: p.id,
    label: p.label,
    ready: providerReady(p.id, env),
    keyEnv: p.keyEnv,
    keyless: Boolean(p.keyless),
    keySet: Boolean(providerKey(p.id, env)),
    endpointSet: Boolean(providerBaseUrl(p.id, env)),
    signup: p.signup,
    note: p.note,
    presets: p.presets,
  }))
}

interface OpenRouterModel {
  id?: unknown
  name?: unknown
  context_length?: unknown
  pricing?: { prompt?: unknown; completion?: unknown }
}

/** Free and very cheap OpenRouter models, from its public model list (no key needed). Used for the admin's picker. */
export function pickCheapModels(raw: unknown, limit = 30): { id: string; name: string; perMillion: number; free: boolean }[] {
  const list = (raw as { data?: OpenRouterModel[] } | null)?.data
  if (!Array.isArray(list)) return []
  const out: { id: string; name: string; perMillion: number; free: boolean }[] = []
  for (const m of list) {
    if (typeof m.id !== 'string' || !MODEL_RE.test(m.id)) continue
    const prompt = Number(m.pricing?.prompt)
    const completion = Number(m.pricing?.completion)
    if (!Number.isFinite(prompt) || !Number.isFinite(completion)) continue
    const perMillion = (prompt + completion) * 1e6
    const free = m.id.endsWith(':free') || perMillion === 0
    if (!free && perMillion > 1.2) continue
    if (m.id.includes(':batch') || m.id.includes('image') || m.id.includes('audio')) continue
    if (typeof m.context_length === 'number' && m.context_length < 8000) continue
    out.push({ id: m.id, name: typeof m.name === 'string' ? m.name.slice(0, 80) : m.id, perMillion: Math.round(perMillion * 100) / 100, free })
  }
  return out.sort((a, b) => Number(b.free) - Number(a.free) || a.perMillion - b.perMillion).slice(0, limit)
}
