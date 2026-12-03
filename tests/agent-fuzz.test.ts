import { describe, expect, test } from 'bun:test'
import { didYouMean, interpretChat, type ChatContext } from '../src/trading/agent/chat'
import { detectLanguage, normalizeForRules, readLookup } from '../src/trading/agent/lang'
import { isReadOnly, parseCommand } from '../src/trading/agent/parser'

/**
 * The chat layer sits in front of every action, so it must never throw and never turn noise into an order.
 * A seeded generator makes any failure reproducible.
 */
const ctx: ChatContext = {
  tokens: [
    { symbol: 'tBTC', name: 'Test Bitcoin' },
    { symbol: 'tETH', name: 'Test Ether' },
  ],
  quote: 'USDC',
  connected: true,
  holdings: [{ symbol: 'tBTC', amount: 0.01, price: 90000 }],
  prices: { tBTC: 90000, tETH: 3000 },
  freeQuote: 100,
  protectedSymbols: [],
  activeDca: 0,
}

function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 2 ** 32
  }
}

const WORDS = ['buy', 'sell', 'limit', 'stop', 'loss', 'take', 'profit', 'oco', 'dca', 'cancel', 'all', 'orders', 'order', 'why', 'tokens', 'status', 'holding', 'estimate', 'pause', 'resume', 'tbtc', 'teth', 'bitcoin', 'usdc', 'at', 'for', 'every', 'day', 'days', 'week', 'if', 'drops', 'rises', '50%', '5%', '10', '0.001', '70000', '#12', '12', '-1', '1e9', '0x', 'null', 'undefined', '$', '"', "'", '\\', '\n', '\t', '\u0000', 'ক', 'कि', '১২', '😀', 'kharido', 'kinbo', 'dekhao', 'hoyni', 'kyun', 'nahi', '?', '!', '.', ',', '@']

describe('the chat layer under noise', () => {
  test('random word mixes never throw and never ask for something unsafe', () => {
    const r = rng(20261204)
    for (let i = 0; i < 4000; i++) {
      const n = 1 + Math.floor(r() * 9)
      const text = Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]).join(r() < 0.8 ? ' ' : '')
      const p = parseCommand(text)
      if (p.ok) {
        // Anything the strict grammar accepts has a complete shape.
        const k = p.intent.kind
        if (k === 'cancel_order' || k === 'manage_dca' || k === 'order_info') expect(Number.isSafeInteger(p.intent.id)).toBe(true)
        if (k === 'swap' || k === 'limit') expect(p.intent.token).toMatch(/^[a-z0-9x]+$/i)
      }
      expect(() => normalizeForRules(text)).not.toThrow()
      expect(() => detectLanguage(text)).not.toThrow()
      expect(() => didYouMean(text)).not.toThrow()
      const look = readLookup(text, ['tBTC', 'tETH'])
      if (look) expect(isReadOnly(look)).toBe(true)
      const chat = interpretChat(text, ctx)
      if (chat.kind === 'command') expect(parseCommand(chat.command).ok).toBe(true)
    }
  })
  test('huge numbers and long inputs stay safe', () => {
    for (const t of ['buy 99999999999999999999999999999999 usdc of tbtc', 'order 99999999999999999999999', 'why order 1e400', 'dca 1 usdc into tbtc daily for 99999999999 days', 'x'.repeat(100_000), '1,'.repeat(5000) + ' usdc']) {
      expect(() => parseCommand(t)).not.toThrow()
      expect(() => interpretChat(t, ctx)).not.toThrow()
    }
    const o = parseCommand('order 99999999999999999999999')
    // An id beyond the safe range is not turned into a different order.
    if (o.ok && o.intent.kind === 'order_info') expect(Number.isSafeInteger(o.intent.id)).toBe(true)
  })
})
