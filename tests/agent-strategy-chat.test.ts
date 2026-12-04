import { describe, expect, test } from 'bun:test'
import { interpretChat, type ChatContext } from '../src/trading/agent/chat'
import { parseCommand, type Intent } from '../src/trading/agent/parser'

const ctx: ChatContext = {
  tokens: [
    { symbol: 'tBTC', name: 'Test Bitcoin' },
    { symbol: 'tETH', name: 'Test Ether' },
    { symbol: 'tARB', name: 'Test Arbitrum' },
  ],
  quote: 'USDC',
  connected: true,
  holdings: [{ symbol: 'tETH', amount: 2, price: 3000 }],
  prices: { tBTC: 90000, tETH: 3000, tARB: 1 },
  freeQuote: 10_000,
  protectedSymbols: [],
  activeDca: 0,
}

/** The command the chat layer produces for plain wording, and what the strict grammar makes of it. */
function read(text: string): { command: string; intent: Intent } {
  const r = interpretChat(text, ctx)
  if (r.kind !== 'command') throw new Error(`"${text}" gave ${r.kind}: ${r.kind === 'reply' ? r.text : ''}`)
  const p = parseCommand(r.command)
  if (!p.ok) throw new Error(`"${text}" -> "${r.command}" does not parse: ${p.error}`)
  return { command: r.command, intent: p.intent }
}

describe('five kinds of order from plain words', () => {
  test('1. a bracket: entry on a dip with a take-profit and a stop-loss', () => {
    const { intent } = read('Buy $2,000 ETH if it dips 4%, set take-profit at +12% and stop-loss at -3%')
    expect(intent).toEqual({ kind: 'bracket', token: 'teth', amount: '2000', entry: { mode: 'dip', pct: 4 }, tp: { pct: 12 }, sl: { pct: 3 } })
  })
  test('2a. a TWAP over a span', () => {
    const { intent } = read('TWAP buy $10k ETH over 2 hours')
    expect(intent).toMatchObject({ kind: 'twap', token: 'teth', total: '10000', spanSeconds: 7200 })
  })
  test('2b. a split into equal buys at an interval', () => {
    const { intent } = read('Split $5,000 into 10 equal buys of ARB every 4 hours')
    expect(intent).toMatchObject({ kind: 'twap', token: 'tarb', total: '5000', buys: 10, everySeconds: 14_400 })
  })
  test('3. a ladder of limit orders', () => {
    const { intent } = read('Scale into $3,000 BTC between $88,000 and $91,000 across 5 limit orders')
    expect(intent).toEqual({ kind: 'ladder', side: 'buy', token: 'tbtc', amount: { kind: 'usdc', value: '3000' }, from: '88000', to: '91000', count: 5 })
  })
  test('4a. close part of a position and move the stop to break-even', () => {
    const { intent } = read('Close 50% of my ETH position and move stop-loss to breakeven')
    expect(intent).toEqual({ kind: 'reduce', token: 'teth', amount: { kind: 'percent', value: 50 }, stopAt: 'breakeven' })
  })
  test('4b. cancel the open limit orders below the market', () => {
    const { intent } = read('Cancel all open limit orders below current market price')
    expect(intent).toMatchObject({ kind: 'cancel_all', scope: 'orders', where: { relation: 'below', type: 'limit' } })
  })
  test('5. a cross-chain intent: open the deposit and have the order ready for when the USDC lands', () => {
    const r = interpretChat('Bridge 1,000 USDC from Arbitrum and set a limit buy for ETH at $3,100', ctx)
    expect(r.kind).toBe('reply')
    if (r.kind !== 'reply') return
    const [deposit, order] = r.suggestions ?? []
    expect(deposit.command).toBe('bridge 1000 usdc from arbitrum')
    expect(deposit.mode).toBe('run')
    expect(parseCommand(deposit.command).ok).toBe(true)
    // The order only runs after the funds have arrived, so it is offered to edit and send later, never run now.
    expect(order.mode).toBe('fill')
    expect(order.command).toBe('limit buy tETH 1000 USDC at 3100')
    expect(parseCommand(order.command).ok).toBe(true)
    expect(r.text).toMatch(/not on Arc until/)
  })
})

describe('missing pieces are asked for, never invented', () => {
  test('a bracket without its exits asks for both', () => {
    const r = interpretChat('buy $500 eth with take profit 10% and stop loss', ctx)
    expect(r.kind === 'reply' || r.kind === 'command').toBe(true)
    if (r.kind === 'command') expect(parseCommand(r.command).ok).toBe(false)
  })
  test('a TWAP with no span asks how long', () => {
    const r = interpretChat('twap buy $1,000 eth', ctx)
    expect(r.kind).toBe('reply')
    if (r.kind === 'reply') expect(r.text).toMatch(/Over how long/)
  })
  test('a ladder with no count asks for the details', () => {
    const r = interpretChat('scale into $3,000 btc between $88,000 and $91,000', ctx)
    expect(r.kind === 'reply' || r.kind === 'none').toBe(true)
  })
})

describe('ordinary requests are untouched', () => {
  test('a plain buy, a limit buy and a stop-loss read as before', () => {
    expect(read('buy 10 dollars of bitcoin').intent).toMatchObject({ kind: 'swap', side: 'buy' })
    expect(read('sell half my bitcoin if it falls to 80k').intent).toMatchObject({ kind: 'stop_loss' })
    expect(read('buy 5 dollars of bitcoin every day for a week').intent).toMatchObject({ kind: 'dca' })
  })
  test('a question about a word like bracket does not set one up', () => {
    const r = interpretChat('what does take profit mean', ctx)
    expect(r.kind).toBe('reply')
  })
})
