/**
 * Confirmation plans for the strategy commands: bracket, TWAP, ladder, and closing part of a position with the stop moved. Each one is built
 * from live data (oracle, balances, open orders, the contract's own limits), reads back every figure it will use, and only sends anything
 * when the trader confirms and the wallet signs, exactly like a single order. The arithmetic is in strategies.ts; this file puts the pieces
 * together and does the checks that need the chain.
 */
import type { Address, Hex } from 'viem'
import type { TokenInfo } from '../networks'
import { formatPrice18, formatToken, parsePrice18, parseTokenAmount, quoteForBase, toInputString } from '../math'
import { OrderType, Side, Status, type OrderView } from '../types'
import type { Plan, PlanResult } from './engine'
import type { Amount, Intent } from './parser'
import { bracketLevels, dipPrice, fmtSpan, ladderPrices, splitEqual, twapFromEvery, twapFromSpan, type Level } from './strategies'

export interface StrategyDeps {
  quote: TokenInfo
  address: Address | undefined
  slippageBps: number
  expiryDays: number
  resolveToken: (name: string) => { token: TokenInfo } | { error: string }
  resolveAmount: (amount: Amount, token: TokenInfo) => Promise<{ value: bigint } | { error: string }>
  balanceOf: (token: Address) => Promise<bigint>
  ordersReady: (base: TokenInfo) => Promise<{ orders: Address; price18: bigint } | { error: string }>
  gaslessCovers: (token: TokenInfo, orders: Address, amount: bigint) => Promise<boolean>
  callOrders: (label: string, orders: Address, call: { functionName: string; args: readonly unknown[] }, escrow: { token: TokenInfo; amount: bigint } | null, progress: (m: string) => void, hashes: Hex[]) => Promise<void>
  /** The contract's own limits: shortest DCA interval, most buys in a plan, smallest order in USDC units. Defaults when the contract cannot say. */
  limits: () => Promise<{ minInterval: number; maxBuys: number; minOrder: bigint }>
  planSwap: (side: 'buy' | 'sell', token: string, amount: Amount) => Promise<PlanResult>
  openOrders: () => OrderView[]
  /** The average price paid for the coins still held, from the trade log, or null when it cannot be worked out. */
  breakeven: (base: TokenInfo) => Promise<bigint | null>
  /** The id of the newest order of this wallet, for remembering which order a bracket's exits belong to. */
  lastOrderId: (orders: Address) => Promise<bigint | null>
  rememberExit: (e: PendingExit) => void
}

/** What a bracket with a limit entry owes once the entry has filled: the take-profit and stop-loss, as prices. Kept in this browser. */
export interface PendingExit {
  orderId: string
  token: string
  tp: string
  sl: string
  createdAt: number
}

type Sub<K extends Intent['kind']> = Extract<Intent, { kind: K }>
const fail = (error: string): PlanResult => ({ ok: false, error })
const px = (q: TokenInfo, v: bigint) => `${formatPrice18(v)} ${q.symbol}`

function toLevel(spec: { abs: string } | { pct: number }): Level | null {
  if ('pct' in spec) return { pct: spec.pct }
  const v = parsePrice18(spec.abs)
  return v ? { abs: v } : null
}

const gaslessLine = (free: boolean): [string, string][] => (free ? [['Network fee', 'Paid by Tactora (gasless: you sign, nothing is sent from your wallet)']] : [])

// ---------------------------------------------------------------- bracket

export async function planBracket(intent: Sub<'bracket'>, d: StrategyDeps): Promise<PlanResult> {
  if (!d.address) return fail('Connect your wallet first.')
  const r = d.resolveToken(intent.token)
  if ('error' in r) return fail(r.error)
  const base = r.token
  const ready = await d.ordersReady(base)
  if ('error' in ready) return fail(ready.error)
  const { orders, price18: now } = ready
  const q = d.quote
  const amount = parseTokenAmount(intent.amount, q.decimals)
  if (!amount) return fail(`"${intent.amount}" is not a valid ${q.symbol} amount.`)
  const balance = await d.balanceOf(q.address)
  if (amount > balance) return fail(`You have ${formatToken(balance, q.decimals, 2)} ${q.symbol}, less than the ${formatToken(amount, q.decimals, 2)} to spend.`)
  const limits = await d.limits()
  if (limits.minOrder > 0n && amount < limits.minOrder) return fail(`That is below the minimum order size of ${formatToken(limits.minOrder, q.decimals, 6)} ${q.symbol}.`)

  let entry: bigint
  if (intent.entry.mode === 'market') entry = now
  else if (intent.entry.mode === 'limit') {
    const v = parsePrice18(intent.entry.price)
    if (!v) return fail('The entry price is not valid.')
    entry = v
  } else entry = dipPrice(now, intent.entry.pct)
  const tp = toLevel(intent.tp)
  // "sl 3%" means 3% below the entry, so the percentage goes in as a fall
  const sl = 'pct' in intent.sl ? { pct: -intent.sl.pct } : toLevel(intent.sl)
  if (!tp || !sl) return fail('The take-profit and stop-loss must be prices or percentages.')
  const levels = bracketLevels(entry, tp, sl)
  if ('error' in levels) return fail(levels.error)
  const market = intent.entry.mode === 'market'
  const free = await d.gaslessCovers(q, orders, amount)

  const lines: [string, string][] = [
    ['Action', `Bracket: buy ${base.symbol}, then protect it`],
    ['Spend', `${formatToken(amount, q.decimals, 6)} ${q.symbol}`],
    [market ? 'Entry' : 'Entry (limit buy)', market ? `Market buy now, about ${px(q, now)}` : `Buy at or below ${px(q, entry)}${intent.entry.mode === 'dip' ? ` (${intent.entry.pct}% under ${px(q, now)} now)` : ''}`],
    ['Take-profit', `${px(q, levels.takeProfit)} (${(Number(((levels.takeProfit - entry) * 10_000n) / entry) / 100).toFixed(2)}% above the entry)`],
    ['Stop-loss', `${px(q, levels.stopLoss)} (${(Number(((entry - levels.stopLoss) * 10_000n) / entry) / 100).toFixed(2)}% below the entry)`],
    ['Exits are placed', market ? 'Right after the buy, as one OCO order for what you bought' : 'When the entry fills. You confirm them then; they cannot exist before you own the coins'],
    ['Max slippage', `${(d.slippageBps / 100).toFixed(2)}%`],
    ...gaslessLine(free),
  ]
  const warnings = market
    ? ['This is two steps: the swap, then the OCO order for the coins it brings. If the price has moved so far that the exits are no longer on the right side of it, the swap still stands and I will tell you the OCO command to place instead.']
    : ['The entry waits in the order contract until the price comes down to it. When it fills, this chat offers the take-profit and stop-loss as one OCO order for you to confirm.']

  const plan: Plan = {
    scope: market ? 'swap' : 'orders',
    title: `Bracket ${base.symbol}`,
    lines,
    warnings,
    valueUsdc: Number(amount) / 10 ** q.decimals,
    builtAt: Date.now(),
    run: async (progress) => {
      const hashes: Hex[] = []
      if (!market) {
        const expiry = Math.floor(Date.now() / 1000) + d.expiryDays * 86400
        await d.callOrders('Create entry order', orders, { functionName: 'createOrder', args: [{ base: base.address, side: Side.BUY, orderType: OrderType.LIMIT, amountIn: amount, triggerPrice: entry, limitPrice: 0n, trailBps: 0, maxSlippageBps: d.slippageBps, expiry }] }, { token: q, amount }, progress, hashes)
        const id = await d.lastOrderId(orders)
        if (id !== null) d.rememberExit({ orderId: id.toString(), token: base.symbol, tp: toInputString(levels.takeProfit, 18), sl: toInputString(levels.stopLoss, 18), createdAt: Date.now() })
        return { summary: `Entry order placed. When it fills, I will offer the take-profit at ${px(q, levels.takeProfit)} and the stop-loss at ${px(q, levels.stopLoss)}.`, hashes }
      }
      const swap = await d.planSwap('buy', intent.token, { kind: 'usdc', value: intent.amount })
      if (!swap.ok) throw new Error(swap.error)
      const before = await d.balanceOf(base.address)
      const done = await swap.plan.run(progress)
      hashes.push(...done.hashes)
      const got = (await d.balanceOf(base.address)) - before
      if (got <= 0n) return { summary: `The buy went through, but I could not see the coins arrive, so no exits were placed. Place them with: oco all ${base.symbol} sl ${toInputString(levels.stopLoss, 18)} tp ${toInputString(levels.takeProfit, 18)}`, hashes }
      try {
        const expiry = Math.floor(Date.now() / 1000) + d.expiryDays * 86400
        progress('Now the exits: take-profit and stop-loss as one OCO order.')
        await d.callOrders('Create exits (OCO)', orders, { functionName: 'createOrder', args: [{ base: base.address, side: Side.SELL, orderType: OrderType.OCO, amountIn: got, triggerPrice: levels.stopLoss, limitPrice: levels.takeProfit, trailBps: 0, maxSlippageBps: d.slippageBps, expiry }] }, { token: base, amount: got }, progress, hashes)
        return { summary: `Bought ${formatToken(got, base.decimals, 6)} ${base.symbol} and placed the exits: take-profit ${px(q, levels.takeProfit)}, stop-loss ${px(q, levels.stopLoss)}.`, hashes }
      } catch {
        return { summary: `Bought ${formatToken(got, base.decimals, 6)} ${base.symbol}, but the exits were not placed (the price may have moved, or you declined). Place them with: oco ${toInputString(got, base.decimals)} ${base.symbol} sl ${toInputString(levels.stopLoss, 18)} tp ${toInputString(levels.takeProfit, 18)}`, hashes }
      }
    },
  }
  return { ok: true, plan }
}

// ---------------------------------------------------------------- TWAP

export async function planTwap(intent: Sub<'twap'>, d: StrategyDeps): Promise<PlanResult> {
  if (!d.address) return fail('Connect your wallet first.')
  const r = d.resolveToken(intent.token)
  if ('error' in r) return fail(r.error)
  const base = r.token
  const ready = await d.ordersReady(base)
  if ('error' in ready) return fail(ready.error)
  const q = d.quote
  const total = parseTokenAmount(intent.total, q.decimals)
  if (!total) return fail(`"${intent.total}" is not a valid ${q.symbol} amount.`)
  const limits = await d.limits()
  const sched = intent.spanSeconds !== undefined ? twapFromSpan(intent.spanSeconds, limits.minInterval, limits.maxBuys, intent.buys) : twapFromEvery(intent.buys ?? 0, intent.everySeconds ?? 0, limits.minInterval, limits.maxBuys)
  if ('error' in sched) return fail(sched.error)
  const perBuy = total / BigInt(sched.buys)
  const budget = perBuy * BigInt(sched.buys)
  if (limits.minOrder > 0n && perBuy < limits.minOrder) return fail(`Each of the ${sched.buys} buys would be ${formatToken(perBuy, q.decimals, 6)} ${q.symbol}, below the minimum order size of ${formatToken(limits.minOrder, q.decimals, 6)} ${q.symbol}. Use fewer buys.`)
  const balance = await d.balanceOf(q.address)
  if (budget > balance) return fail(`The whole budget (${formatToken(budget, q.decimals, 2)} ${q.symbol}) is escrowed now, but you have ${formatToken(balance, q.decimals, 2)}.`)
  const free = await d.gaslessCovers(q, ready.orders, budget)
  const dust = total - budget
  const plan: Plan = {
    scope: 'dca',
    title: `TWAP into ${base.symbol}`,
    lines: [
      ['Action', `Spread a buy of ${base.symbol} over time`],
      ['Total', `${formatToken(budget, q.decimals, 6)} ${q.symbol}`],
      ['Buys', `${sched.buys} of ${formatToken(perBuy, q.decimals, 6)} ${q.symbol}`],
      ['Schedule', `The first buy as soon as a keeper picks it up, then one every ${fmtSpan(sched.every)}. The last is about ${fmtSpan(sched.span)} after the first.`],
      ['Budget escrowed now', `${formatToken(budget, q.decimals, 6)} ${q.symbol}`],
      ['Max slippage per buy', `${(d.slippageBps / 100).toFixed(2)}%`],
      ...gaslessLine(free),
    ],
    warnings: [
      'A TWAP here is a DCA plan with its own spacing. The whole budget is escrowed in the order contract now, each buy runs when a keeper submits it, and you can pause, resume or cancel and withdraw the rest at any time.',
      ...(dust > 0n ? [`${formatToken(dust, q.decimals, 6)} ${q.symbol} is left out so every buy is the same size.`] : []),
    ],
    valueUsdc: Number(budget) / 10 ** q.decimals,
    builtAt: Date.now(),
    run: async (progress) => {
      const hashes: Hex[] = []
      await d.callOrders('Create TWAP plan', ready.orders, { functionName: 'createDca', args: [base.address, perBuy, sched.buys, sched.every, 0, d.slippageBps, 0n] }, { token: q, amount: budget }, progress, hashes)
      return { summary: `TWAP created: ${sched.buys} buys of ${formatToken(perBuy, q.decimals, 6)} ${q.symbol}, one every ${fmtSpan(sched.every)}.`, hashes }
    },
  }
  return { ok: true, plan }
}

// ---------------------------------------------------------------- ladder

export async function planLadder(intent: Sub<'ladder'>, d: StrategyDeps): Promise<PlanResult> {
  if (!d.address) return fail('Connect your wallet first.')
  const r = d.resolveToken(intent.token)
  if ('error' in r) return fail(r.error)
  const base = r.token
  const ready = await d.ordersReady(base)
  if ('error' in ready) return fail(ready.error)
  const { orders, price18: now } = ready
  const q = d.quote
  const buy = intent.side === 'buy'
  const escrow = buy ? q : base
  const a = await d.resolveAmount(intent.amount, escrow)
  if ('error' in a) return fail(a.error)
  const from = parsePrice18(intent.from)
  const to = parsePrice18(intent.to)
  if (!from || !to) return fail('The prices of the ladder are not valid.')
  let prices: bigint[]
  try {
    prices = ladderPrices(from, to, intent.count)
  } catch (e) {
    return fail(e instanceof Error ? e.message : 'The ladder is not valid.')
  }
  const parts = splitEqual(a.value, intent.count)
  const limits = await d.limits()
  const valueOf = (amountIn: bigint, price: bigint) => (buy ? amountIn : quoteForBase(amountIn, price, base.decimals, q.decimals))
  const small = parts.findIndex((p, i) => limits.minOrder > 0n && valueOf(p, prices[i]) < limits.minOrder)
  if (small >= 0) return fail(`Rung ${small + 1} would be about ${formatToken(valueOf(parts[small], prices[small]), q.decimals, 6)} ${q.symbol}, below the minimum order size of ${formatToken(limits.minOrder, q.decimals, 6)} ${q.symbol}. Use fewer orders or a larger total.`)
  const free = await d.gaslessCovers(escrow, orders, a.value)
  const immediate = prices.filter((p) => (buy ? p >= now : p <= now)).length
  const show = (v: bigint) => `${formatToken(v, escrow.decimals, 6)} ${escrow.symbol}`
  const plan: Plan = {
    scope: 'orders',
    title: `${buy ? 'Buy' : 'Sell'} ladder, ${base.symbol}`,
    lines: [
      ['Action', `${intent.count} limit ${intent.side} orders of ${base.symbol}, evenly spaced`],
      ['Range', `${px(q, from)} to ${px(q, to)}`],
      ['Total escrowed', show(a.value)],
      ...parts.map((p, i): [string, string] => [`Order ${i + 1}`, `${show(p)} ${buy ? 'buys at or below' : 'sells at or above'} ${px(q, prices[i])}`]),
      ['Max slippage', `${(d.slippageBps / 100).toFixed(2)}%`],
      ...gaslessLine(free),
    ],
    warnings: [
      `${intent.count} separate orders are created, one after another${free ? ' (two signatures at most: the approval and each order are signed, none is sent from your wallet)' : ', each confirmed in your wallet'}. If you stop partway, the ones already created stay open and you can cancel them.`,
      ...(immediate > 0 ? [`${immediate} of the rungs ${buy ? 'are at or above' : 'are at or below'} the current price ${px(q, now)}, so ${immediate === 1 ? 'it' : 'they'} can fill as soon as a keeper picks ${immediate === 1 ? 'it' : 'them'} up.`] : []),
    ],
    valueUsdc: buy ? Number(a.value) / 10 ** q.decimals : Number(valueOf(a.value, now)) / 10 ** q.decimals,
    builtAt: Date.now(),
    run: async (progress) => {
      const hashes: Hex[] = []
      const expiry = Math.floor(Date.now() / 1000) + d.expiryDays * 86400
      for (let i = 0; i < parts.length; i++) {
        progress(`Order ${i + 1} of ${parts.length}…`)
        // The first order approves the whole total once; the others find the allowance already there.
        await d.callOrders(`Create order ${i + 1} of ${parts.length}`, orders, { functionName: 'createOrder', args: [{ base: base.address, side: buy ? Side.BUY : Side.SELL, orderType: OrderType.LIMIT, amountIn: parts[i], triggerPrice: prices[i], limitPrice: 0n, trailBps: 0, maxSlippageBps: d.slippageBps, expiry }] }, { token: escrow, amount: i === 0 ? a.value : parts[i] }, progress, hashes)
      }
      return { summary: `Ladder created: ${parts.length} limit ${intent.side} orders from ${px(q, from)} to ${px(q, to)}.`, hashes }
    },
  }
  return { ok: true, plan }
}

// ---------------------------------------------------------------- close part of a position and move the stop

const STOP_TYPES: number[] = [OrderType.STOP_LOSS, OrderType.STOP_LIMIT, OrderType.TRAILING_STOP]

export async function planReduce(intent: Sub<'reduce'>, d: StrategyDeps): Promise<PlanResult> {
  if (!d.address) return fail('Connect your wallet first.')
  const r = d.resolveToken(intent.token)
  if ('error' in r) return fail(r.error)
  const base = r.token
  const ready = await d.ordersReady(base)
  if ('error' in ready) return fail(ready.error)
  const { orders, price18: now } = ready
  const q = d.quote
  const wallet = await d.balanceOf(base.address)
  const sells = d.openOrders().filter((o) => o.status === Status.OPEN && o.base.toLowerCase() === base.address.toLowerCase() && o.side === Side.SELL)
  const stops = sells.filter((o) => STOP_TYPES.includes(o.orderType))
  const kept = sells.filter((o) => !STOP_TYPES.includes(o.orderType))
  const stopEscrow = stops.reduce((n, o) => n + o.amountIn, 0n)
  const keptEscrow = kept.reduce((n, o) => n + o.amountIn, 0n)
  const free = wallet + stopEscrow
  const position = free + keptEscrow
  if (position <= 0n) return fail(`You hold no ${base.symbol}.`)

  let closeQty: bigint
  if (intent.amount.kind === 'percent') closeQty = (position * BigInt(Math.round(intent.amount.value * 100))) / 10_000n
  else if (intent.amount.kind === 'all') closeQty = free
  else if (intent.amount.kind === 'token') {
    const v = parseTokenAmount(intent.amount.value, base.decimals)
    if (!v) return fail(`"${intent.amount.value}" is not a valid ${base.symbol} amount.`)
    closeQty = v
  } else return fail('Closing takes an amount of the token, a percentage, or "all".')
  if (closeQty <= 0n) return fail('That rounds to nothing to close.')
  if (closeQty > free) return fail(`Only ${formatToken(free, base.decimals, 6)} ${base.symbol} is free to sell: ${formatToken(keptEscrow, base.decimals, 6)} sits in other open orders (limits, take-profits and OCO orders are left alone). Cancel those first, or close less.`)
  const remaining = free - closeQty

  let stopPrice: bigint | null = null
  let stopNote = ''
  if (remaining > 0n) {
    if (intent.stopAt === 'breakeven') {
      stopPrice = await d.breakeven(base)
      if (stopPrice === null) return fail(`I cannot work out your break-even for ${base.symbol} from your trade history (no recorded buys for what you hold). Give the stop price yourself: close ${intent.amount.kind === 'percent' ? `${intent.amount.value}%` : 'part'} of ${base.symbol} sl <price>.`)
      stopNote = 'your break-even: the average price you paid for what you still hold'
    } else {
      stopPrice = parsePrice18(intent.stopAt.abs)
      if (!stopPrice) return fail('The stop price is not valid.')
    }
    if (stopPrice >= now) return fail(`The stop would be ${px(q, stopPrice)}, but the price is ${px(q, now)} now. A stop-loss must be below the current price, so it would trigger at once. Choose a lower stop.`)
  }

  const sale = closeQty > 0n ? await d.planSwap('sell', intent.token, { kind: 'token', value: toInputString(closeQty, base.decimals) }) : null
  if (sale && !sale.ok) return sale
  const limits = await d.limits()
  if (remaining > 0n && limits.minOrder > 0n && quoteForBase(remaining, now, base.decimals, q.decimals) < limits.minOrder) return fail(`What would remain (${formatToken(remaining, base.decimals, 6)} ${base.symbol}) is below the minimum order size for a stop. Close all of it instead.`)
  const gasless = await d.gaslessCovers(base, orders, remaining > 0n ? remaining : 1n)
  const lines: [string, string][] = [
    ['Action', `Close part of ${base.symbol} and move the stop`],
    ...(stops.length > 0 ? ([['Cancel old stops', stops.map((o) => `#${o.id} (${formatToken(o.amountIn, base.decimals, 6)} ${base.symbol})`).join(', ')]] as [string, string][]) : ([['Old stops', 'None open']] as [string, string][])),
    ['Sell at market', `${formatToken(closeQty, base.decimals, 6)} ${base.symbol} of ${formatToken(position, base.decimals, 6)} held`],
    ...(sale && sale.ok ? sale.plan.lines.filter(([k]) => k === 'You receive (est.)' || k === 'Minimum received') : []),
    ...(remaining > 0n && stopPrice !== null ? ([['New stop-loss', `${formatToken(remaining, base.decimals, 6)} ${base.symbol} sells if the price falls to ${px(q, stopPrice)}${stopNote ? ` (${stopNote})` : ''}`]] as [string, string][]) : ([['New stop-loss', 'None: nothing is left']] as [string, string][])),
    ...(kept.length > 0 ? ([['Left alone', `${kept.length} other open order${kept.length === 1 ? '' : 's'} (${formatToken(keptEscrow, base.decimals, 6)} ${base.symbol})`]] as [string, string][]) : []),
    ...gaslessLine(gasless),
  ]
  const plan: Plan = {
    scope: 'swap',
    title: `Close part of ${base.symbol}`,
    lines,
    warnings: [
      `Steps: ${stops.length > 0 ? 'cancel the old stops, ' : ''}sell, then${remaining > 0n ? ' place the new stop' : ' done'}. Each is confirmed on its own. If you stop partway, what already happened stays: the coins you have are yours and unprotected until the new stop exists.`,
    ],
    valueUsdc: sale && sale.ok ? sale.plan.valueUsdc : null,
    builtAt: Date.now(),
    run: async (progress) => {
      const hashes: Hex[] = []
      for (const o of stops) await d.callOrders(`Cancel stop #${o.id}`, orders, { functionName: 'cancelOrder', args: [o.id] }, null, progress, hashes)
      if (sale && sale.ok) hashes.push(...(await sale.plan.run(progress)).hashes)
      if (remaining > 0n && stopPrice !== null) {
        const expiry = Math.floor(Date.now() / 1000) + d.expiryDays * 86400
        await d.callOrders('Create new stop-loss', orders, { functionName: 'createOrder', args: [{ base: base.address, side: Side.SELL, orderType: OrderType.STOP_LOSS, amountIn: remaining, triggerPrice: stopPrice, limitPrice: 0n, trailBps: 0, maxSlippageBps: d.slippageBps, expiry }] }, { token: base, amount: remaining }, progress, hashes)
      }
      return { summary: `Closed ${formatToken(closeQty, base.decimals, 6)} ${base.symbol}${remaining > 0n && stopPrice !== null ? ` and set a stop-loss on the rest at ${px(q, stopPrice)}` : ''}.`, hashes }
    },
  }
  return { ok: true, plan }
}

// ---------------------------------------------------------------- cancel by price

/** Whether an open order matches a "cancel limit orders below market" request. `ref` is the price each order is compared with. */
export function matchesWhere(o: Pick<OrderView, 'orderType' | 'side' | 'triggerPrice' | 'base' | 'status'>, where: NonNullable<Sub<'cancel_all'>['where']>, ref: bigint | null, baseSymbol: string | undefined): boolean {
  if (o.status !== Status.OPEN) return false
  if (where.type === 'limit' && o.orderType !== OrderType.LIMIT) return false
  if (where.side && (where.side === 'buy' ? o.side !== Side.BUY : o.side !== Side.SELL)) return false
  if (where.token && baseSymbol?.toLowerCase() !== where.token.toLowerCase()) return false
  if (ref === null) return false
  return where.relation === 'below' ? o.triggerPrice < ref : o.triggerPrice > ref
}
