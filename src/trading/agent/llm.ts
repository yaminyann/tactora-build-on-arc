/**
 * Client for the Agent's AI (POST /api/agent-chat). The backend decides whether it is on. Questions go to it; typed
 * commands and plain trade sentences are read by the built-in rules (useAgentSession.ts). The answer is text plus at most
 * one command, follow-up buttons, a risk line and a suggested order, and every command is checked again here with the same
 * strict parser before it is used. A suggested order only fills a form or a readback.
 *
 * What is sent: the message, the token symbols, the quote currency, the network, the detected language, the last few turns
 * of the conversation (at most 10, each cut to 300 characters), where the trader is (page, coin, watchlist, settings) and,
 * with their consent (Agent options, on by default), a rounded summary of their portfolio (context.ts). Never an address or
 * a key. The market figures are added by the server from its own data. A signed-in wallet's history is read by the server
 * from its own database instead, so it cannot be forged.
 */
import { cleanAiMeta, type AccountSnapshot, type AiMeta, type PageView } from './context'
import { parseCommand } from './parser'
import type { Lang } from './lang'

export interface ModelAnswer extends AiMeta {
  reply: string
  command: string | null
  suggestions: { label: string; command: string }[]
}

export interface ModelContext {
  language?: Lang
  history?: { role: 'user' | 'agent'; content: string }[]
  /** The wallet sign-in token, when there is one: the server then uses the saved conversation as the context. */
  token?: string | null
  /** The message "New chat" was pressed on: the server leaves it and everything before it out of the context. */
  after?: string | null
  /** Where the trader is: page, coin on screen, watchlist and settings. */
  page?: PageView
  /** Rounded holdings, orders and results; left out when the trader switched sharing off. */
  account?: AccountSnapshot
}

const MODEL_TIMEOUT_MS = 45_000
/** What the server accepts as a symbol: one odd entry in the token registry must not get the whole question refused. */
const SYMBOL = /^[A-Za-z0-9]{1,16}$/

const body = (text: string, tokens: string[], quote: string, network: 'arc' | undefined, ctx: ModelContext, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    text: text.slice(0, 300),
    tokens: tokens.filter((t) => SYMBOL.test(t)).slice(0, 80),
    quote,
    network,
    language: ctx.language,
    history: (ctx.history ?? []).slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 300) })),
    account: ctx.account,
    page: ctx.page,
    after: ctx.after ?? undefined,
    ...extra,
  })

const headers = (ctx: ModelContext, extra: Record<string, string> = {}): Record<string, string> => ({ 'content-type': 'application/json', ...extra, ...(ctx.token ? { authorization: `Bearer ${ctx.token}` } : {}) })

export async function askAgentModel(text: string, tokens: string[], quote: string, network?: 'arc', ctx: ModelContext = {}, signal?: AbortSignal, extra?: Record<string, unknown>): Promise<ModelAnswer> {
  const res = await fetch('/api/agent-chat', { method: 'POST', headers: headers(ctx), body: body(text, tokens, quote, network, ctx, extra), signal: signal ?? AbortSignal.timeout(MODEL_TIMEOUT_MS) })
  if (!res.ok) throw await failure(res)
  return checkAnswer((await res.json()) as RawAnswer)
}

/** One or two sentences on what stands out in this portfolio today, with its main risk (the Dashboard). */
export function askAgentInsight(tokens: string[], quote: string, ctx: ModelContext, signal?: AbortSignal): Promise<ModelAnswer> {
  return askAgentModel('insight', tokens, quote, 'arc', ctx, signal, { task: 'insight' })
}

interface RawAnswer {
  reply?: unknown
  command?: unknown
  suggestions?: unknown
  risk?: unknown
  prefill?: unknown
  used?: unknown
}

/** The same checks for both calls: a command must pass the strict parser, a suggestion needs a label and a valid command. */
export function checkAnswer(data: RawAnswer): ModelAnswer {
  const reply = typeof data.reply === 'string' ? data.reply.slice(0, 900) : ''
  const command = typeof data.command === 'string' && parseCommand(data.command).ok ? data.command : null
  const suggestions: ModelAnswer['suggestions'] = []
  if (Array.isArray(data.suggestions)) {
    for (const s of data.suggestions) {
      if (suggestions.length >= 3) break
      if (typeof s !== 'object' || s === null) continue
      const label = (s as { label?: unknown }).label
      const cmd = (s as { command?: unknown }).command
      if (typeof label === 'string' && label.trim() && typeof cmd === 'string' && parseCommand(cmd).ok) suggestions.push({ label: label.trim().slice(0, 48), command: cmd })
    }
  }
  return { reply, command, suggestions, ...cleanAiMeta(data) }
}

/** The server's own words for a refused request (it never carries an address or a key). */
async function failure(res: Response): Promise<Error> {
  let message = 'The AI did not answer.'
  try {
    const j = (await res.json()) as { error?: { message?: string } }
    if (j.error?.message) message = j.error.message
  } catch {
    // keep the default message
  }
  return new Error(message)
}

/**
 * Like askAgentModel, but the reply arrives word by word (Server-Sent Events): `onDelta` gets each new piece as the model writes it,
 * and the returned answer is the checked final one. A backend or proxy that answers with plain JSON still works, just all at once.
 */
export async function askAgentModelStream(text: string, tokens: string[], quote: string, network: 'arc' | undefined, ctx: ModelContext, onDelta: (piece: string) => void, signal?: AbortSignal): Promise<ModelAnswer> {
  const res = await fetch('/api/agent-chat', { method: 'POST', headers: headers(ctx, { accept: 'text/event-stream' }), body: body(text, tokens, quote, network, ctx), signal: signal ?? AbortSignal.timeout(MODEL_TIMEOUT_MS) })
  if (!res.ok) throw await failure(res)
  if (!(res.headers.get('content-type') ?? '').includes('text/event-stream') || !res.body) return checkAnswer((await res.json()) as RawAnswer)
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let final: ModelAnswer | null = null
  const handle = (block: string) => {
    let event = 'message'
    let data = ''
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (!data) return
    let chunk: { text?: unknown; message?: unknown } & RawAnswer
    try {
      chunk = JSON.parse(data) as typeof chunk
    } catch {
      return
    }
    if (event === 'delta' && typeof chunk.text === 'string') onDelta(chunk.text)
    else if (event === 'done') final = checkAnswer(chunk)
    else if (event === 'error') throw new Error(typeof chunk.message === 'string' ? chunk.message : 'The AI did not answer.')
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let at: number
    while ((at = buffer.indexOf('\n\n')) >= 0) {
      handle(buffer.slice(0, at))
      buffer = buffer.slice(at + 2)
    }
  }
  if (buffer.trim()) handle(buffer)
  if (!final) throw new Error('The AI did not finish its answer.')
  return final
}
