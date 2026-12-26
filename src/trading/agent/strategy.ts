/**
 * The Strategy schema of the Agent Strategy Studio: one structured object that the chat, the visual builder and the saved list all share.
 *
 * A strategy never trades by itself. It is data that compiles (compileStrategy) into commands of the strict Agent grammar, and each of those
 * goes through the same plan, readback, permission gate and wallet signature as a typed command. This file holds only pure functions:
 * validation of anything that claims to be a strategy (so model or parser output can never skip it), the rules of which combinations the
 * order contract can really do, the compile step, and the text of the preview card. Nothing here sends anything.
 *
 * What the contract can do decides what a strategy may say. A buy after a rise (a stop-buy) and a scheduled sell do not exist on chain, so
 * validation refuses them with a sentence instead of pretending.
 */

export const STRATEGY_VERSION = 1

/** The builder's ready-made strategies, by id. The admin panel counts which of them people start from. */
export const TEMPLATE_NAMES: Record<string, string> = { 'dip-hunter': 'Dip Hunter', 'smart-dca': 'Smart DCA', 'profit-lock': 'Profit Lock', 'usdc-accumulator': 'USDC Accumulator' }

export type StrategyAction = 'buy' | 'sell' | 'dca' | 'trim' | 'rebalance'
export type Frequency = 'hourly' | 'daily' | 'weekly' | 'monthly'
export type ExecutionMode = 'immediate' | 'scheduled' | 'conditional' | 'escrow'
export type StrategyStatus = 'draft' | 'pending' | 'active' | 'paused' | 'completed' | 'cancelled'
export type StrategySource = 'chat' | 'builder' | 'template'
export type SizingUnit = 'usdc' | 'percent' | 'token'

export type Entry =
  | { type: 'immediate' }
  | { type: 'price_below'; price: number }
  | { type: 'price_above'; price: number }
  /** A fall of `pct` percent from the oracle price at the moment the strategy is activated. */
  | { type: 'pct_drop'; pct: number }
  | { type: 'pct_rise'; pct: number }
  /** A buy every `every` for `days` days. `priceCeiling`: no buy above this price (null: no ceiling). */
  | { type: 'schedule'; every: Frequency; days: number; priceCeiling: number | null }
  /** Several limit orders spread between two moves from the price at activation (below it for a buy, above it for a sell). */
  | { type: 'ladder'; fromPct: number; toPct: number; orders: number }

export interface Sizing {
  unit: SizingUnit
  /** USDC to spend (buy), per-buy USDC (dca), percent of the holding (sell, trim, rebalance) or token units. */
  amount: number
  /** Largest single execution in USDC. null: the size itself is the limit. */
  maxPerTrigger: number | null
  /** Most USDC the strategy may ever spend. Required for anything that spends USDC. null for sells. */
  maxTotalBudget: number | null
  /** Rebalance only: USDC bought with the proceeds. */
  buyAmount?: number | null
}

export interface ExitRisk {
  takeProfitPct: number | null
  stopLossPct: number | null
  maxSlippagePct: number
  expiryDays: number | null
}

export interface LinkedItems {
  orders: string[]
  dcas: string[]
}

export interface Strategy {
  version: typeof STRATEGY_VERSION
  id: string
  name: string
  summary: string
  action: StrategyAction
  /** tokenIn is what is spent or sold, tokenOut what is received. A buy is USDC to token, a sell token to USDC. */
  pair: { tokenIn: string; tokenOut: string }
  entryCondition: Entry
  sizing: Sizing
  exitAndRisk: ExitRisk
  executionMode: ExecutionMode
  guardrails: { cooldownMinutes: number | null }
  status: StrategyStatus
  source: StrategySource
  /** The template it was started from, when `source` is 'template'. */
  template?: string
  /** The wallet that activated it. null while it is only a draft. */
  owner: string | null
  createdAt: number
  updatedAt: number
  /** Highest order and DCA id of the wallet when it was activated, to find what the activation created. */
  baseline: { order: string; dca: string } | null
  linked: LinkedItems
  /** Hashes of the confirmed transactions. */
  txHashes: string[]
  /** How it was paused: DCA plans are paused on chain, orders are cancelled and refunded. */
  pausedAs: 'dca' | 'orders' | null
  lastError: string | null
  /** What the Agent assumed when it read a sentence, shown on the card. */
  assumptions: string[]
}

export interface FieldError {
  field: string
  message: string
}

export type ValidateResult = { ok: true; strategy: Strategy } | { ok: false; errors: FieldError[] }

export interface ValidateContext {
  /** The quote currency, normally USDC. */
  quote: string
  /** Tradable token symbols. Empty: not checked (a saved strategy read back without the live list). */
  tokens: string[]
}

export const ACTIONS: readonly StrategyAction[] = ['buy', 'sell', 'dca', 'trim', 'rebalance']
export const FREQUENCIES: readonly Frequency[] = ['hourly', 'daily', 'weekly', 'monthly']
export const ENTRY_TYPES = ['immediate', 'price_below', 'price_above', 'pct_drop', 'pct_rise', 'schedule', 'ladder'] as const
export const STATUSES: readonly StrategyStatus[] = ['draft', 'pending', 'active', 'paused', 'completed', 'cancelled']

export const FREQUENCY_SECONDS: Record<Frequency, number> = { hourly: 3_600, daily: 86_400, weekly: 604_800, monthly: 2_592_000 }
export const MAX_SPEND_USDC = 1_000_000
export const MAX_LADDER_ORDERS = 20

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const pos = (v: unknown): v is number => isNum(v) && v > 0

/** Text that came from a model or a stored row: no control characters, a fixed length. */
export function cleanText(v: unknown, max: number): string {
  // eslint-disable-next-line no-control-regex
  return isStr(v) ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

/** Whole runs of a schedule: hourly 24 a day, weekly a seventh, monthly a thirtieth. */
export function scheduleRuns(every: Frequency, days: number): number {
  if (every === 'hourly') return days * 24
  if (every === 'daily') return days
  if (every === 'weekly') return Math.floor(days / 7)
  return Math.floor(days / 30)
}

/** Most USDC the strategy will spend if every part of it runs. 0 for strategies that only sell. */
export function totalSpend(s: Pick<Strategy, 'action' | 'entryCondition' | 'sizing'>): number {
  if (s.action === 'buy') return s.sizing.amount
  if (s.action === 'dca') return s.entryCondition.type === 'schedule' ? s.sizing.amount * scheduleRuns(s.entryCondition.every, s.entryCondition.days) : 0
  if (s.action === 'rebalance') return s.sizing.buyAmount ?? 0
  return 0
}

/** The execution mode that the entry and the exits imply. The builder sets it, validation checks it, so the two cannot disagree. */
export function deriveMode(s: Pick<Strategy, 'action' | 'entryCondition' | 'exitAndRisk'>): ExecutionMode {
  const e = s.entryCondition
  if (e.type === 'schedule') return 'scheduled'
  if (e.type === 'ladder') return 'escrow'
  const exits = s.exitAndRisk.takeProfitPct !== null || s.exitAndRisk.stopLossPct !== null
  if (e.type === 'immediate') return exits && s.action === 'buy' ? 'escrow' : exits ? 'conditional' : 'immediate'
  // a conditional buy with both exits is a bracket: the budget is escrowed and the exits follow the fill
  if (s.action === 'buy' && exits) return 'escrow'
  return 'conditional'
}

const MODE_TEXT: Record<ExecutionMode, string> = {
  immediate: 'Immediate: a market swap that runs once you confirm. Nothing waits on chain.',
  scheduled: 'Scheduled: a DCA plan. The whole budget is escrowed in the order contract and a keeper makes each buy on schedule.',
  conditional: 'Conditional: an order waits in the order contract and fills when the price reaches it.',
  escrow: 'Escrow-backed: the budget is locked in the order contract, in one or more orders, until they fill or you cancel.',
}
export const modeText = (m: ExecutionMode) => MODE_TEXT[m]

export const ACTION_LABEL: Record<StrategyAction, string> = { buy: 'Buy', sell: 'Sell', dca: 'DCA buy', trim: 'Trim', rebalance: 'Rebalance' }

const err = (errors: FieldError[], field: string, message: string) => void errors.push({ field, message })
const bad = (errors: FieldError[], field: string, message: string): null => (err(errors, field, message), null)

function readEntry(raw: unknown, errors: FieldError[]): Entry | null {
  if (!isObj(raw) || !isStr(raw.type)) {
    err(errors, 'entryCondition', 'Choose when the strategy acts.')
    return null
  }
  switch (raw.type) {
    case 'immediate':
      return { type: 'immediate' }
    case 'price_below':
    case 'price_above': {
      if (!pos(raw.price)) return bad(errors, 'entryCondition.price', 'The price level must be a number above zero.')
      return { type: raw.type, price: raw.price }
    }
    case 'pct_drop':
    case 'pct_rise': {
      if (!pos(raw.pct) || raw.pct >= (raw.type === 'pct_drop' ? 100 : 10_000)) return bad(errors, 'entryCondition.pct', raw.type === 'pct_drop' ? 'A drop is a percentage above 0 and below 100.' : 'A rise is a percentage above 0.')
      return { type: raw.type, pct: raw.pct }
    }
    case 'schedule': {
      if (!isStr(raw.every) || !(FREQUENCIES as readonly string[]).includes(raw.every)) return bad(errors, 'entryCondition.every', 'Choose hourly, daily, weekly or monthly.')
      if (!isNum(raw.days) || !Number.isInteger(raw.days) || raw.days < 1 || raw.days > 365) return bad(errors, 'entryCondition.days', 'The duration is a whole number of days, 1 to 365.')
      const ceiling = raw.priceCeiling === null || raw.priceCeiling === undefined ? null : raw.priceCeiling
      if (ceiling !== null && !pos(ceiling)) return bad(errors, 'entryCondition.priceCeiling', 'The price ceiling must be above zero, or empty for none.')
      return { type: 'schedule', every: raw.every as Frequency, days: raw.days, priceCeiling: ceiling }
    }
    case 'ladder': {
      if (!pos(raw.fromPct) || !pos(raw.toPct)) return bad(errors, 'entryCondition.fromPct', 'Both ends of the ladder are percentages above 0.')
      if (raw.fromPct === raw.toPct) return bad(errors, 'entryCondition.toPct', 'The two ends of a ladder must differ.')
      if (!isNum(raw.orders) || !Number.isInteger(raw.orders) || raw.orders < 2 || raw.orders > MAX_LADDER_ORDERS) return bad(errors, 'entryCondition.orders', `A ladder has 2 to ${MAX_LADDER_ORDERS} orders.`)
      return { type: 'ladder', fromPct: raw.fromPct, toPct: raw.toPct, orders: raw.orders }
    }
    default:
      err(errors, 'entryCondition.type', 'That trigger is not one of: now, price below, price above, drop, rise, schedule, ladder.')
      return null
  }
}

/**
 * Checks anything that claims to be a strategy and returns a clean, complete one, or every problem found (not only the first).
 * Unknown fields are dropped, numbers must be real numbers, tokens must be tradable, and every combination the contract cannot do is refused.
 * `raw.id`, status and bookkeeping fields are kept when present and valid, so a saved strategy survives a round trip.
 */
export function validateStrategy(raw: unknown, ctx: ValidateContext): ValidateResult {
  const errors: FieldError[] = []
  if (!isObj(raw)) return { ok: false, errors: [{ field: '', message: 'A strategy must be an object.' }] }

  const name = cleanText(raw.name, 60)
  if (!name) err(errors, 'name', 'Give the strategy a name.')
  const summary = cleanText(raw.summary, 300)

  const action = raw.action
  if (!isStr(action) || !(ACTIONS as readonly string[]).includes(action)) err(errors, 'action', 'The action must be buy, sell, dca, trim or rebalance.')
  const act = action as StrategyAction

  const known = (sym: string) => ctx.tokens.length === 0 || ctx.tokens.some((t) => t.toLowerCase() === sym.toLowerCase())
  const canon = (sym: string) => ctx.tokens.find((t) => t.toLowerCase() === sym.toLowerCase()) ?? sym
  const quote = ctx.quote
  const isQuote = (sym: string) => sym.toLowerCase() === quote.toLowerCase()
  let tokenIn = ''
  let tokenOut = ''
  if (!isObj(raw.pair) || !isStr(raw.pair.tokenIn) || !isStr(raw.pair.tokenOut)) err(errors, 'pair', 'Choose the pair: what you spend and what you get.')
  else {
    tokenIn = cleanText(raw.pair.tokenIn, 20)
    tokenOut = cleanText(raw.pair.tokenOut, 20)
    if (!/^[A-Za-z0-9]{2,16}$/.test(tokenIn) || !/^[A-Za-z0-9]{2,16}$/.test(tokenOut)) err(errors, 'pair', 'Token symbols are letters and digits only.')
    else if (tokenIn.toLowerCase() === tokenOut.toLowerCase()) err(errors, 'pair', 'The two sides of the pair must differ.')
    else {
      tokenIn = isQuote(tokenIn) ? quote : canon(tokenIn)
      tokenOut = isQuote(tokenOut) ? quote : canon(tokenOut)
      const buying = act === 'buy' || act === 'dca'
      if (buying && !isQuote(tokenIn)) err(errors, 'pair.tokenIn', `A buy spends ${quote}, so ${quote} goes in the first position.`)
      if ((act === 'sell' || act === 'trim') && !isQuote(tokenOut)) err(errors, 'pair.tokenOut', `A sell pays ${quote}, so ${quote} goes in the second position.`)
      if (act === 'rebalance' && (isQuote(tokenIn) || isQuote(tokenOut))) err(errors, 'pair', `A rebalance moves from one token to another, not through ${quote}.`)
      const risky = buying ? tokenOut : act === 'rebalance' ? tokenIn : tokenIn
      if (!isQuote(risky) && !known(risky)) err(errors, 'pair', `${risky} is not a token I can trade on this network.`)
      if (act === 'rebalance' && !known(tokenOut)) err(errors, 'pair', `${tokenOut} is not a token I can trade on this network.`)
    }
  }

  const entry = readEntry(raw.entryCondition, errors)

  // ---- sizing
  let sizing: Sizing | null = null
  if (!isObj(raw.sizing)) err(errors, 'sizing', 'Set the size.')
  else {
    const z = raw.sizing
    const unit = z.unit
    const wantUnit: SizingUnit[] = act === 'buy' || act === 'dca' ? ['usdc'] : act === 'trim' || act === 'rebalance' ? ['percent'] : ['percent', 'token']
    if (!isStr(unit) || !(wantUnit as string[]).includes(unit)) err(errors, 'sizing.unit', `The size of a ${act} is in ${wantUnit.join(' or ')}.`)
    if (!pos(z.amount)) err(errors, 'sizing.amount', 'The amount must be a number above zero.')
    else if (unit === 'percent' && z.amount > 100) err(errors, 'sizing.amount', 'A percentage of your holding is at most 100.')
    else if (z.amount > MAX_SPEND_USDC * 100) err(errors, 'sizing.amount', 'That amount is far above anything this app handles.')
    const maxPer = z.maxPerTrigger === null || z.maxPerTrigger === undefined ? null : z.maxPerTrigger
    if (maxPer !== null && !pos(maxPer)) err(errors, 'sizing.maxPerTrigger', 'The most per execution must be above zero, or empty.')
    const budget = z.maxTotalBudget === null || z.maxTotalBudget === undefined ? null : z.maxTotalBudget
    if (budget !== null && !pos(budget)) err(errors, 'sizing.maxTotalBudget', 'The total budget must be above zero.')
    const buyAmount = z.buyAmount === null || z.buyAmount === undefined ? null : z.buyAmount
    if (buyAmount !== null && !pos(buyAmount)) err(errors, 'sizing.buyAmount', 'The USDC to buy must be above zero.')
    if (isStr(unit) && pos(z.amount) && (maxPer === null || pos(maxPer)) && (budget === null || pos(budget)) && (buyAmount === null || pos(buyAmount))) {
      sizing = { unit: unit as SizingUnit, amount: z.amount, maxPerTrigger: maxPer, maxTotalBudget: budget, buyAmount }
    }
  }

  // ---- exits and risk
  let exits: ExitRisk | null = null
  if (!isObj(raw.exitAndRisk)) err(errors, 'exitAndRisk', 'Set the slippage limit.')
  else {
    const x = raw.exitAndRisk
    const tp = x.takeProfitPct === null || x.takeProfitPct === undefined ? null : x.takeProfitPct
    const sl = x.stopLossPct === null || x.stopLossPct === undefined ? null : x.stopLossPct
    const expiry = x.expiryDays === null || x.expiryDays === undefined ? null : x.expiryDays
    if (tp !== null && (!pos(tp) || tp > 1000)) err(errors, 'exitAndRisk.takeProfitPct', 'Take-profit is a percentage above 0 and at most 1000.')
    if (sl !== null && (!pos(sl) || sl >= 100)) err(errors, 'exitAndRisk.stopLossPct', 'Stop-loss is a percentage above 0 and below 100.')
    if (!pos(x.maxSlippagePct) || x.maxSlippagePct > 10) err(errors, 'exitAndRisk.maxSlippagePct', 'Max slippage is a percentage above 0 and at most 10.')
    if (expiry !== null && (!isNum(expiry) || !Number.isInteger(expiry) || expiry < 1 || expiry > 365)) err(errors, 'exitAndRisk.expiryDays', 'Expiry is a whole number of days, 1 to 365, or empty.')
    if ((tp === null || (pos(tp) && tp <= 1000)) && (sl === null || (pos(sl) && sl < 100)) && pos(x.maxSlippagePct) && x.maxSlippagePct <= 10 && (expiry === null || (isNum(expiry) && Number.isInteger(expiry) && expiry >= 1 && expiry <= 365))) {
      exits = { takeProfitPct: tp, stopLossPct: sl, maxSlippagePct: x.maxSlippagePct, expiryDays: expiry }
    }
  }

  let cooldown: number | null = null
  if (isObj(raw.guardrails) && raw.guardrails.cooldownMinutes !== null && raw.guardrails.cooldownMinutes !== undefined) {
    const c = raw.guardrails.cooldownMinutes
    if (!isNum(c) || !Number.isInteger(c) || c < 1 || c > 525_600) err(errors, 'guardrails.cooldownMinutes', 'The cooldown is a whole number of minutes, or empty.')
    else cooldown = c
  }

  // ---- the combinations the order contract can do
  if (entry && sizing && exits && (ACTIONS as readonly string[]).includes(act)) {
    const both = exits.takeProfitPct !== null && exits.stopLossPct !== null
    const anyExit = exits.takeProfitPct !== null || exits.stopLossPct !== null
    if (act === 'dca' && entry.type !== 'schedule') err(errors, 'entryCondition', 'A DCA strategy needs a schedule: how often and for how many days.')
    if (act !== 'dca' && entry.type === 'schedule') err(errors, 'entryCondition', 'A schedule is a DCA buy. Use the DCA action, since a scheduled sell is not possible on chain.')
    if (act === 'dca' && anyExit) err(errors, 'exitAndRisk', 'A take-profit or stop-loss cannot be attached to a scheduled buy. Protect the coins with a separate sell strategy.')
    if (act === 'rebalance' && (entry.type !== 'immediate' || anyExit)) err(errors, 'entryCondition', 'A rebalance runs now, with no exits: it sells part of one token and buys another.')
    if (act === 'rebalance' && sizing.buyAmount == null) err(errors, 'sizing.buyAmount', 'Say how many USDC of the new token to buy with the proceeds.')
    if (act !== 'rebalance' && sizing.buyAmount != null) err(errors, 'sizing.buyAmount', 'Only a rebalance buys with the proceeds.')

    if (act === 'buy') {
      if (entry.type === 'price_above' || entry.type === 'pct_rise') err(errors, 'entryCondition', 'Buying after a rise (a stop-buy) is not possible on chain. Use a price below, or a dip.')
      if (anyExit && !both) err(errors, 'exitAndRisk', 'A buy with exits needs both a take-profit and a stop-loss, or neither.')
      if (anyExit && entry.type === 'ladder') err(errors, 'exitAndRisk', 'Exits cannot be attached to a ladder. Set them on the coins once the rungs fill.')
      if (anyExit && exits.takeProfitPct !== null && exits.stopLossPct !== null && exits.takeProfitPct <= 0) err(errors, 'exitAndRisk.takeProfitPct', 'The take-profit must be above zero.')
    }
    if (act === 'sell' || act === 'trim') {
      if (entry.type === 'price_above' || entry.type === 'pct_rise') {
        if (anyExit) err(errors, 'exitAndRisk', 'This sell already triggers on a rise. Leave the take-profit and stop-loss empty.')
      } else if (entry.type === 'price_below' || entry.type === 'pct_drop') {
        if (anyExit) err(errors, 'exitAndRisk', 'This sell already triggers on a fall (a stop-loss). Leave the take-profit and stop-loss empty.')
      } else if (entry.type === 'ladder') {
        if (anyExit) err(errors, 'exitAndRisk', 'A sell ladder has no take-profit or stop-loss of its own.')
      }
    }
    if (sizing.unit === 'usdc' && (act === 'buy' || act === 'dca')) {
      if (sizing.amount > MAX_SPEND_USDC) err(errors, 'sizing.amount', `The most one strategy handles is ${MAX_SPEND_USDC.toLocaleString('en-US')} USDC.`)
      if (sizing.maxPerTrigger !== null && sizing.maxPerTrigger < sizing.amount) err(errors, 'sizing.maxPerTrigger', `One execution spends ${sizing.amount} USDC, above the limit of ${sizing.maxPerTrigger} USDC per execution.`)
      if (sizing.maxTotalBudget === null) err(errors, 'sizing.maxTotalBudget', 'Set the most this strategy may spend in total.')
      else {
        const total = totalSpend({ action: act, entryCondition: entry, sizing })
        if (total > sizing.maxTotalBudget) err(errors, 'sizing.maxTotalBudget', `The strategy would spend up to ${trimNum(total)} USDC, above the total budget of ${trimNum(sizing.maxTotalBudget)} USDC.`)
      }
    }
    if (act === 'rebalance' && sizing.buyAmount != null && sizing.maxTotalBudget !== null && sizing.buyAmount > sizing.maxTotalBudget) err(errors, 'sizing.maxTotalBudget', 'The buy is above the total budget.')
    if (entry.type === 'schedule') {
      const runs = scheduleRuns(entry.every, entry.days)
      if (runs < 2) err(errors, 'entryCondition.days', `${entry.days} day${entry.days === 1 ? '' : 's'} at ${entry.every} is ${runs} buy. A schedule needs at least 2, so lengthen it.`)
      if (cooldown !== null && cooldown * 60 > FREQUENCY_SECONDS[entry.every]) err(errors, 'guardrails.cooldownMinutes', `A cooldown of ${cooldown} minutes is longer than the ${entry.every} schedule and would skip buys.`)
    }
    if (entry.type === 'pct_drop' && act === 'buy' && !anyExit && entry.pct >= 100) err(errors, 'entryCondition.pct', 'A drop is below 100%.')
  }

  const mode = raw.executionMode
  if (errors.length === 0 && entry && sizing && exits && (ACTIONS as readonly string[]).includes(act)) {
    const draft = { action: act, entryCondition: entry, exitAndRisk: exits }
    const want = deriveMode(draft)
    if (mode !== undefined && mode !== want) err(errors, 'executionMode', `With this trigger the execution mode is "${want}", not "${typeof mode === 'string' ? mode : 'unknown'}".`)
  }
  if (errors.length > 0 || !entry || !sizing || !exits) return { ok: false, errors }

  const now = Date.now()
  const status = isStr(raw.status) && (STATUSES as readonly string[]).includes(raw.status) ? (raw.status as StrategyStatus) : 'draft'
  const linked = isObj(raw.linked) ? { orders: idList(raw.linked.orders), dcas: idList(raw.linked.dcas) } : { orders: [], dcas: [] }
  const baseline = isObj(raw.baseline) && isStr(raw.baseline.order) && isStr(raw.baseline.dca) && /^\d{1,18}$/.test(raw.baseline.order) && /^\d{1,18}$/.test(raw.baseline.dca) ? { order: raw.baseline.order, dca: raw.baseline.dca } : null
  const owner = isStr(raw.owner) && /^0x[0-9a-fA-F]{40}$/.test(raw.owner) ? raw.owner.toLowerCase() : null
  const strategy: Strategy = {
    version: STRATEGY_VERSION,
    id: isStr(raw.id) && /^[A-Za-z0-9_-]{6,64}$/.test(raw.id) ? raw.id : newStrategyId(),
    name,
    summary,
    action: act,
    pair: { tokenIn, tokenOut },
    entryCondition: entry,
    sizing,
    exitAndRisk: exits,
    executionMode: deriveMode({ action: act, entryCondition: entry, exitAndRisk: exits }),
    guardrails: { cooldownMinutes: cooldown },
    status,
    source: raw.source === 'chat' || raw.source === 'template' ? raw.source : 'builder',
    ...(raw.source === 'template' && typeof raw.template === 'string' && Object.prototype.hasOwnProperty.call(TEMPLATE_NAMES, raw.template) ? { template: raw.template } : {}),
    owner,
    createdAt: isNum(raw.createdAt) && raw.createdAt > 0 ? raw.createdAt : now,
    updatedAt: isNum(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : now,
    baseline,
    linked,
    txHashes: Array.isArray(raw.txHashes) ? raw.txHashes.filter((h): h is string => isStr(h) && /^0x[0-9a-fA-F]{64}$/.test(h)).slice(0, 40) : [],
    pausedAs: raw.pausedAs === 'dca' || raw.pausedAs === 'orders' ? raw.pausedAs : null,
    lastError: raw.lastError ? cleanText(raw.lastError, 300) : null,
    assumptions: Array.isArray(raw.assumptions) ? raw.assumptions.map((a) => cleanText(a, 200)).filter(Boolean).slice(0, 8) : [],
  }
  return { ok: true, strategy }
}

function idList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => isStr(x) && /^\d{1,18}$/.test(x)).slice(0, 100) : []
}

export function newStrategyId(): string {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '').slice(0, 24)
  return Array.from({ length: 3 }, () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')).join('')
}

/** A number as short text: no exponent, no trailing zeros. */
export function trimNum(n: number, max = 8): string {
  if (!Number.isFinite(n)) return '0'
  const s = n.toFixed(Math.abs(n) >= 1 ? Math.min(max, 6) : max)
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s
}

/** A price the strict grammar reads: plain digits, never an exponent. */
const plain = (n: number) => trimNum(n, n >= 1 ? 6 : 12)

export interface BlankOptions {
  quote: string
  token: string
  slippagePct?: number
  expiryDays?: number
}

/** A new draft with sensible, safe defaults, for the builder's "new strategy" and for the templates to start from. */
export function blankStrategy(o: BlankOptions): Strategy {
  const now = Date.now()
  return {
    version: STRATEGY_VERSION,
    id: newStrategyId(),
    name: '',
    summary: '',
    action: 'buy',
    pair: { tokenIn: o.quote, tokenOut: o.token },
    entryCondition: { type: 'immediate' },
    sizing: { unit: 'usdc', amount: 10, maxPerTrigger: null, maxTotalBudget: 10, buyAmount: null },
    exitAndRisk: { takeProfitPct: null, stopLossPct: null, maxSlippagePct: o.slippagePct ?? 0.5, expiryDays: o.expiryDays ?? 7 },
    executionMode: 'immediate',
    guardrails: { cooldownMinutes: null },
    status: 'draft',
    source: 'builder',
    owner: null,
    createdAt: now,
    updatedAt: now,
    baseline: null,
    linked: { orders: [], dcas: [] },
    txHashes: [],
    pausedAs: null,
    lastError: null,
    assumptions: [],
  }
}

/** Re-derives what depends on the other fields (execution mode, a default name) after an edit, without judging validity. */
export function normalizeDraft(s: Strategy): Strategy {
  const next: Strategy = { ...s, executionMode: deriveMode(s), updatedAt: Date.now() }
  if (next.action === 'buy' || next.action === 'dca') next.pair = { tokenIn: next.pair.tokenIn, tokenOut: next.pair.tokenOut }
  return next
}

/** A short name for a strategy that has none. */
export function autoName(s: Pick<Strategy, 'action' | 'pair' | 'entryCondition'>): string {
  const t = s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn
  const e = s.entryCondition
  if (s.action === 'dca') return `${t} ${e.type === 'schedule' ? e.every : ''} DCA`.replace(/\s+/g, ' ')
  if (s.action === 'rebalance') return `Rebalance ${s.pair.tokenIn} to ${s.pair.tokenOut}`
  if (e.type === 'pct_drop') return `${t} dip ${s.action === 'buy' ? 'buy' : 'stop'}`
  if (e.type === 'pct_rise') return `${t} profit target`
  if (e.type === 'ladder') return `${t} ${s.action} ladder`
  if (e.type === 'price_below') return `${t} ${s.action === 'buy' ? 'limit buy' : 'stop'}`
  if (e.type === 'price_above') return `${t} ${s.action === 'buy' ? 'breakout' : 'profit target'}`
  return `${t} ${s.action}`
}

// ---------------------------------------------------------------- compile

export interface CompiledCommand {
  /** One command of the strict grammar. */
  command: string
  /** What it does, in a few words, for the card. */
  label: string
}

export type CompileResult = { ok: true; commands: CompiledCommand[] } | { ok: false; error: string }

export interface CompileContext {
  /** Oracle prices in the quote currency, by token symbol. */
  prices: Record<string, number | undefined>
}

const priceOf = (ctx: CompileContext, sym: string): number | null => {
  const hit = Object.entries(ctx.prices).find(([k]) => k.toLowerCase() === sym.toLowerCase())?.[1]
  return typeof hit === 'number' && Number.isFinite(hit) && hit > 0 ? hit : null
}

/**
 * The commands that carry a strategy out, in order. Every price level that depends on "now" is worked out from the oracle price here, and the
 * numbers are fixed in the command text, so the plan card the trader signs shows exactly these levels. A missing price is an error, never a guess.
 */
export function compileStrategy(s: Strategy, ctx: CompileContext): CompileResult {
  const e = s.entryCondition
  const token = s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn
  const t = token.toLowerCase()
  const x = s.exitAndRisk
  const needPrice = (): number | null => priceOf(ctx, token)
  const noPrice = (): CompileResult => ({ ok: false, error: `The ${token} price is not available right now, so the levels cannot be worked out. Nothing was prepared.` })
  const amt = s.sizing.unit === 'percent' ? `${trimNum(s.sizing.amount, 4)}%` : trimNum(s.sizing.amount, 8)
  const usdc = trimNum(s.sizing.amount, 6)
  const out = (...c: CompiledCommand[]): CompileResult => ({ ok: true, commands: c })

  if (s.action === 'dca' && e.type === 'schedule') {
    const cap = e.priceCeiling !== null ? ` cap ${plain(e.priceCeiling)}` : ''
    return out({ command: `dca ${usdc} usdc into ${t} ${e.every} for ${e.days} days${cap}`, label: `DCA ${usdc} USDC ${e.every} into ${token}` })
  }
  if (s.action === 'rebalance') {
    return out(
      { command: `sell ${amt} of ${t}`, label: `Sell ${amt} of ${token}` },
      { command: `buy ${trimNum(s.sizing.buyAmount ?? 0, 6)} usdc of ${s.pair.tokenOut.toLowerCase()}`, label: `Buy ${trimNum(s.sizing.buyAmount ?? 0, 6)} USDC of ${s.pair.tokenOut}` },
    )
  }
  if (s.action === 'buy') {
    const hasExits = x.takeProfitPct !== null && x.stopLossPct !== null
    const exits = hasExits ? ` tp ${trimNum(x.takeProfitPct!, 4)}% sl ${trimNum(x.stopLossPct!, 4)}%` : ''
    if (e.type === 'immediate') return hasExits ? out({ command: `bracket buy ${usdc} usdc of ${t}${exits}`, label: `Buy ${usdc} USDC of ${token}, then protect it` }) : out({ command: `buy ${usdc} usdc of ${t}`, label: `Buy ${usdc} USDC of ${token} at market` })
    if (e.type === 'pct_drop') {
      if (hasExits) return out({ command: `bracket buy ${usdc} usdc of ${t} dip ${trimNum(e.pct, 4)}%${exits}`, label: `Buy ${usdc} USDC of ${token} on a ${trimNum(e.pct, 4)}% dip, with exits` })
      const p = needPrice()
      if (p === null) return noPrice()
      const at = p * (1 - e.pct / 100)
      return out({ command: `limit buy ${t} ${usdc} usdc at ${plain(at)}`, label: `Limit buy ${usdc} USDC of ${token} at ${plain(at)} (${trimNum(e.pct, 4)}% below ${plain(p)})` })
    }
    if (e.type === 'price_below') {
      if (hasExits) return out({ command: `bracket buy ${usdc} usdc of ${t} at ${plain(e.price)}${exits}`, label: `Buy ${usdc} USDC of ${token} at ${plain(e.price)}, with exits` })
      return out({ command: `limit buy ${t} ${usdc} usdc at ${plain(e.price)}`, label: `Limit buy ${usdc} USDC of ${token} at ${plain(e.price)}` })
    }
    if (e.type === 'ladder') {
      const p = needPrice()
      if (p === null) return noPrice()
      const from = p * (1 - e.fromPct / 100)
      const to = p * (1 - e.toPct / 100)
      return out({ command: `ladder buy ${usdc} usdc of ${t} from ${plain(from)} to ${plain(to)} in ${e.orders} orders`, label: `${e.orders} limit buys of ${token} from ${plain(from)} to ${plain(to)}` })
    }
    return { ok: false, error: 'This combination of trigger and action cannot be done on chain.' }
  }
  // sell and trim
  if (e.type === 'immediate') {
    if (x.takeProfitPct === null && x.stopLossPct === null) return out({ command: `sell ${amt} ${s.sizing.unit === 'percent' ? 'of ' : ''}${t}`, label: `Sell ${amt} ${token} at market` })
    const p = needPrice()
    if (p === null) return noPrice()
    const tp = x.takeProfitPct !== null ? p * (1 + x.takeProfitPct / 100) : null
    const sl = x.stopLossPct !== null ? p * (1 - x.stopLossPct / 100) : null
    const of = s.sizing.unit === 'percent' ? 'of ' : ''
    if (tp !== null && sl !== null) return out({ command: `oco ${amt} ${of}${t} sl ${plain(sl)} tp ${plain(tp)}`, label: `Protect ${amt} ${token}: stop ${plain(sl)}, take-profit ${plain(tp)}` })
    if (tp !== null) return out({ command: `take profit ${amt} ${of}${t} at ${plain(tp)}`, label: `Take profit on ${amt} ${token} at ${plain(tp)}` })
    return out({ command: `stop loss ${amt} ${of}${t} at ${plain(sl!)}`, label: `Stop-loss on ${amt} ${token} at ${plain(sl!)}` })
  }
  const of = s.sizing.unit === 'percent' ? 'of ' : ''
  if (e.type === 'price_above') return out({ command: `take profit ${amt} ${of}${t} at ${plain(e.price)}`, label: `Take profit on ${amt} ${token} at ${plain(e.price)}` })
  if (e.type === 'price_below') return out({ command: `stop loss ${amt} ${of}${t} at ${plain(e.price)}`, label: `Stop-loss on ${amt} ${token} at ${plain(e.price)}` })
  if (e.type === 'pct_rise' || e.type === 'pct_drop') {
    const p = needPrice()
    if (p === null) return noPrice()
    if (e.type === 'pct_rise') {
      const at = p * (1 + e.pct / 100)
      return out({ command: `take profit ${amt} ${of}${t} at ${plain(at)}`, label: `Take profit on ${amt} ${token} at ${plain(at)} (${trimNum(e.pct, 4)}% above ${plain(p)})` })
    }
    const at = p * (1 - e.pct / 100)
    return out({ command: `stop loss ${amt} ${of}${t} at ${plain(at)}`, label: `Stop-loss on ${amt} ${token} at ${plain(at)} (${trimNum(e.pct, 4)}% below ${plain(p)})` })
  }
  if (e.type === 'ladder') {
    const p = needPrice()
    if (p === null) return noPrice()
    const from = p * (1 + e.fromPct / 100)
    const to = p * (1 + e.toPct / 100)
    return out({ command: `ladder sell ${amt} ${of}${t} from ${plain(from)} to ${plain(to)} in ${e.orders} orders`, label: `${e.orders} limit sells of ${token} from ${plain(from)} to ${plain(to)}` })
  }
  return { ok: false, error: 'This combination of trigger and action cannot be done on chain.' }
}

// ---------------------------------------------------------------- the preview card

export interface PreviewFees {
  /** Protocol fee in basis points of an order, from the contract. null: the contract could not say. */
  protocolBps: number | null
  /** The flat keeper fee per execution in USDC. */
  flatUsdc: number | null
}

export interface Preview {
  title: string
  lines: [string, string][]
  risks: string[]
}

const fmtUsd = (n: number) => `${trimNum(n, 2)} USDC`

/** Plain words for the trigger, as the card and the Active list show it. */
export function describeEntry(s: Pick<Strategy, 'action' | 'entryCondition' | 'pair'>): string {
  const e = s.entryCondition
  const t = s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn
  switch (e.type) {
    case 'immediate':
      return 'Now, as soon as you confirm'
    case 'price_below':
      return `When ${t} is at or below ${trimNum(e.price)}`
    case 'price_above':
      return `When ${t} is at or above ${trimNum(e.price)}`
    case 'pct_drop':
      return `When ${t} falls ${trimNum(e.pct, 4)}% from its price at activation`
    case 'pct_rise':
      return `When ${t} rises ${trimNum(e.pct, 4)}% from its price at activation`
    case 'schedule':
      return `${e.every[0].toUpperCase()}${e.every.slice(1)} for ${e.days} days (${scheduleRuns(e.every, e.days)} buys)${e.priceCeiling !== null ? `, only while ${t} is at or below ${trimNum(e.priceCeiling)}` : ''}`
    case 'ladder':
      return `${e.orders} limit orders from ${trimNum(e.fromPct, 4)}% to ${trimNum(e.toPct, 4)}% ${s.action === 'buy' ? 'below' : 'above'} the price at activation`
  }
}

/** Every rule of the strategy as card rows, an estimate of fees from the contract's own settings (or a line saying they are shown later), and risk notes. */
export function previewStrategy(s: Strategy, opts: { fees?: PreviewFees | null; settingsSlippagePct?: number } = {}): Preview {
  const x = s.exitAndRisk
  const e = s.entryCondition
  const lines: [string, string][] = []
  lines.push(['Pair', `${s.pair.tokenIn} to ${s.pair.tokenOut}`])
  lines.push(['Action', ACTION_LABEL[s.action]])
  lines.push(['When', describeEntry(s)])
  if (s.sizing.unit === 'usdc') lines.push([s.action === 'dca' ? 'Per buy' : 'Size', fmtUsd(s.sizing.amount)])
  else if (s.sizing.unit === 'percent') lines.push(['Size', `${trimNum(s.sizing.amount, 4)}% of your ${s.pair.tokenIn} holding`])
  else lines.push(['Size', `${trimNum(s.sizing.amount, 8)} ${s.pair.tokenIn}`])
  if (s.action === 'rebalance') lines.push(['Then buy', `${fmtUsd(s.sizing.buyAmount ?? 0)} of ${s.pair.tokenOut}`])
  lines.push(['Max per execution', s.sizing.maxPerTrigger !== null ? fmtUsd(s.sizing.maxPerTrigger) : s.sizing.unit === 'usdc' ? `${fmtUsd(s.sizing.amount)} (the size)` : 'The size above'])
  const total = totalSpend(s)
  lines.push(['Max total budget', s.sizing.maxTotalBudget !== null ? fmtUsd(s.sizing.maxTotalBudget) : total > 0 ? fmtUsd(total) : 'Not a spend: it sells coins you hold'])
  if (total > 0) lines.push(['Most it can spend', fmtUsd(total)])
  if (s.action === 'buy' || s.action === 'dca') {
    lines.push(['Take-profit', x.takeProfitPct !== null ? `+${trimNum(x.takeProfitPct, 4)}% from the entry` : 'None'])
    lines.push(['Stop-loss', x.stopLossPct !== null ? `-${trimNum(x.stopLossPct, 4)}% from the entry` : 'None'])
  } else if (e.type === 'immediate' && (x.takeProfitPct !== null || x.stopLossPct !== null)) {
    lines.push(['Take-profit', x.takeProfitPct !== null ? `+${trimNum(x.takeProfitPct, 4)}% from the price at activation` : 'None'])
    lines.push(['Stop-loss', x.stopLossPct !== null ? `-${trimNum(x.stopLossPct, 4)}% from the price at activation` : 'None'])
  }
  lines.push(['Max slippage', `${trimNum(x.maxSlippagePct, 4)}%`])
  lines.push(['Expiry', x.expiryDays !== null && s.executionMode !== 'immediate' && e.type !== 'schedule' ? `${x.expiryDays} days, then unfilled orders end and can be withdrawn` : e.type === 'schedule' ? `Ends after ${e.days} days` : 'None (it runs once)'])
  if (s.guardrails.cooldownMinutes !== null) lines.push(['Cooldown', e.type === 'schedule' ? `${s.guardrails.cooldownMinutes} minutes between buys` : 'Not used: this strategy does not repeat'])
  lines.push(['Execution mode', modeText(s.executionMode)])

  const f = opts.fees
  if (f && f.protocolBps !== null && total + (s.sizing.unit === 'usdc' ? 0 : 0) > 0) {
    const protocol = (total * f.protocolBps) / 10_000
    const buys = s.action === 'dca' && e.type === 'schedule' ? scheduleRuns(e.every, e.days) : e.type === 'ladder' ? e.orders : 1
    const flat = f.flatUsdc !== null && s.executionMode !== 'immediate' ? f.flatUsdc * buys : 0
    lines.push(['Estimated fees', `About ${fmtUsd(protocol)} protocol fee${flat > 0 ? ` and ${fmtUsd(flat)} keeper fees` : ''} if everything runs. The confirmation card shows the exact figures.`])
  } else lines.push(['Estimated fees', 'Shown exactly on the confirmation card, from the contract and a live quote.'])
  lines.push(['Network fee', 'Paid in USDC, shown on the confirmation card. Gasless orders are signed in your wallet and sent by Tactora.'])

  const risks: string[] = []
  if (s.executionMode === 'immediate') risks.push('A market swap fills at the price when it runs, within your slippage. It cannot be undone, only reversed by another trade.')
  if (e.type === 'pct_drop' || e.type === 'pct_rise') risks.push('The percentage is measured from the oracle price when you confirm, not from a past high or low. The levels are fixed on the confirmation card.')
  if (e.type === 'schedule') risks.push('The whole budget is locked in the order contract now. Each buy runs when a keeper submits it, so the exact time can vary. You can pause or cancel and withdraw what is left.')
  if (e.type === 'schedule' && e.priceCeiling !== null) risks.push('Buys that would be above the ceiling are skipped, so the plan can end with part of the budget unspent.')
  if (x.stopLossPct !== null) risks.push('A stop-loss is not a guarantee: in a fast market it can fill below the stop price, within your slippage limit.')
  if (s.action === 'buy' && x.takeProfitPct !== null && x.stopLossPct !== null && e.type !== 'immediate') risks.push('The exits are placed only after the entry fills. This chat offers them for you to confirm then; nothing exists off chain that sells for you.')
  if (s.action === 'buy' && x.takeProfitPct !== null && x.stopLossPct !== null && e.type === 'immediate') risks.push('This is two steps: the swap, then the exit order for the coins it brings. You sign each one.')
  if (e.type === 'ladder') risks.push('Several orders are created one after another, each signed in your wallet. If you stop partway, the ones already created stay open.')
  if (s.action === 'rebalance') risks.push('This is two market swaps in a row. The second still runs if the price has moved, within your slippage.')
  if (opts.settingsSlippagePct !== undefined && opts.settingsSlippagePct > x.maxSlippagePct) risks.push(`Your Settings slippage is ${trimNum(opts.settingsSlippagePct, 4)}%, above this strategy's limit of ${trimNum(x.maxSlippagePct, 4)}%. Lower it in Settings before activating.`)
  risks.push('You can pause or cancel at any time. Order-based strategies are cancelled and refunded, not paused on chain. This is not financial advice, and the contract is unaudited.')
  return { title: s.name || autoName(s), lines, risks }
}

/** Every command of the strategy as text, one per line, for the card. */
export const commandsText = (c: CompiledCommand[]) => c.map((x) => x.command).join('\n')
