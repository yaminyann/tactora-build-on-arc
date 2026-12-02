/**
 * Client for the optional chat model (POST /api/agent-chat). The backend decides whether it is on; the
 * browser only calls it for wording the built-in rules could not read. The answer is text plus at most
 * one command and up to three follow-up buttons, and every command is checked again here with the same
 * strict parser before it is used.
 *
 * What is sent: the one message, the token symbols, the quote currency, the network, the detected language
 * and the last few turns of the conversation (at most 10, each cut to 300 characters). No balances, no prices,
 * no address. A signed-in wallet's history is read by the server from its own database instead, so it cannot be forged.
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
}

export async function askAgentModel(text: string, tokens: string[], quote: string, network?: 'arc-testnet' | 'arc', ctx: ModelContext = {}, signal?: AbortSignal): Promise<ModelAnswer> {
  const history = (ctx.history ?? []).slice(-10).map((m) => ({ role: m.role, content: m.content.slice(0, 300) }))
  const res = await fetch('/api/agent-chat', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(ctx.token ? { authorization: `Bearer ${ctx.token}` } : {}) },
    body: JSON.stringify({ text: text.slice(0, 300), tokens: tokens.slice(0, 80), quote, network, language: ctx.language, history }),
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
  const data = (await res.json()) as { reply?: unknown; command?: unknown; suggestions?: unknown }
  const reply = typeof data.reply === 'string' ? data.reply.slice(0, 700) : ''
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
