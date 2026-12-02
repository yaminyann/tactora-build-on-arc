/**
 * Speech to text for the Agent's microphone button (POST /agent/transcribe).
 *
 * The browser records a short clip and sends it here; the server forwards it to a Whisper endpoint and returns only the text.
 * The audio is held in memory for the length of one request and is never written to disk or to the database. Only the text,
 * once the trader sends it, is saved as their chat message like any typed message.
 *
 * Providers (one is chosen, nothing is sent anywhere until a key is set):
 *   - Groq    whisper-large-v3-turbo   GROQ_API_KEY (free tier, fast). Used whenever its key is set.
 *   - OpenAI  whisper-1                OPENAI_API_KEY. Paid, so it is used only when AGENT_STT_PROVIDER=openai says so,
 *                                      never just because the chat model happens to use the same key.
 *   AGENT_STT_PROVIDER=off turns voice off. AGENT_STT_URL points either provider at another Whisper-compatible endpoint (your own
 *   server, for example). AGENT_STT_MODEL, AGENT_STT_DAILY_CALLS (default 500), AGENT_STT_MAX_SECONDS (default 60).
 *
 * Abuse controls: a per-client rate limit (in index.ts), a daily call budget, a size cap, an audio type allowlist and a timeout.
 * The text that comes back is flattened to one line and cut to the same 300 characters a typed message may have. A clip with no
 * speech in it (Whisper tends to invent "Thank you." for silence) is dropped by its own no-speech scores.
 */
export type SttProvider = 'groq' | 'openai'

export interface VoiceConfig {
  provider: SttProvider
  url: string
  model: string
  apiKey: string
  maxBytes: number
  maxSeconds: number
  timeoutMs: number
  dailyCalls: number
}

type Env = Record<string, string | undefined>

export function loadVoiceConfig(env: Env = process.env): VoiceConfig | null {
  const want = env.AGENT_STT_PROVIDER?.trim().toLowerCase()
  if (want === 'off') return null
  const groq = env.GROQ_API_KEY?.trim()
  const openai = env.OPENAI_API_KEY?.trim()
  const provider: SttProvider | null = want === 'openai' ? (openai ? 'openai' : null) : want === 'groq' ? (groq ? 'groq' : null) : groq ? 'groq' : null
  if (!provider) return null
  const seconds = Math.floor(Number(env.AGENT_STT_MAX_SECONDS ?? 60))
  const maxSeconds = Number.isFinite(seconds) && seconds >= 5 ? Math.min(seconds, 120) : 60
  const daily = Math.floor(Number(env.AGENT_STT_DAILY_CALLS ?? 500))
  return {
    provider,
    url: /^https?:\/\//.test(env.AGENT_STT_URL?.trim() ?? '') ? (env.AGENT_STT_URL as string).trim() : provider === 'groq' ? 'https://api.groq.com/openai/v1/audio/transcriptions' : 'https://api.openai.com/v1/audio/transcriptions',
    model: env.AGENT_STT_MODEL?.trim() || (provider === 'groq' ? 'whisper-large-v3-turbo' : 'whisper-1'),
    apiKey: (provider === 'groq' ? groq : openai) as string,
    // Compressed speech is about 16 KB a second at the most; the cap leaves room for a high bitrate recorder.
    maxBytes: maxSeconds * 32_000,
    maxSeconds,
    timeoutMs: 20_000,
    dailyCalls: Number.isFinite(daily) && daily > 0 ? daily : 500,
  }
}

/** The file extension a Whisper endpoint needs for a recorder's content type, or null when the type is not allowed. */
export function audioExtension(contentType: string | null | undefined): string | null {
  const t = (contentType ?? '').toLowerCase().split(';')[0].trim()
  const map: Record<string, string> = { 'audio/webm': 'webm', 'video/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/x-m4a': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' }
  return map[t] ?? null
}

const SYMBOL = /^[A-Za-z0-9]{1,16}$/
const LANGUAGE = new Set(['en', 'bn', 'hi'])

/** Vocabulary that helps the model spell Tactora's words: command words and the listed token symbols. */
export function voicePrompt(symbols: string[]): string {
  const syms = symbols.filter((s) => SYMBOL.test(s)).slice(0, 20)
  return `Trading commands: buy, sell, limit, stop loss, take profit, trailing stop, OCO, DCA, USDC, balance, orders, history, fees. Tokens: ${syms.join(', ')}.`.slice(0, 400)
}

export const cleanLanguage = (raw: string | null | undefined): string | undefined => (raw && LANGUAGE.has(raw) ? raw : undefined)

/** One line, no control characters, at most 300 characters (the length of a typed message). */
export function cleanTranscript(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
}

/** True when the segments say nobody spoke: every one is very likely silence or noise. */
export function looksSilent(segments: unknown): boolean {
  if (!Array.isArray(segments) || segments.length === 0) return false
  return segments.every((s) => typeof s === 'object' && s !== null && Number((s as { no_speech_prob?: unknown }).no_speech_prob) > 0.6)
}

export interface Transcript {
  text: string
  language: string | null
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>

/** Sends one clip. Returns the text (empty when there was no speech). Throws when the provider fails. */
export async function transcribe(cfg: VoiceConfig, audio: Uint8Array, contentType: string, opts: { symbols?: string[]; language?: string } = {}, fetchImpl: Fetch = fetch): Promise<Transcript> {
  const ext = audioExtension(contentType)
  if (!ext) throw new Error('unsupported audio type')
  const form = new FormData()
  form.append('file', new File([audio as BlobPart], `clip.${ext}`, { type: contentType.split(';')[0].trim() }))
  form.append('model', cfg.model)
  form.append('response_format', 'verbose_json')
  form.append('temperature', '0')
  form.append('prompt', voicePrompt(opts.symbols ?? []))
  if (opts.language) form.append('language', opts.language)
  const res = await fetchImpl(cfg.url, { method: 'POST', headers: { authorization: `Bearer ${cfg.apiKey}` }, body: form, signal: AbortSignal.timeout(cfg.timeoutMs) })
  if (!res.ok) throw new Error(`speech endpoint answered ${res.status}`)
  const data = (await res.json()) as { text?: unknown; language?: unknown; segments?: unknown }
  if (looksSilent(data.segments)) return { text: '', language: null }
  return { text: cleanTranscript(data.text), language: typeof data.language === 'string' ? data.language.slice(0, 24) : null }
}
