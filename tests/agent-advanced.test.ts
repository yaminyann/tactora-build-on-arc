import { describe, expect, test } from 'bun:test'
import { EXAMPLES, isReadOnly, parseCommand, type Intent } from '../src/trading/agent/parser'

const ok = (t: string): Intent => {
  const r = parseCommand(t)
  if (!r.ok) throw new Error(`"${t}" failed: ${r.error}`)
  return r.intent
}
const bad = (t: string): string => {
  const r = parseCommand(t)
  if (r.ok) throw new Error(`"${t}" should not parse: ${JSON.stringify(r.intent)}`)
  return r.error
}

describe('bracket', () => {
  test('entry on a dip, percentage exits', () => {
    expect(ok('bracket buy 2000 USDC of tETH dip 4% tp +12% sl -3%')).toEqual({ kind: 'bracket', token: 'teth', amount: '2000', entry: { mode: 'dip', pct: 4 }, tp: { pct: 12 }, sl: { pct: 3 } })
  })
  test('a market entry with price exits, and a limit entry', () => {
    expect(ok('bracket buy $500 of tBTC tp 100000 sl 80000')).toEqual({ kind: 'bracket', token: 'tbtc', amount: '500', entry: { mode: 'market' }, tp: { abs: '100000' }, sl: { abs: '80000' } })
    expect(ok('bracket buy 300 usdc tbtc at 85000 tp 10% sl 5%')).toMatchObject({ entry: { mode: 'limit', price: '85000' }, tp: { pct: 10 }, sl: { pct: 5 } })
  })
  test('both exits are required, the amount is USDC, a dip is a sensible percentage', () => {
    expect(bad('bracket buy 2000 USDC of tETH tp 12%')).toMatch(/both a take-profit and a stop-loss/)
    expect(bad('bracket buy 0.5 tETH tp 12% sl 3%')).toMatch(/USDC/)
    expect(bad('bracket buy 100 usdc teth dip 120% tp 10% sl 3%')).toMatch(/between 0 and 100/)
    expect(bad('bracket buy 100 usdc teth tp 80000 sl 90000')).toMatch(/above the stop-loss/)
  })
})

describe('twap', () => {
  test('over a span, as seconds', () => {
    expect(ok('twap buy 10000 USDC of tETH over 2 hours')).toEqual({ kind: 'twap', token: 'teth', total: '10000', spanSeconds: 7200, buys: undefined, everySeconds: undefined })
    expect(ok('twap buy 600 usdc teth over 90 minutes')).toMatchObject({ spanSeconds: 5400 })
    expect(ok('twap 100 usdc tbtc over 1 day')).toMatchObject({ spanSeconds: 86_400 })
  })
  test('a number of buys and how often', () => {
    expect(ok('split $5,000 into 10 equal buys of tARB every 4 hours')).toEqual({ kind: 'twap', token: 'tarb', total: '5000', spanSeconds: undefined, buys: 10, everySeconds: 14_400 })
    expect(ok('twap buy 1000 usdc teth 8 buys every hour')).toMatchObject({ buys: 8, everySeconds: 3_600 })
  })
  test('it needs a span, or buys and an interval', () => {
    expect(bad('twap buy 1000 usdc teth')).toMatch(/over 2 hours/)
    expect(bad('twap buy 1000 usdc teth every 4 hours')).toMatch(/how long/)
    expect(bad('twap sell 0.5 teth over 2 hours')).toMatch(/USDC/)
  })
})

describe('ladder', () => {
  test('buy ladder between two prices', () => {
    expect(ok('ladder buy 3000 USDC of tBTC from 88000 to 91000 in 5 orders')).toEqual({ kind: 'ladder', side: 'buy', token: 'tbtc', amount: { kind: 'usdc', value: '3000' }, from: '88000', to: '91000', count: 5 })
    expect(ok('scale into $3,000 tBTC between $88,000 and $91,000 across 5 limit orders')).toMatchObject({ kind: 'ladder', from: '88000', to: '91000', count: 5, amount: { kind: 'usdc', value: '3000' } })
  })
  test('sell ladder with a token amount', () => {
    expect(ok('ladder sell 0.5 tBTC from 95000 to 100000 in 4 orders')).toMatchObject({ side: 'sell', amount: { kind: 'token', value: '0.5' }, count: 4 })
  })
  test('the range and the count are checked', () => {
    expect(bad('ladder buy 3000 usdc tbtc in 5 orders')).toMatch(/price range/)
    expect(bad('ladder buy 3000 usdc tbtc from 88000 to 91000 in 1 orders')).toMatch(/2 to 20/)
    expect(bad('ladder buy 3000 usdc tbtc from 88000 to 91000 in 50 orders')).toMatch(/2 to 20/)
    expect(bad('ladder buy 3000 usdc tbtc from 90000 to 90000 in 5 orders')).toMatch(/differ/)
    expect(bad('ladder buy 1 tbtc from 88000 to 91000 in 5 orders')).toMatch(/USDC/)
    expect(bad('ladder sell 100 usdc tbtc from 88000 to 91000 in 5 orders')).toMatch(/token/)
  })
})

describe('close part and move the stop', () => {
  test('to break-even', () => {
    expect(ok('close 50% of tETH and move stop to breakeven')).toEqual({ kind: 'reduce', token: 'teth', amount: { kind: 'percent', value: 50 }, stopAt: 'breakeven' })
    expect(ok('reduce 0.2 teth stop at break even')).toMatchObject({ stopAt: 'breakeven', amount: { kind: 'token', value: '0.2' } })
  })
  test('to a price', () => {
    expect(ok('close 25% teth sl 1900')).toMatchObject({ kind: 'reduce', stopAt: { abs: '1900' } })
  })
  test('without a stop to move it is only a market sell', () => {
    expect(ok('close 50% of tETH')).toEqual({ kind: 'swap', side: 'sell', token: 'teth', amount: { kind: 'percent', value: 50 } })
    expect(ok('close all tbtc')).toMatchObject({ kind: 'swap', side: 'sell', amount: { kind: 'all' } })
  })
})

describe('cancel by price', () => {
  test('limit orders below or above the market, for one token or all', () => {
    expect(ok('cancel limit orders below market')).toEqual({ kind: 'cancel_all', scope: 'orders', where: { relation: 'below', price: undefined, token: undefined, type: 'limit', side: undefined } })
    expect(ok('cancel all open limit buy orders above market tBTC')).toMatchObject({ where: { relation: 'above', type: 'limit', side: 'buy', token: 'tbtc' } })
    expect(ok('cancel orders below 90000')).toMatchObject({ where: { relation: 'below', price: '90000' } })
  })
  test('the old forms are unchanged', () => {
    expect(ok('cancel all orders')).toEqual({ kind: 'cancel_all', scope: 'orders' })
    expect(ok('cancel order 3')).toEqual({ kind: 'cancel_order', id: 3 })
  })
})

describe('bridge', () => {
  test('amount and source chain', () => {
    expect(ok('bridge 1000 USDC from arbitrum')).toEqual({ kind: 'bridge', amount: '1000', source: 'arbitrum' })
    expect(ok('deposit $250 from base')).toMatchObject({ amount: '250', source: 'base' })
    expect(ok('bridge')).toEqual({ kind: 'bridge', amount: null, source: null })
  })
  test('it only opens the deposit screen, so it needs no readback', () => {
    expect(isReadOnly(ok('bridge 10 usdc from base'))).toBe(true)
  })
})

describe('the examples in the help are real commands', () => {
  test('every EXAMPLES entry parses', () => {
    for (const [name, text] of Object.entries(EXAMPLES)) expect(parseCommand(text).ok, `${name}: ${text}`).toBe(true)
  })
  test('existing commands keep their meaning', () => {
    expect(ok('buy 10 USDC of tBTC')).toMatchObject({ kind: 'swap', side: 'buy' })
    expect(ok('stop loss 50% tBTC at 80000')).toMatchObject({ kind: 'stop_loss' })
    expect(ok('limit buy tBTC 5 USDC at 70000')).toMatchObject({ kind: 'limit' })
    expect(ok('dca 1 USDC into tBTC daily for 7 days').kind).toBe('dca')
  })
})
