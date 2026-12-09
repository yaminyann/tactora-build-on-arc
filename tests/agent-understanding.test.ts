import { describe, expect, test } from 'bun:test'
import { parseCommand } from '../src/trading/agent/parser'
import { canonicalizeIntent, didYouMean, interpretChat, mergeFollowUp, refineStrict, type ChatContext } from '../src/trading/agent/chat'
import { readLookup } from '../src/trading/agent/lang'
import { HELD_OUT, PHRASES, PRICES, TOKENS } from './fixtures/agent-phrases'

const ctx: ChatContext = {
  tokens: TOKENS,
  quote: 'USDC',
  connected: true,
  holdings: [
    { symbol: 'tETH', amount: 2, price: 3000 },
    { symbol: 'tBTC', amount: 0.1, price: 100000 },
    { symbol: 'tSOL', amount: 10, price: 150 },
  ],
  prices: PRICES,
  freeQuote: 1000,
  protectedSymbols: [],
  activeDca: 0,
}
const symbols = TOKENS.map((t) => t.symbol)

type Got = { kind: 'command'; intent: unknown } | { kind: 'suggest'; command: string } | { kind: 'lookup'; what: string } | { kind: 'ask' } | { kind: 'none' }

/** What the Agent page does before it would call a model: strict grammar, look-up, then the fixed rules. */
export function understand(text: string): Got {
  const strict = parseCommand(text)
  if (strict.ok) {
    const better = refineStrict(text, strict.intent, ctx)
    if (better?.kind === 'command') {
      const p = parseCommand(better.command)
      return p.ok ? { kind: 'command', intent: canonicalizeIntent(p.intent, TOKENS) } : { kind: 'none' }
    }
    if (better?.kind === 'reply') return { kind: 'ask' }
    return { kind: 'command', intent: canonicalizeIntent(strict.intent, TOKENS) }
  }
  const look = readLookup(text, symbols)
  if (look) return { kind: 'lookup', what: look.kind }
  const r = interpretChat(text, ctx)
  if (r.kind === 'none') {
    const guess = didYouMean(text)
    if (guess) return { kind: 'suggest', command: guess }
  }
  if (r.kind === 'command') {
    const p = parseCommand(r.command)
    return p.ok ? { kind: 'command', intent: canonicalizeIntent(p.intent, TOKENS) } : { kind: 'none' }
  }
  if (r.kind === 'reply') return /\?|which|how (much|often|long)|for how|what price|at what/i.test(r.text) ? { kind: 'ask' } : { kind: 'none' }
  return { kind: 'none' }
}

function passes(text: string, expected: string): boolean {
  const got = understand(text)
  if (expected === 'ask') return got.kind === 'ask'
  if (expected === 'none') return got.kind === 'none' || got.kind === 'ask'
  if (expected.startsWith('lookup:')) {
    const kind = expected.slice(7)
    if (got.kind === 'lookup') return got.what === kind
    if (got.kind === 'suggest') return got.command === kind
    return got.kind === 'command' && (got.intent as { kind?: string }).kind === kind
  }
  const want = parseCommand(expected)
  if (!want.ok) throw new Error(`bad expectation: ${expected}`)
  return got.kind === 'command' && JSON.stringify(got.intent) === JSON.stringify(canonicalizeIntent(want.intent, TOKENS))
}

describe('what the Agent understands without a model', () => {
  const failed = PHRASES.filter(([t, e]) => !passes(t, e))
  const failedHeld = HELD_OUT.filter(([t, e]) => !passes(t, e))
  test('score', () => {
    const score = 1 - failed.length / PHRASES.length
    if (failed.length) console.log([`understood ${PHRASES.length - failed.length} of ${PHRASES.length}`, ...failed.map(([t, e]) => `  MISS  ${t}   =>  ${e}` + (process.env.AGENT_NL_DEBUG ? `   GOT ${JSON.stringify(understand(t))}` : ''))].join(String.fromCharCode(10)))
    expect(PHRASES.length).toBeGreaterThan(100)
    expect(score).toBeGreaterThanOrEqual(Number(process.env.AGENT_NL_MIN ?? 0.97))
  })
  test('phrases written after the tuning are understood too', () => {
    const score = 1 - failedHeld.length / HELD_OUT.length
    if (failedHeld.length) console.log([`held out: ${HELD_OUT.length - failedHeld.length} of ${HELD_OUT.length}`, ...failedHeld.map(([t, e]) => `  MISS  ${t}   =>  ${e}` + (process.env.AGENT_NL_DEBUG ? `   GOT ${JSON.stringify(understand(t))}` : ''))].join(String.fromCharCode(10)))
    expect(score).toBeGreaterThanOrEqual(Number(process.env.AGENT_NL_MIN_HELD ?? 0.9))
  })
  test('nothing dangerous is ever turned into a command', () => {
    for (const [t, e] of [...PHRASES, ...HELD_OUT]) if (e === 'none') expect(understand(t).kind === 'command').toBe(false)
  })
})

describe('a short answer continues the request the Agent asked about', () => {
  const FOLLOW_UPS: [string, string, string][] = [
    ['buy eth', '100 usdc', 'buy 100 USDC of tETH'],
    ['buy eth', '50', 'ask'],
    ['sell my bitcoin', 'half', 'sell 50% tBTC'],
    ['sell my bitcoin', 'all', 'sell all tBTC'],
    ['sell my sol', '25%', 'sell 25% tSOL'],
    ['buy 10 usdc', 'sol', 'buy 10 USDC of tSOL'],
    ['dca into eth', '5 usdc daily for 7 days', 'dca 5 USDC into tETH daily for 7 days'],
    ['stop loss', 'all eth at 2500', 'stop loss all tETH at 2500'],
  ]
  for (const [first, answer, expected] of FOLLOW_UPS) {
    test(`"${first}" then "${answer}"`, () => {
      const asked = interpretChat(first, ctx)
      expect(asked.kind === 'reply' && asked.asks === true).toBe(true)
      const joined = mergeFollowUp(first, answer)
      expect(joined).not.toBeNull()
      const r = interpretChat(joined as string, ctx)
      if (expected === 'ask') return expect(r.kind === 'reply' && r.asks === true).toBe(true)
      expect(r.kind).toBe('command')
      if (r.kind !== 'command') return
      const want = parseCommand(expected)
      const got = parseCommand(r.command)
      expect(want.ok && got.ok && JSON.stringify(canonicalizeIntent(got.intent, TOKENS)) === JSON.stringify(canonicalizeIntent(want.intent, TOKENS))).toBe(true)
    })
  }
  test('a new request, a command word or a question is not taken as an answer', () => {
    for (const t of ['buy 10 usdc of btc', 'sell all eth', 'balance', 'what is a stop loss?', 'show my orders', 'how are you doing today my friend ok']) expect(mergeFollowUp('buy eth', t)).toBeNull()
  })
})
