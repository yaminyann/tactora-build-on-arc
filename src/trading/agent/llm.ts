/**
 * Client for the optional chat model (POST /api/agent-chat). The backend decides whether it is on; the
 * browser only calls it for wording the built-in rules could not read. The answer is text plus at most
 * one command and up to three follow-up buttons, and every command is checked again here with the same
 * strict parser before it is used.
 *
 * What is sent: the one message, the token symbols, the quote currency, the network, the detected language
 * and the last few turns of the conversation (at most 10, each cut to 300 characters). With the trader's consent
 * (Agent options, on by default) also a small account snapshot: held token symbols with rounded amounts, the number
 * of open orders and DCA plans, and the last command. Never the address, never prices. A signed-in wallet's history is read by the server from its own database instead, so it cannot be forged.
 */
import { parseCommand } from './parser'
import type { Lang } from './lang'

export interface ModelAnswer {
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
  /** Symbols, rounded amounts and counts only; left out when the trader switched sharing off. */
  account?: AccountSnapshot
}

export interface AccountSnapshot {
  holdings: { symbol: string; amount: number }[]
  freeQuote?: number
  openOrders: number
  activeDca: number
  lastCommand?: string
}

export async function askAgentModel(text: string, tokens: string[], quote: string, network?: 'arc', ctx: ModelContext = {}, signal?: AbortSignal): Promise<ModelAnswer> {
  const history = (ctx.history ?? []).slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 300) }))
  const res = await fetch('/api/agent-chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(ctx.token ? { authorization: `Bearer ${ctx.token}` } : {}) },
    body: JSON.stringify({ text: text.slice(0, 300), tokens: tokens.slice(0, 80), quote, network, language: ctx.language, history, account: ctx.account, after: ctx.after ?? undefined }),
    signal: signal ?? AbortSignal.timeout(20_000),
  })
  if (!res.ok) {
    let message = 'The chat model did not answer.'
    try {
      const j = (await res.json()) as { error?: { message?: string } }
      if (j.error?.message) message = j.error.message
    } catch {
      // keep the default message
    }
    throw new Error(message)
  }
  return checkAnswer((await res.json()) as RawAnswer)
}

interface RawAnswer {
  reply?: unknown
  command?: unknown
  suggestions?: unknown
}

/** The same checks for both calls: a command must pass the strict parser, a suggestion needs a label and a valid command. */
function checkAnswer(data: RawAnswer): ModelAnswer {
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
  return { reply, command, suggestions }
}

async function failure(res: Response): Promise<Error> {
  let message = 'The chat model did not answer.'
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
  const history = (ctx.history ?? []).slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 300) }))
  const res = await fetch('/api/agent-chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(ctx.token ? { authorization: `Bearer ${ctx.token}` } : {}) },
    body: JSON.stringify({ text: text.slice(0, 300), tokens: tokens.slice(0, 80), quote, network, language: ctx.language, history, account: ctx.account, after: ctx.after ?? undefined }),
    signal: signal ?? AbortSignal.timeout(40_000),
  })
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
    let body: { text?: unknown; message?: unknown } & RawAnswer
    try {
      body = JSON.parse(data) as typeof body
    } catch {
      return
    }
    if (event === 'delta' && typeof body.text === 'string') onDelta(body.text)
    else if (event === 'done') final = checkAnswer(body)
    else if (event === 'error') throw new Error(typeof body.message === 'string' ? body.message : 'The chat model did not answer.')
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
  if (!final) throw new Error('The chat model did not finish its answer.')
  return final
}
