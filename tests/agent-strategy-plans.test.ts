import { describe, expect, test } from 'bun:test'
import type { Address, Hex } from 'viem'
import type { TokenInfo } from '../src/trading/networks'
import { matchesWhere, planBracket, planLadder, planReduce, planTwap, type PendingExit, type StrategyDeps } from '../src/trading/agent/strategyPlans'
import { parseCommand, type Intent } from '../src/trading/agent/parser'
import { parsePrice18, parseTokenAmount } from '../src/trading/math'
import { OrderType, Side, Status, type OrderView } from '../src/trading/types'

const USDC: TokenInfo = { symbol: 'USDC', name: 'USD Coin', address: '0x3600000000000000000000000000000000000000', decimals: 6 } as TokenInfo
const ETH: TokenInfo = { symbol: 'tETH', name: 'Test Ether', address: `0x${'e1'.repeat(20)}`, decimals: 18 } as TokenInfo
const BTC: TokenInfo = { symbol: 'tBTC', name: 'Test Bitcoin', address: `0x${'b1'.repeat(20)}`, decimals: 8 } as TokenInfo
const ORDERS = `0x${'0a'.repeat(20)}` as Address
const P = (n: string) => parsePrice18(n)!

interface Calls {
  orders: { label: string; call: { functionName: string; args: readonly unknown[] }; escrow: { token: string; amount: bigint } | null }[]
  exits: PendingExit[]
  swaps: string[]
}

function deps(over: Partial<StrategyDeps> = {}, state: { usdc?: bigint; eth?: bigint; now?: string; openOrders?: OrderView[]; breakeven?: bigint | null; minOrder?: bigint } = {}): { d: StrategyDeps; calls: Calls } {
  const calls: Calls = { orders: [], exits: [], swaps: [] }
  const token = (n: string) => ({ token: [ETH, BTC].find((t) => t.symbol.toLowerCase() === n.toLowerCase()) as TokenInfo })
  const d: StrategyDeps = {
    quote: USDC,
    address: `0x${'ab'.repeat(20)}` as Address,
    slippageBps: 50,
    expiryDays: 7,
    resolveToken: (n) => ([ETH, BTC].some((t) => t.symbol.toLowerCase() === n.toLowerCase()) ? token(n) : { error: `unknown ${n}` }),
    resolveAmount: async (a, t) => {
      const bal = t.address === USDC.address ? (state.usdc ?? 100_000_000n) : (state.eth ?? 10n * 10n ** 18n)
      if (a.kind === 'all') return { value: bal }
      if (a.kind === 'percent') return { value: (bal * BigInt(a.value * 100)) / 10_000n }
      const v = parseTokenAmount(a.value, t.decimals)
      return v ? { value: v } : { error: 'bad amount' }
    },
    balanceOf: async (a) => (a === USDC.address ? (state.usdc ?? 100_000_000n) : (state.eth ?? 10n * 10n ** 18n)),
    ordersReady: async () => ({ orders: ORDERS, price18: P(state.now ?? '3000') }),
    gaslessCovers: async () => true,
    callOrders: async (label, _o, call, escrow, _p, hashes: Hex[]) => {
      calls.orders.push({ label, call, escrow: escrow ? { token: escrow.token.symbol, amount: escrow.amount } : null })
      hashes.push(`0x${'11'.repeat(32)}`)
    },
    limits: async () => ({ minInterval: 3600, maxBuys: 520, minOrder: state.minOrder ?? 1_000_000n }),
    planSwap: async (side, tokenName) => {
      calls.swaps.push(`${side} ${tokenName}`)
      return { ok: true, plan: { scope: 'swap', title: 'swap', lines: [['You receive (est.)', '1 USDC']], warnings: [], valueUsdc: 7, builtAt: 0, run: async () => ({ summary: 'swapped', hashes: [`0x${'22'.repeat(32)}` as Hex] }) } }
    },
    openOrders: () => state.openOrders ?? [],
    breakeven: async () => (state.breakeven === undefined ? P('2500') : state.breakeven),
    lastOrderId: async () => 42n,
    rememberExit: (e) => void calls.exits.push(e),
    ...over,
  }
  return { d, calls }
}

const ok = (t: string) => {
  const r = parseCommand(t)
  if (!r.ok) throw new Error(r.error)
  return r.intent
}
const lines = (r: Awaited<ReturnType<typeof planBracket>>) => {
  if (!r.ok) throw new Error(r.error)
  return Object.fromEntries(r.plan.lines.map(([k, v]) => [k, v]))
}
const errorOf = (r: { ok: boolean; error?: string }) => (r.ok ? '' : (r.error ?? ''))

describe('bracket', () => {
  test('a dip entry: the exits are measured from the entry, the stop below and the take-profit above', async () => {
    const { d } = deps()
    const r = await planBracket(ok('bracket buy 5 USDC of tETH dip 4% tp +12% sl -3%') as Extract<Intent, { kind: 'bracket' }>, d)
    const l = lines(r)
    // price 3000, 4% dip = 2880 entry, +12% = 3225.60, -3% = 2793.60
    expect(l['Entry (limit buy)']).toMatch(/2,880/)
    expect(l['Take-profit']).toMatch(/3,225\.6/)
    expect(l['Stop-loss']).toMatch(/2,793\.6/)
    expect(l['Take-profit']).toMatch(/12\.00% above the entry/)
    expect(l['Stop-loss']).toMatch(/3\.00% below the entry/)
    expect(l['Exits are placed']).toMatch(/When the entry fills/)
  })
  test('placing it creates one limit buy and remembers the exits for when it fills', async () => {
    const { d, calls } = deps()
    const r = await planBracket(ok('bracket buy 5 USDC of tETH dip 4% tp +12% sl -3%') as Extract<Intent, { kind: 'bracket' }>, d)
    if (!r.ok) throw new Error(r.error)
    const out = await r.plan.run(() => {})
    expect(calls.orders).toHaveLength(1)
    const o = calls.orders[0]
    expect(o.call.functionName).toBe('createOrder')
    const p = (o.call.args[0] as { side: number; orderType: number; amountIn: bigint; triggerPrice: bigint })
    expect([p.side, p.orderType, p.amountIn, p.triggerPrice]).toEqual([Side.BUY, OrderType.LIMIT, 5_000_000n, P('2880')])
    expect(calls.exits).toEqual([expect.objectContaining({ orderId: '42', token: 'tETH', tp: '3225.6', sl: '2793.6' })])
    expect(out.summary).toMatch(/Entry order placed/)
  })
  test('a market entry buys first, then places one OCO for exactly the coins that arrived', async () => {
    let held = 0n
    const { d, calls } = deps({ balanceOf: async (a) => (a === ETH.address ? held : 100_000_000n), planSwap: async () => ({ ok: true, plan: { scope: 'swap', title: 's', lines: [], warnings: [], valueUsdc: 5, builtAt: 0, run: async () => { held += 15n * 10n ** 14n; return { summary: 'bought', hashes: [] } } } }) })
    const r = await planBracket(ok('bracket buy 5 USDC of tETH tp 3300 sl 2900') as Extract<Intent, { kind: 'bracket' }>, d)
    if (!r.ok) throw new Error(r.error)
    expect(r.plan.scope).toBe('swap')
    await r.plan.run(() => {})
    const o = calls.orders[0].call.args[0] as { side: number; orderType: number; amountIn: bigint; triggerPrice: bigint; limitPrice: bigint }
    expect([o.side, o.orderType, o.amountIn, o.triggerPrice, o.limitPrice]).toEqual([Side.SELL, OrderType.OCO, 15n * 10n ** 14n, P('2900'), P('3300')])
  })
  test('exits on the wrong side of the entry, too little USDC, dust and unknown tokens are refused with a reason', async () => {
    const { d } = deps()
    const bad = async (t: string, state = {}) => errorOf(await planBracket(ok(t) as Extract<Intent, { kind: 'bracket' }>, deps({}, state).d))
    expect(await bad('bracket buy 5 usdc teth tp 2000 sl 1500')).toMatch(/take-profit must be above/)
    expect(await bad('bracket buy 5 usdc teth tp 4000 sl 3500')).toMatch(/stop-loss must be below/)
    expect(await bad('bracket buy 500 usdc teth tp 10% sl 3%', { usdc: 9_000_000n })).toMatch(/less than/)
    expect(await bad('bracket buy 0.5 usdc teth tp 10% sl 3%')).toMatch(/minimum order size/)
    expect(errorOf(await planBracket({ ...(ok('bracket buy 5 usdc teth tp 10% sl 3%') as Extract<Intent, { kind: 'bracket' }>), token: 'zzz' }, d))).toMatch(/unknown/)
  })
})

describe('twap', () => {
  const run = async (text: string, state = {}) => {
    const x = deps({}, state)
    return { ...x, r: await planTwap(ok(text) as Extract<Intent, { kind: 'twap' }>, x.d) }
  }
  test('over 2 hours with a 1 hour minimum: three buys of a third, an hour apart, as one DCA plan', async () => {
    const { r, calls } = await run('twap buy 6 USDC of tETH over 2 hours')
    if (!r.ok) throw new Error(r.error)
    const l = Object.fromEntries(r.plan.lines)
    expect(l.Buys).toBe('3 of 2 USDC')
    expect(l.Schedule).toMatch(/every 1 hour/)
    expect(r.plan.scope).toBe('dca')
    await r.plan.run(() => {})
    expect(calls.orders[0].call.functionName).toBe('createDca')
    expect(calls.orders[0].call.args).toEqual([ETH.address, 2_000_000n, 3, 3600, 0, 50, 0n])
    expect(calls.orders[0].escrow).toEqual({ token: 'USDC', amount: 6_000_000n })
  })
  test('"10 buys every 4 hours" escrows the whole budget and says when the last one runs', async () => {
    const { r } = await run('split $50 into 10 equal buys of tETH every 4 hours')
    if (!r.ok) throw new Error(r.error)
    const l = Object.fromEntries(r.plan.lines)
    expect(l.Buys).toBe('10 of 5 USDC')
    expect(l.Schedule).toMatch(/every 4 hours/)
    expect(l.Schedule).toMatch(/36 hours after the first/)
  })
  test('uneven totals leave the dust out and say so; tiny buys, a short span and an empty wallet are refused', async () => {
    const dusty = await run('twap buy 10 USDC of tETH over 3 hours') // 4 buys of 2.5
    if (!dusty.r.ok) throw new Error(dusty.r.error)
    const odd = await run('twap buy 10.000001 USDC of tETH over 2 hours') // 3 buys: 3.333333 each, 0.000002 left out
    if (!odd.r.ok) throw new Error(odd.r.error)
    expect(odd.r.plan.warnings.join(' ')).toMatch(/left out so every buy is the same size/)
    expect(errorOf((await run('twap buy 2 USDC of tETH over 2 hours')).r)).toMatch(/minimum order size/)
    expect(errorOf((await run('twap buy 6 USDC of tETH over 30 minutes')).r)).toMatch(/at least 1 hour apart/)
    expect(errorOf((await run('twap buy 6000 USDC of tETH over 2 hours')).r)).toMatch(/but you have/)
  })
})

describe('ladder', () => {
  const buy = (text: string, state = {}) => {
    const x = deps({}, state)
    return planLadder(ok(text) as Extract<Intent, { kind: 'ladder' }>, x.d).then((r) => ({ ...x, r }))
  }
  test('every rung is on the card with its share and price, and each one is created in turn', async () => {
    const { r, calls } = await buy('ladder buy 8 USDC of tBTC from 80000 to 85000 in 4 orders', { now: '88000' })
    if (!r.ok) throw new Error(r.error)
    const l = Object.fromEntries(r.plan.lines)
    expect(l['Order 1']).toMatch(/2 USDC buys at or below 80,000/)
    expect(l['Order 2']).toMatch(/81,666\.66/)
    expect(l['Order 3']).toMatch(/83,333\.33/)
    expect(l['Order 4']).toMatch(/85,000/)
    await r.plan.run(() => {})
    expect(calls.orders.map((o) => (o.call.args[0] as { triggerPrice: bigint }).triggerPrice)).toEqual([P('80000'), P('81666.666666666666666666'), P('83333.333333333333333333'), P('85000')])
    expect(calls.orders.every((o) => (o.call.args[0] as { orderType: number }).orderType === OrderType.LIMIT)).toBe(true)
    // the first order approves the whole total once, the others only their own share
    expect(calls.orders.map((o) => o.escrow?.amount)).toEqual([8_000_000n, 2_000_000n, 2_000_000n, 2_000_000n])
  })
  test('the shares add up to the total even when it does not divide', async () => {
    const { r, calls } = await buy('ladder buy 10.000001 USDC of tBTC from 80000 to 85000 in 3 orders', { now: '88000' })
    if (!r.ok) throw new Error(r.error)
    await r.plan.run(() => {})
    expect(calls.orders.reduce((n, o) => n + (o.call.args[0] as { amountIn: bigint }).amountIn, 0n)).toBe(10_000_001n)
  })
  test('a sell ladder shares the coins; rungs under the minimum, and rungs the market is already past, are handled honestly', async () => {
    const sell = await buy('ladder sell 0.3 tBTC from 95000 to 100000 in 3 orders', { now: '90000', eth: 10n ** 8n })
    if (!sell.r.ok) throw new Error(sell.r.error)
    expect(sell.r.plan.lines.find(([k]) => k === 'Order 1')?.[1]).toMatch(/0\.1 tBTC sells at or above 95,000/)
    const tiny = await buy('ladder buy 3 USDC of tBTC from 80000 to 85000 in 4 orders', { now: '88000' })
    expect(errorOf(tiny.r)).toMatch(/Rung 1 would be about 0\.75/)
    const past = await buy('ladder buy 8 USDC of tBTC from 80000 to 85000 in 4 orders', { now: '82000' })
    if (!past.r.ok) throw new Error(past.r.error)
    expect(past.r.plan.warnings.join(' ')).toMatch(/2 of the rungs/)
  })
})

describe('close part and move the stop', () => {
  const stopOrder = (id: bigint, amountIn: bigint, type: number = OrderType.STOP_LOSS): OrderView => ({ id, owner: '0x0' as Address, side: Side.SELL, orderType: type, status: Status.OPEN, expiry: 0, stopActivated: false, base: ETH.address, trailBps: 0, maxSlippageBps: 50, createdAt: 0, executedAt: 0, amountIn, triggerPrice: P('2000'), limitPrice: 0n, peakPrice: 0n, amountOut: 0n, executionPrice: 0n }) as OrderView
  const reduce = (text: string, state = {}) => {
    const x = deps({}, state)
    return planReduce(ok(text) as Extract<Intent, { kind: 'reduce' }>, x.d).then((r) => ({ ...x, r }))
  }
  test('to break-even: old stops cancelled, half sold at market, one new stop on the rest at the average cost', async () => {
    const { r, calls } = await reduce('close 50% of tETH and move stop to breakeven', { eth: 6n * 10n ** 18n, openOrders: [stopOrder(7n, 4n * 10n ** 18n)], breakeven: P('2500') })
    if (!r.ok) throw new Error(r.error)
    const l = Object.fromEntries(r.plan.lines)
    expect(l['Cancel old stops']).toMatch(/#7/)
    expect(l['Sell at market']).toMatch(/5 tETH of 10 held/)
    expect(l['New stop-loss']).toMatch(/5 tETH sells if the price falls to 2,500 USDC/)
    await r.plan.run(() => {})
    expect(calls.orders.map((o) => o.call.functionName)).toEqual(['cancelOrder', 'createOrder'])
    expect(calls.swaps).toEqual(['sell teth'])
    const created = calls.orders[1].call.args[0] as { orderType: number; amountIn: bigint; triggerPrice: bigint }
    expect([created.orderType, created.amountIn, created.triggerPrice]).toEqual([OrderType.STOP_LOSS, 5n * 10n ** 18n, P('2500')])
  })
  test('take-profits and limits are left alone and never counted as sellable', async () => {
    const tp = stopOrder(9n, 3n * 10n ** 18n, OrderType.TAKE_PROFIT)
    const { r } = await reduce('close 100% of tETH sl 2000', { eth: 7n * 10n ** 18n, openOrders: [tp] })
    expect(errorOf(r)).toMatch(/Only 7 tETH is free to sell/)
  })
  test('a break-even above the price would trigger at once, so it is refused; no history means no guess', async () => {
    const above = await reduce('close 50% of tETH and move stop to breakeven', { breakeven: P('3500') })
    expect(errorOf(above.r)).toMatch(/trigger at once/)
    const none = await reduce('close 50% of tETH and move stop to breakeven', { breakeven: null })
    expect(errorOf(none.r)).toMatch(/cannot work out your break-even/)
  })
  test('closing everything needs no new stop', async () => {
    const { r } = await reduce('close all tETH sl 2000', { eth: 2n * 10n ** 18n })
    if (!r.ok) throw new Error(r.error)
    expect(r.plan.lines.find(([k]) => k === 'New stop-loss')?.[1]).toMatch(/None: nothing is left/)
  })
})

describe('cancel by price', () => {
  const o = (type: number, side: number, trigger: string, base = ETH.address) => ({ orderType: type, side, triggerPrice: P(trigger), base, status: Status.OPEN })
  test('limit orders below the market, and only those', () => {
    const where = { relation: 'below' as const, type: 'limit' as const }
    const now = P('3000')
    expect(matchesWhere(o(OrderType.LIMIT, Side.BUY, '2500'), where, now, 'tETH')).toBe(true)
    expect(matchesWhere(o(OrderType.LIMIT, Side.BUY, '3500'), where, now, 'tETH')).toBe(false)
    expect(matchesWhere(o(OrderType.STOP_LOSS, Side.SELL, '2500'), where, now, 'tETH')).toBe(false)
    expect(matchesWhere({ ...o(OrderType.LIMIT, Side.BUY, '2500'), status: Status.CANCELLED }, where, now, 'tETH')).toBe(false)
  })
  test('a side, a token or a price narrows it; with no price to compare nothing matches', () => {
    expect(matchesWhere(o(OrderType.LIMIT, Side.SELL, '4000'), { relation: 'above', side: 'sell' }, P('3000'), 'tETH')).toBe(true)
    expect(matchesWhere(o(OrderType.LIMIT, Side.BUY, '4000'), { relation: 'above', side: 'sell' }, P('3000'), 'tETH')).toBe(false)
    expect(matchesWhere(o(OrderType.LIMIT, Side.BUY, '2500'), { relation: 'below', token: 'tBTC' }, P('3000'), 'tETH')).toBe(false)
    expect(matchesWhere(o(OrderType.LIMIT, Side.BUY, '2500'), { relation: 'below' }, null, 'tETH')).toBe(false)
    expect(matchesWhere(o(OrderType.LIMIT, Side.BUY, '2500'), { relation: 'below', price: '90000' }, P('90000'), 'tETH')).toBe(true)
  })
})
