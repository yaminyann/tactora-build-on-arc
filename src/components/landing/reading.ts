/**
 * What the Agent makes of a sentence, read in the browser by the app's real parser and chat rules, for the landing page.
 * Nothing is sent anywhere: it is the same reading the Agent shows before it asks a wallet to sign.
 */
import { interpretChat, refineStrict, type ChatContext } from '@/trading/agent/chat'
import { parseCommand } from '@/trading/agent/parser'
import { describeIntent } from '@/trading/agent/summary'

const TOKENS = [
  { symbol: 'WETH', name: 'Wrapped Ether' },
  { symbol: 'cirBTC', name: 'Circle Wrapped Bitcoin' },
]

export type Reading = { kind: 'proposal'; command: string; label: string; fields: [string, string][] } | { kind: 'ask'; text: string } | { kind: 'error'; text: string }

export function readSentence(text: string, wethPrice: number | null): Reading | null {
  const t = text.trim()
  if (!t) return null
  // A trigger like "drops 5%" is worked out from the live price. Without it the fixed rules would quietly read the sentence as a market order, so say so instead.
  if (wethPrice === null && /\b(drops?|falls?|dips?|rises?|jumps?|above|below|reaches|hits)\b|%/i.test(t)) return { kind: 'ask', text: 'The Agent works out a trigger price from the live WETH price, which has not arrived yet. It will appear in a moment.' }
  const ctx: ChatContext = { tokens: TOKENS, quote: 'USDC', connected: false, holdings: [], prices: wethPrice ? { WETH: wethPrice } : {}, freeQuote: 0, protectedSymbols: [], activeDca: 0 }
  const strict = parseCommand(t)
  let command = t
  let parsed = strict
  if (strict.ok) {
    // "Buy 100 of WETH when it drops 5%" is a plain swap to the strict grammar, which drops the condition. The Agent reads the whole sentence, so this does too.
    const fuller = refineStrict(t, strict.intent, ctx)
    if (fuller?.kind === 'reply') return { kind: 'ask', text: fuller.text }
    if (fuller?.kind === 'command') {
      command = fuller.command
      parsed = parseCommand(fuller.command)
    }
  } else {
    const chat = interpretChat(t, ctx)
    if (chat.kind === 'reply') return { kind: 'ask', text: chat.text }
    if (chat.kind !== 'command') return { kind: 'error', text: `${strict.error}${strict.example ? ` Example: ${strict.example}` : ''}` }
    command = chat.command
    parsed = parseCommand(chat.command)
  }
  if (!parsed.ok) return { kind: 'error', text: parsed.error }
  const view = describeIntent(parsed.intent, TOKENS.map((x) => x.symbol))
  if (!view) return { kind: 'error', text: 'That is a lookup, not a trade. Try describing an order.' }
  return { kind: 'proposal', command, label: view.label, fields: view.fields }
}
