import { describe, expect, test } from 'bun:test'
import { parseCommand, type Intent } from '../src/trading/agent/parser'
import { blankStrategy, compileStrategy, deriveMode, previewStrategy, scheduleRuns, totalSpend, validateStrategy, type Strategy } from '../src/trading/agent/strategy'
import { looksLikeStrategy, proposeStrategy, strategyLead, type NlContext } from '../src/trading/agent/strategyNl'
import { StrategyStore, canActivate, canEdit, findCreated, progressOf, reconcile, transition, duplicate, type ChainView } from '../src/trading/agent/strategyStore'
import { checkStrategy, blocksOf, warningsOf, type CheckEnv } from '../src/trading/agent/strategyChecks'
import { combinePlans, resumeCommands, stopCommands } from '../src/trading/agent/strategyExec'
import { DEFAULT_AGENT } from '../src/trading/agent-permission'
import type { Plan } from '../src/trading/agent/engine'

const TOKENS = [
  { symbol: 'tBTC', name: 'Test Bitcoin' },
  { symbol: 'WETH', name: 'Wrapped Ether' },
]
const nl: NlContext = { tokens: TOKENS, quote: 'USDC', slippagePct: 0.5, expiryDays: 7 }
const vctx = { quote: 'USDC', tokens: TOKENS.map((t) => t.symbol) }
const prices = { tBTC: 90_000, WETH: 3_000 }

const base = (over: Partial<Strategy> = {}): Strategy => ({ ...blankStrategy({ quote: 'USDC', token: 'WETH' }), name: 'Test', ...over })
const must = (s: unknown): Strategy => {
  const v = validateStrategy({ ...(s as object), executionMode: undefined }, vctx)
  if (!v.ok) throw new Error(v.errors.map((e) => `${e.field}: ${e.message}`).join(' | '))
  return v.strategy
}
const errorsOf = (s: unknown) => {
  const v = validateStrategy(s, vctx)
  return v.ok ? [] : v.errors
}

const grant = { ...DEFAULT_AGENT, granted: true, grantedAt: 1, maxPerCommand: 100, dailyLimit: 500 }
const env = (over: Partial<CheckEnv> = {}): CheckEnv => ({
  connected: true,
  ordersAvailable: true,
  networkLabel: 'Arc Testnet',
  balances: { USDC: 1000, WETH: 2, tBTC: 0.1 },
  prices,
  grant,
  spentToday: 0,
  now: 1_000_000,
  settingsSlippagePct: 0.5,
  settingsExpiryDays: 7,
  minOrderUsdc: 1,
  maxDcaBuys: 100,
  minDcaIntervalSeconds: 60,
  others: [],
  ...over,
})

describe('schema validation', () => {
  test('a blank strategy with a name is valid', () => {
    expect(must(base()).action).toBe('buy')
  })
  test('rejects non-objects, missing fields and wrong types', () => {
    expect(errorsOf(null).length).toBeGreaterThan(0)
    expect(errorsOf('buy eth').length).toBeGreaterThan(0)
    expect(errorsOf({}).length).toBeGreaterThan(3)
    expect(errorsOf({ ...base(), sizing: { unit: 'usdc', amount: '10' } }).some((e) => e.field === 'sizing.amount')).toBe(true)
  })
  test('amount edge cases: zero, negative, NaN, Infinity, absurd', () => {
    for (const amount of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, 1e12]) {
      const s = base()
      s.sizing = { ...s.sizing, amount, maxTotalBudget: 10 }
      expect(errorsOf(s).length).toBeGreaterThan(0)
    }
  })
  test('a name is required and control characters are stripped', () => {
    expect(errorsOf({ ...base(), name: '   ' }).some((e) => e.field === 'name')).toBe(true)
    expect(must({ ...base(), name: 'A\u0000B\nC' }).name).toBe('A B C')
  })
  test('unknown token is refused, case is fixed to the listed symbol', () => {
    expect(errorsOf({ ...base(), pair: { tokenIn: 'USDC', tokenOut: 'DOGE' } }).some((e) => /not a token/.test(e.message))).toBe(true)
    expect(must({ ...base(), pair: { tokenIn: 'usdc', tokenOut: 'weth' } }).pair).toEqual({ tokenIn: 'USDC', tokenOut: 'WETH' })
  })
  test('a buy must spend the quote currency, a sell must receive it', () => {
    expect(errorsOf({ ...base(), pair: { tokenIn: 'WETH', tokenOut: 'USDC' } }).length).toBeGreaterThan(0)
  })
  test('budget rules: required, and at least what it can spend', () => {
    const s = base()
    s.sizing = { ...s.sizing, amount: 50, maxTotalBudget: 20 }
    expect(errorsOf(s).some((e) => e.field === 'sizing.maxTotalBudget')).toBe(true)
    s.sizing = { ...s.sizing, amount: 50, maxTotalBudget: null }
    expect(errorsOf(s).some((e) => e.field === 'sizing.maxTotalBudget')).toBe(true)
    s.sizing = { ...s.sizing, amount: 50, maxPerTrigger: 10, maxTotalBudget: 50 }
    expect(errorsOf(s).some((e) => e.field === 'sizing.maxPerTrigger')).toBe(true)
  })
  test('exit rules: a buy with exits needs both, ranges are checked', () => {
    const s = base()
    s.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: 10 }
    expect(errorsOf(s).some((e) => /both a take-profit and a stop-loss/.test(e.message))).toBe(true)
    s.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: 10, stopLossPct: 100 }
    expect(errorsOf(s).some((e) => e.field === 'exitAndRisk.stopLossPct')).toBe(true)
    s.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: -3, stopLossPct: 5 }
    expect(errorsOf(s).some((e) => e.field === 'exitAndRisk.takeProfitPct')).toBe(true)
    s.exitAndRisk = { ...s.exitAndRisk, takeProfitPct: 10, stopLossPct: 5, maxSlippagePct: 0 }
    expect(errorsOf(s).some((e) => e.field === 'exitAndRisk.maxSlippagePct')).toBe(true)
    s.exitAndRisk = { ...s.exitAndRisk, maxSlippagePct: 11 }
    expect(errorsOf(s).some((e) => e.field === 'exitAndRisk.maxSlippagePct')).toBe(true)
  })
  test('invalid thresholds: drop of 100% or more, negative price, zero days', () => {
    expect(errorsOf({ ...base(), entryCondition: { type: 'pct_drop', pct: 100 } }).length).toBeGreaterThan(0)
    expect(errorsOf({ ...base(), entryCondition: { type: 'pct_drop', pct: -5 } }).length).toBeGreaterThan(0)
    expect(errorsOf({ ...base(), entryCondition: { type: 'price_below', price: -1 } }).length).toBeGreaterThan(0)
    expect(errorsOf({ ...base(), entryCondition: { type: 'price_below', price: 0 } }).length).toBeGreaterThan(0)
    expect(errorsOf({ ...base(), entryCondition: { type: 'bogus' } }).length).toBeGreaterThan(0)
  })
  test('what the contract cannot do is refused with a reason', () => {
    expect(errorsOf({ ...base(), entryCondition: { type: 'pct_rise', pct: 5 } })[0].message).toMatch(/stop-buy/)
    expect(errorsOf({ ...base(), entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: null } })[0].message).toMatch(/DCA action/)
    const sell = { ...base({ action: 'sell', pair: { tokenIn: 'WETH', tokenOut: 'USDC' } }), sizing: { unit: 'percent', amount: 50, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }, entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: null } }
    expect(errorsOf(sell).some((e) => /scheduled sell|DCA action|schedule/i.test(e.message))).toBe(true)
  })
  test('DCA rules: needs a schedule, at least two buys, no exits, cooldown not longer than the interval', () => {
    const dca = (over: Record<string, unknown> = {}) => ({ ...base({ action: 'dca' }), sizing: { unit: 'usdc', amount: 5, maxPerTrigger: null, maxTotalBudget: 150, buyAmount: null }, entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: null }, ...over })
    expect(must(dca()).executionMode).toBe('scheduled')
    expect(errorsOf(dca({ entryCondition: { type: 'immediate' } })).length).toBeGreaterThan(0)
    expect(errorsOf(dca({ entryCondition: { type: 'schedule', every: 'weekly', days: 3, priceCeiling: null } })).some((e) => /at least 2/.test(e.message))).toBe(true)
    expect(errorsOf(dca({ exitAndRisk: { takeProfitPct: 10, stopLossPct: 5, maxSlippagePct: 0.5, expiryDays: 7 } })).some((e) => /scheduled buy/.test(e.message))).toBe(true)
    expect(errorsOf(dca({ guardrails: { cooldownMinutes: 100_000 } })).some((e) => /cooldown/i.test(e.message))).toBe(true)
    expect(errorsOf(dca({ sizing: { unit: 'usdc', amount: 5, maxPerTrigger: null, maxTotalBudget: 100, buyAmount: null } })).some((e) => e.field === 'sizing.maxTotalBudget')).toBe(true)
  })
  test('execution mode must match what the trigger implies', () => {
    expect(errorsOf({ ...base(), executionMode: 'scheduled' }).some((e) => e.field === 'executionMode')).toBe(true)
    expect(deriveMode(base())).toBe('immediate')
  })
  test('unknown fields are dropped and bookkeeping survives a round trip', () => {
    const s = must({ ...base(), evil: 'x', linked: { orders: ['1', 'x', '3'], dcas: [] }, txHashes: ['0x' + 'a'.repeat(64), 'nope'] })
    expect('evil' in s).toBe(false)
    expect(s.linked.orders).toEqual(['1', '3'])
    expect(s.txHashes.length).toBe(1)
    expect(must(JSON.parse(JSON.stringify(s)))).toEqual(s)
  })
  test('a rebalance needs two non-USDC tokens, a buy amount and no exits', () => {
    const r = { ...base({ action: 'rebalance', pair: { tokenIn: 'WETH', tokenOut: 'tBTC' } }), sizing: { unit: 'percent', amount: 25, maxPerTrigger: null, maxTotalBudget: 100, buyAmount: 50 } }
    expect(must(r).executionMode).toBe('immediate')
    expect(errorsOf({ ...r, sizing: { ...r.sizing, buyAmount: null } }).some((e) => e.field === 'sizing.buyAmount')).toBe(true)
    expect(errorsOf({ ...r, pair: { tokenIn: 'USDC', tokenOut: 'tBTC' } }).length).toBeGreaterThan(0)
  })
  test('totalSpend and scheduleRuns', () => {
    expect(scheduleRuns('daily', 30)).toBe(30)
    expect(scheduleRuns('weekly', 30)).toBe(4)
    expect(scheduleRuns('hourly', 2)).toBe(48)
    expect(scheduleRuns('monthly', 90)).toBe(3)
    expect(totalSpend(must({ ...base({ action: 'dca' }), sizing: { unit: 'usdc', amount: 5, maxPerTrigger: null, maxTotalBudget: 150, buyAmount: null }, entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: null } }))).toBe(150)
  })
})

describe('compile to the strict command grammar', () => {
  const sells = (over: Partial<Strategy>): Strategy => must({ ...base({ action: 'sell', pair: { tokenIn: 'WETH', tokenOut: 'USDC' } }), sizing: { unit: 'percent', amount: 50, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }, ...over })
  const cases: [string, Strategy, Intent['kind'][]][] = [
    ['immediate buy', must(base()), ['swap']],
    ['immediate buy with exits (bracket)', must({ ...base(), exitAndRisk: { takeProfitPct: 12, stopLossPct: 4, maxSlippagePct: 0.5, expiryDays: 7 } }), ['bracket']],
    ['dip buy with exits', must({ ...base(), entryCondition: { type: 'pct_drop', pct: 5 }, exitAndRisk: { takeProfitPct: 12, stopLossPct: 4, maxSlippagePct: 0.5, expiryDays: 7 } }), ['bracket']],
    ['dip buy without exits', must({ ...base(), entryCondition: { type: 'pct_drop', pct: 5 } }), ['limit']],
    ['price below buy', must({ ...base(), entryCondition: { type: 'price_below', price: 2500 } }), ['limit']],
    ['price below buy with exits', must({ ...base(), entryCondition: { type: 'price_below', price: 2500 }, exitAndRisk: { takeProfitPct: 12, stopLossPct: 4, maxSlippagePct: 0.5, expiryDays: 7 } }), ['bracket']],
    ['buy ladder', must({ ...base(), entryCondition: { type: 'ladder', fromPct: 2, toPct: 8, orders: 4 } }), ['ladder']],
    ['dca with ceiling', must({ ...base({ action: 'dca' }), sizing: { unit: 'usdc', amount: 5, maxPerTrigger: null, maxTotalBudget: 150, buyAmount: null }, entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: 95_000 } }), ['dca']],
    ['immediate sell', sells({}), ['swap']],
    ['sell on a rise', sells({ entryCondition: { type: 'pct_rise', pct: 15 } }), ['take_profit']],
    ['sell at a price above', sells({ entryCondition: { type: 'price_above', price: 4000 } }), ['take_profit']],
    ['sell on a fall', sells({ entryCondition: { type: 'pct_drop', pct: 8 } }), ['stop_loss']],
    ['profit lock with both exits', sells({ exitAndRisk: { takeProfitPct: 15, stopLossPct: 8, maxSlippagePct: 0.5, expiryDays: 7 } }), ['oco']],
    ['profit lock with take-profit only', sells({ exitAndRisk: { takeProfitPct: 15, stopLossPct: null, maxSlippagePct: 0.5, expiryDays: 7 } }), ['take_profit']],
    ['sell ladder', sells({ entryCondition: { type: 'ladder', fromPct: 5, toPct: 20, orders: 4 } }), ['ladder']],
    ['sell tokens', sells({ sizing: { unit: 'token', amount: 0.5, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null } }), ['swap']],
  ]
  for (const [name, s, kinds] of cases) {
    test(name, () => {
      const r = compileStrategy(s, { prices })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.commands.length).toBe(kinds.length)
      r.commands.forEach((c, i) => {
        const p = parseCommand(c.command)
        expect(p.ok).toBe(true)
        if (p.ok) expect(p.intent.kind).toBe(kinds[i])
      })
    })
  }
  test('a rebalance is a sell then a buy', () => {
    const r = compileStrategy(must({ ...base({ action: 'rebalance', pair: { tokenIn: 'WETH', tokenOut: 'tBTC' } }), sizing: { unit: 'percent', amount: 25, maxPerTrigger: null, maxTotalBudget: 100, buyAmount: 50 } }), { prices })
    expect(r.ok && r.commands.map((c) => parseCommand(c.command).ok && (parseCommand(c.command) as { intent: { kind: string } }).intent.kind)).toEqual(['swap', 'swap'])
  })
  test('levels are computed from the live price and put into the command', () => {
    const r = compileStrategy(must({ ...base(), entryCondition: { type: 'pct_drop', pct: 5 } }), { prices })
    expect(r.ok && r.commands[0].command).toBe('limit buy weth 10 usdc at 2850')
    const sell = compileStrategy(must({ ...base({ action: 'sell', pair: { tokenIn: 'WETH', tokenOut: 'USDC' } }), sizing: { unit: 'percent', amount: 50, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }, entryCondition: { type: 'pct_rise', pct: 10 } }), { prices })
    expect(sell.ok && sell.commands[0].command).toBe('take profit 50% of weth at 3300')
  })
  test('a missing price is an error, never a guess', () => {
    const r = compileStrategy(must({ ...base(), entryCondition: { type: 'pct_drop', pct: 5 } }), { prices: {} })
    expect(r.ok).toBe(false)
    const none = compileStrategy(must({ ...base(), entryCondition: { type: 'pct_drop', pct: 5 } }), { prices: { WETH: Number.NaN } })
    expect(none.ok).toBe(false)
  })
  test('small prices never become exponent text', () => {
    const r = compileStrategy(must({ ...base(), entryCondition: { type: 'price_below', price: 0.00000123 } }), { prices })
    expect(r.ok && /e-/.test(r.commands[0].command)).toBe(false)
    expect(r.ok && parseCommand(r.commands[0].command).ok).toBe(true)
  })
})

describe('plain-language proposals', () => {
  const ok = (text: string) => {
    const r = proposeStrategy(text, nl)
    if (!r || r.kind !== 'proposal') throw new Error(`no proposal for "${text}": ${r ? r.message : 'null'}`)
    return r
  }
  const dipBuy = (r: ReturnType<typeof ok>) => {
    const s = r.strategy
    expect(s.action).toBe('buy')
    expect(s.pair).toEqual({ tokenIn: 'USDC', tokenOut: 'WETH' })
    expect(s.entryCondition).toEqual({ type: 'pct_drop', pct: 5 })
    expect(s.sizing.amount).toBe(20)
    expect(s.exitAndRisk.takeProfitPct).toBe(12)
    expect(s.exitAndRisk.stopLossPct).toBe(4)
    expect(s.executionMode).toBe('escrow')
  }
  test('English: dip buy with take-profit and stop-loss', () => dipBuy(ok('Buy $20 WETH if it drops 5%, take profit at +12% and stop loss at -4%')))
  test('English, other order of words', () => dipBuy(ok('When Wrapped Ether dips 5% buy 20 USDC, tp 12%, sl 4%')))
  test('Banglish', () => {
    const r = ok('WETH 5% komle 20 usdc kinbo, 12% profit hole becho, 4% loss hole stop koro')
    dipBuy(r)
    expect(r.lang).toBe('banglish')
  })
  test('Bangla script with Bangla digits', () => {
    const r = ok('WETH ৫% কমলে ২০ ডলার কিনো, ১২% লাভে বিক্রি করো, ৪% লসে স্টপ')
    dipBuy(r)
    expect(r.lang).toBe('bn')
  })
  test('Hindi script', () => {
    const r = ok('WETH 5% गिरे तो 20 डॉलर खरीदो, 12% मुनाफा, 4% नुकसान')
    dipBuy(r)
    expect(r.lang).toBe('hi')
  })
  test('Hinglish', () => {
    const r = ok('WETH 5% gire to 20 usdc kharido, 12% profit, 4% loss')
    dipBuy(r)
    expect(r.lang).toBe('hinglish')
  })
  test('scheduled DCA with a price ceiling', () => {
    const s = ok('Buy $5 of tBTC every day for 30 days only if price below 90000').strategy
    expect(s.action).toBe('dca')
    expect(s.entryCondition).toEqual({ type: 'schedule', every: 'daily', days: 30, priceCeiling: 90_000 })
    expect(s.sizing.amount).toBe(5)
    expect(s.sizing.maxTotalBudget).toBe(150)
    expect(s.executionMode).toBe('scheduled')
  })
  test('weekly DCA in Banglish with an explicit budget', () => {
    const s = ok('protisoptaho 10 usdc tBTC kinbo 8 soptaho, budget 100 usdc').strategy
    expect(s.entryCondition.type).toBe('schedule')
  })
  test('daily DCA in Banglish', () => {
    const s = ok('roz 5 usdc tBTC kinbo 30 din, budget 200 usdc').strategy
    expect(s.entryCondition).toMatchObject({ type: 'schedule', every: 'daily', days: 30 })
    expect(s.sizing.maxTotalBudget).toBe(200)
  })
  test('sell half on a rise', () => {
    const s = ok('sell 50% of WETH if it rises 15%').strategy
    expect(s.action).toBe('sell')
    expect(s.entryCondition).toEqual({ type: 'pct_rise', pct: 15 })
    expect(s.sizing).toMatchObject({ unit: 'percent', amount: 50 })
  })
  test('a buy limited by price below, with a budget cap', () => {
    const s = ok('buy 15 usdc of tBTC below 80000').strategy
    expect(s.entryCondition).toEqual({ type: 'price_below', price: 80_000 })
  })
  test('refuses what chain cannot do, with a reason', () => {
    const rise = proposeStrategy('buy 10 usdc of WETH if it rises 5%', nl)
    expect(rise?.kind).toBe('error')
    const sched = proposeStrategy('sell $5 WETH every week for 10 weeks', nl)
    expect(sched?.kind === 'error' && /scheduled sell/.test(sched.message)).toBe(true)
  })
  test('asks for what is missing instead of guessing', () => {
    expect((proposeStrategy('buy WETH on a 4% dip', nl) as { message: string }).message).toMatch(/How much/)
    expect((proposeStrategy('5 usdc every day', nl) as { message: string }).message).toMatch(/token/)
    expect((proposeStrategy('Buy 5 USDC of WETH daily', nl) as { message: string }).message).toMatch(/how long/i)
  })
  test('a budget below the spend is refused', () => {
    const r = proposeStrategy('Buy 20 USDC of WETH, max total budget 10 USDC, if it drops 3%', nl)
    expect(r?.kind === 'error' && /total budget/.test(r.message)).toBe(true)
  })
  test('more than one token is refused', () => {
    expect(proposeStrategy('buy 10 usdc of WETH and tBTC if they drop 5%', nl)?.kind).toBe('error')
  })
  test('ordinary talk is not a strategy', () => {
    for (const t of ['hello how are you', 'what is my balance', 'price WETH', 'buy 10 USDC of WETH', 'sell 50% of WETH', 'limit buy tBTC 5 USDC at 70000']) expect(proposeStrategy(t, nl)).toBeNull()
    expect(looksLikeStrategy('what can you do')).toBe(false)
  })
  test('a phrase that carries a rule is not silently swallowed', () => {
    expect(looksLikeStrategy('buy 10 usdc of tBTC dip 5%')).toBe(true)
    expect(looksLikeStrategy('buy 5 usdc of tBTC every day for 7 days')).toBe(true)
  })
  test('every proposal compiles and every command parses', () => {
    for (const t of ['Buy $20 WETH if it drops 5%, take profit at +12% and stop loss at -4%', 'Buy $5 of tBTC every day for 30 days', 'sell 50% of WETH if it rises 15%', 'sell 25% of tBTC take profit 20% stop loss 8%']) {
      const r = proposeStrategy(t, nl)
      expect(r?.kind).toBe('proposal')
      if (r?.kind !== 'proposal') continue
      const c = compileStrategy(r.strategy, { prices })
      expect(c.ok).toBe(true)
      if (c.ok) for (const x of c.commands) expect(parseCommand(x.command).ok).toBe(true)
    }
  })
  test('the lead text exists in all five languages and says nothing is sent', () => {
    for (const l of ['en', 'bn', 'banglish', 'hi', 'hinglish'] as const) expect(strategyLead(l).length).toBeGreaterThan(40)
  })
})

describe('preview card', () => {
  test('shows every rule and the honest risk notes', () => {
    const s = must({ ...base(), entryCondition: { type: 'pct_drop', pct: 5 }, exitAndRisk: { takeProfitPct: 12, stopLossPct: 4, maxSlippagePct: 0.5, expiryDays: 7 } })
    const p = previewStrategy(s, { fees: { protocolBps: 10, flatUsdc: 0.01 }, settingsSlippagePct: 0.5 })
    const keys = p.lines.map((l) => l[0])
    for (const k of ['Pair', 'When', 'Size', 'Max per execution', 'Max total budget', 'Take-profit', 'Stop-loss', 'Max slippage', 'Expiry', 'Execution mode', 'Estimated fees']) expect(keys).toContain(k)
    expect(p.lines.find((l) => l[0] === 'Estimated fees')![1]).toMatch(/0.01 USDC protocol fee and 0.01 USDC keeper/)
    expect(p.risks.some((r) => /not a guarantee/.test(r))).toBe(true)
    expect(p.risks.some((r) => /unaudited/.test(r))).toBe(true)
  })
  test('fees are never invented when the contract cannot say', () => {
    const p = previewStrategy(must(base()), { fees: null })
    expect(p.lines.find((l) => l[0] === 'Estimated fees')![1]).toMatch(/confirmation card/)
  })
  test('warns when Settings slippage is above the strategy limit', () => {
    const p = previewStrategy(must(base()), { settingsSlippagePct: 2 })
    expect(p.risks.some((r) => /Settings slippage/.test(r))).toBe(true)
  })
})

describe('life cycle', () => {
  const draft = must(base())
  test('draft to pending to active, and a repeat does nothing', () => {
    const a = transition(draft, 'request_activation')
    expect(a.ok && a.strategy.status).toBe('pending')
    const again = transition((a as { strategy: Strategy }).strategy, 'request_activation')
    expect(again.ok && again.noop).toBe(true)
    const c = transition((a as { strategy: Strategy }).strategy, 'confirm')
    expect(c.ok && c.strategy.status).toBe('active')
    const c2 = transition((c as { strategy: Strategy }).strategy, 'confirm')
    expect(c2.ok && c2.noop).toBe(true)
  })
  test('pause, resume and cancel repeat safely', () => {
    const active = { ...draft, status: 'active' as const, pausedAs: null }
    const p = transition(active, 'pause', { pausedAs: 'dca' })
    expect(p.ok && p.strategy.status).toBe('paused')
    const p2 = transition((p as { strategy: Strategy }).strategy, 'pause')
    expect(p2.ok && p2.noop).toBe(true)
    const r = transition((p as { strategy: Strategy }).strategy, 'resume')
    expect(r.ok && r.strategy.status).toBe('active')
    const x = transition(active, 'cancel')
    expect(x.ok && x.strategy.status).toBe('cancelled')
    const x2 = transition((x as { strategy: Strategy }).strategy, 'cancel')
    expect(x2.ok && x2.noop).toBe(true)
  })
  test('invalid steps are refused with a sentence', () => {
    const r = transition(draft, 'pause')
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toMatch(/draft/)
    expect(transition({ ...draft, status: 'cancelled' }, 'resume').ok).toBe(false)
    expect(transition({ ...draft, status: 'completed' }, 'cancel').ok).toBe(false)
  })
  test('an order-based pause cannot be resumed on chain: it must be activated again', () => {
    const paused = { ...draft, status: 'paused' as const, pausedAs: 'orders' as const }
    expect(transition(paused, 'resume').ok).toBe(false)
    expect(canActivate(paused)).toBe(true)
    expect(transition(paused, 'request_activation').ok).toBe(true)
  })
  test('a failed confirmation returns to a draft with the reason', () => {
    const r = transition({ ...draft, status: 'pending' }, 'fail', { lastError: 'You declined.' })
    expect(r.ok && r.strategy.status).toBe('draft')
    expect(r.ok && r.strategy.lastError).toBe('You declined.')
  })
  test('editing is allowed only for a draft or a paused strategy; a copy is a new draft', () => {
    expect(canEdit({ ...draft, status: 'active' })).toBe(false)
    expect(canEdit({ ...draft, status: 'pending' })).toBe(false)
    expect(canEdit(draft)).toBe(true)
    const c = duplicate({ ...draft, status: 'active', linked: { orders: ['1'], dcas: [] }, owner: '0x' + '1'.repeat(40) })
    expect(c.status).toBe('draft')
    expect(c.linked.orders).toEqual([])
    expect(c.owner).toBeNull()
    expect(c.id).not.toBe(draft.id)
  })
})

describe('persistence', () => {
  const mem = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }
  }
  test('saved strategies come back after a reload, in order', () => {
    const st = mem()
    const a = new StrategyStore(5042002, 'USDC', st)
    a.upsert(must(base({ name: 'First' })))
    a.upsert(must(base({ name: 'Second' })))
    const b = new StrategyStore(5042002, 'USDC', st)
    expect(b.list().map((s) => s.name).sort()).toEqual(['First', 'Second'])
  })
  test('a pending strategy cannot survive a reload (its plan lived in memory)', () => {
    const st = mem()
    const a = new StrategyStore(1, 'USDC', st)
    const s = must(base())
    a.upsert({ ...s, status: 'pending' })
    expect(new StrategyStore(1, 'USDC', st).list()[0].status).toBe('draft')
  })
  test('damaged storage and damaged rows are dropped, not thrown', () => {
    const st = mem()
    st.setItem('tactora-strategies-v1:1', '{not json')
    expect(new StrategyStore(1, 'USDC', st).list()).toEqual([])
    st.setItem('tactora-strategies-v1:1', JSON.stringify([{ name: 'x' }, must(base())]))
    expect(new StrategyStore(1, 'USDC', st).list().length).toBe(1)
  })
  test('a blocked storage does not break the list', () => {
    const bad = { getItem: () => { throw new Error('no') }, setItem: () => { throw new Error('no') } }
    const s = new StrategyStore(1, 'USDC', bad)
    s.upsert(must(base()))
    expect(s.list().length).toBe(1)
  })
  test('networks are kept apart', () => {
    const st = mem()
    new StrategyStore(1, 'USDC', st).upsert(must(base()))
    expect(new StrategyStore(2, 'USDC', st).list()).toEqual([])
  })
  test('apply saves once and a repeated click changes nothing', () => {
    const st = mem()
    const s = new StrategyStore(1, 'USDC', st)
    const d = must(base())
    s.upsert(d)
    const first = s.apply(d.id, 'request_activation')
    const second = s.apply(d.id, 'request_activation')
    expect(first.ok && !first.noop).toBe(true)
    expect(second.ok && second.noop).toBe(true)
    expect(s.apply('missing', 'cancel').ok).toBe(false)
  })
  test('only drafts, completed and cancelled strategies can be removed', () => {
    const s = new StrategyStore(1, 'USDC', mem())
    const d = must(base())
    s.upsert({ ...d, status: 'active' })
    expect(s.remove(d.id)).toBe(false)
    s.upsert({ ...d, status: 'cancelled' })
    expect(s.remove(d.id)).toBe(true)
    expect(s.list().length).toBe(0)
  })
  test('subscribers hear about changes', () => {
    const s = new StrategyStore(1, 'USDC', mem())
    let n = 0
    const off = s.subscribe(() => n++)
    s.upsert(must(base()))
    off()
    s.upsert(must(base()))
    expect(n).toBe(1)
  })
})

describe('following the chain', () => {
  const active = (over: Partial<Strategy> = {}): Strategy => ({ ...must(base()), status: 'active', baseline: { order: '5', dca: '2' }, ...over })
  test('finds the orders and plans created after activation for the token only', () => {
    const view: ChainView = { orders: [{ id: '5', base: '0xAA', status: 'open' }, { id: '6', base: '0xAA', status: 'open' }, { id: '7', base: '0xBB', status: 'open' }], dcas: [{ id: '3', base: '0xAA', status: 'active', executions: 0 }] }
    expect(findCreated(active(), view, '0xaa')).toEqual({ orders: ['6'], dcas: ['3'] })
    expect(findCreated({ ...active(), baseline: null }, view, '0xaa')).toEqual({ orders: [], dcas: [] })
  })
  test('filled orders complete the strategy; cancelled ones end it', () => {
    const s = active({ linked: { orders: ['6'], dcas: [] } })
    expect(reconcile(s, { orders: [{ id: '6', base: '0xAA', status: 'executed' }], dcas: [] }).status).toBe('completed')
    const gone = reconcile(s, { orders: [{ id: '6', base: '0xAA', status: 'cancelled' }], dcas: [] })
    expect(gone.status).toBe('cancelled')
    expect(gone.lastError).toMatch(/without a fill/)
  })
  test('an open order keeps it active, and an unread list changes nothing', () => {
    const s = active({ linked: { orders: ['6'], dcas: [] } })
    expect(reconcile(s, { orders: [{ id: '6', base: '0xAA', status: 'open' }], dcas: [] })).toBe(s)
    expect(reconcile(s, { orders: [], dcas: [] })).toBe(s)
  })
  test('a DCA paused or resumed elsewhere is followed', () => {
    const s = active({ linked: { orders: [], dcas: ['3'] } })
    const paused = reconcile(s, { orders: [], dcas: [{ id: '3', base: '0xAA', status: 'paused', executions: 2 }] })
    expect(paused.status).toBe('paused')
    expect(paused.pausedAs).toBe('dca')
    const back = reconcile(paused, { orders: [], dcas: [{ id: '3', base: '0xAA', status: 'active', executions: 2 }] })
    expect(back.status).toBe('active')
  })
  test('a strategy paused by cancelling its orders stays paused', () => {
    const s = active({ status: 'paused', pausedAs: 'orders', linked: { orders: ['6'], dcas: [] } })
    expect(reconcile(s, { orders: [{ id: '6', base: '0xAA', status: 'cancelled' }], dcas: [] })).toBe(s)
  })
  test('progress of a DCA and of orders', () => {
    const dca = active({ ...must({ ...base({ action: 'dca' }), sizing: { unit: 'usdc', amount: 5, maxPerTrigger: null, maxTotalBudget: 150, buyAmount: null }, entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: null } }), status: 'active', linked: { orders: [], dcas: ['3'] } })
    expect(progressOf(dca, { orders: [], dcas: [{ id: '3', base: 'x', status: 'active', executions: 7 }] })?.label).toBe('7 of 30 buys')
    const ord = active({ linked: { orders: ['6', '7'], dcas: [] } })
    expect(progressOf(ord, { orders: [{ id: '6', base: 'x', status: 'executed' }, { id: '7', base: 'x', status: 'open' }], dcas: [] })?.label).toBe('1 of 2 orders filled')
    expect(progressOf(must(base()), { orders: [], dcas: [] })).toBeNull()
  })
  test('stop commands: cancel refunds everything, pause pauses plans and cancels orders', () => {
    const s = active({ linked: { orders: ['6', '7'], dcas: ['3'] } })
    const view: ChainView = { orders: [{ id: '6', base: 'x', status: 'open' }, { id: '7', base: 'x', status: 'executed' }], dcas: [{ id: '3', base: 'x', status: 'active', executions: 1 }] }
    expect(stopCommands(s, view, 'cancel').commands).toEqual(['cancel order 6', 'cancel dca 3'])
    expect(stopCommands(s, view, 'pause').commands).toEqual(['cancel order 6', 'pause dca 3'])
    expect(stopCommands(active(), view, 'cancel').empty).toBe(true)
    for (const c of stopCommands(s, view, 'cancel').commands) expect(parseCommand(c).ok).toBe(true)
    const pausedPlan = active({ status: 'paused', pausedAs: 'dca', linked: { orders: [], dcas: ['3'] } })
    const rc = resumeCommands(pausedPlan, { orders: [], dcas: [{ id: '3', base: 'x', status: 'paused', executions: 1 }] })
    expect(rc.commands).toEqual(['resume dca 3'])
    expect(parseCommand(rc.commands[0]).ok).toBe(true)
  })
})

describe('checks before activation', () => {
  const codes = (s: Strategy, e: CheckEnv) => checkStrategy(s, e).map((c) => c.code)
  test('a good strategy passes with no blocks', () => {
    expect(blocksOf(checkStrategy(must(base()), env()))).toEqual([])
  })
  test('no wallet blocks and says how to fix it', () => {
    const c = checkStrategy(must(base()), env({ connected: false })).find((x) => x.code === 'no_wallet')
    expect(c?.level).toBe('block')
    expect(c?.fix).toBe('connect')
  })
  test('no permission, a switched-off scope and the limits block', () => {
    expect(codes(must(base()), env({ grant: DEFAULT_AGENT }))).toContain('no_permission')
    expect(codes(must(base()), env({ grant: { ...grant, scopes: { ...grant.scopes, swap: false } } }))).toContain('scope_swap')
    expect(codes(must({ ...base(), sizing: { unit: 'usdc', amount: 200, maxPerTrigger: null, maxTotalBudget: 200, buyAmount: null } }), env())).toContain('limit_swap')
    expect(codes(must(base()), env({ spentToday: 495 }))).toContain('limit_swap')
  })
  test('insufficient balance blocks a buy and a sell of nothing', () => {
    expect(codes(must(base()), env({ balances: { USDC: 3 } }))).toContain('balance')
    const sell = must({ ...base({ action: 'sell', pair: { tokenIn: 'WETH', tokenOut: 'USDC' } }), sizing: { unit: 'percent', amount: 50, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null } })
    expect(codes(sell, env({ balances: { USDC: 10, WETH: 0 } }))).toContain('balance')
    expect(codes(sell, env({ balances: {} }))).toContain('balance_unknown')
  })
  test('missing price blocks a strategy that needs it', () => {
    const s = must({ ...base(), entryCondition: { type: 'pct_drop', pct: 5 } })
    expect(codes(s, env({ prices: {} }))).toContain('price_missing')
    expect(codes(s, env())).not.toContain('price_missing')
  })
  test('settings slippage above the strategy limit blocks; high slippage warns', () => {
    expect(codes(must(base()), env({ settingsSlippagePct: 1 }))).toContain('slippage_settings')
    const hi = must({ ...base(), exitAndRisk: { takeProfitPct: null, stopLossPct: null, maxSlippagePct: 5, expiryDays: 7 } })
    const c = checkStrategy(hi, env({ settingsSlippagePct: 0.5 }))
    expect(c.find((x) => x.code === 'slippage_high')?.level).toBe('warn')
  })
  test('contract limits: minimum order, number of DCA buys, interval', () => {
    const dca = must({ ...base({ action: 'dca' }), sizing: { unit: 'usdc', amount: 0.5, maxPerTrigger: null, maxTotalBudget: 20, buyAmount: null }, entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: null } })
    expect(codes(dca, env())).toContain('min_order')
    expect(codes(dca, env({ minOrderUsdc: null, maxDcaBuys: 10 }))).toContain('max_buys')
    expect(codes(dca, env({ minOrderUsdc: null, minDcaIntervalSeconds: 200_000 }))).toContain('min_interval')
  })
  test('no order contract blocks everything but an immediate swap', () => {
    expect(codes(must({ ...base(), entryCondition: { type: 'price_below', price: 2000 } }), env({ ordersAvailable: false }))).toContain('no_contract')
    expect(codes(must(base()), env({ ordersAvailable: false }))).not.toContain('no_contract')
  })
  test('a DCA ceiling under the price warns; a stop above the price blocks; duplicates warn', () => {
    const dca = must({ ...base({ action: 'dca' }), sizing: { unit: 'usdc', amount: 5, maxPerTrigger: null, maxTotalBudget: 150, buyAmount: null }, entryCondition: { type: 'schedule', every: 'daily', days: 30, priceCeiling: 2000 } })
    expect(warningsOf(checkStrategy(dca, env())).map((c) => c.code)).toContain('ceiling_below_price')
    const stop = must({ ...base({ action: 'sell', pair: { tokenIn: 'WETH', tokenOut: 'USDC' } }), sizing: { unit: 'percent', amount: 50, maxPerTrigger: null, maxTotalBudget: null, buyAmount: null }, entryCondition: { type: 'price_below', price: 4000 } })
    expect(codes(stop, env())).toContain('stop_above_price')
    const other = { ...must(base()), id: 'other-strategy-1', status: 'active' as const }
    expect(codes(must(base()), env({ others: [other] }))).toContain('duplicate')
  })
})

describe('combined plans', () => {
  const plan = (title: string, log: string[], over: Partial<Plan> = {}): Plan => ({ scope: 'manage', title, lines: [['Action', title]], warnings: [], valueUsdc: null, builtAt: 100, run: async () => { log.push(title); return { summary: `${title} done.`, hashes: [('0x' + (log.length).toString().repeat(64)) as `0x${string}`] } }, ...over })
  test('one card, steps run in order and results join', async () => {
    const log: string[] = []
    const p = combinePlans('Cancel strategy', [plan('Cancel order 1', log), plan('Cancel dca 3', log)])
    expect(p.lines.map((l) => l[0])).toContain('Step 2')
    const r = await p.run(() => undefined)
    expect(log).toEqual(['Cancel order 1', 'Cancel dca 3'])
    expect(r.hashes.length).toBe(2)
    expect(r.summary).toBe('Cancel order 1 done. Cancel dca 3 done.')
  })
  test('the first failure stops the rest', async () => {
    const log: string[] = []
    const failing = plan('boom', log, { run: async () => { throw new Error('declined') } })
    const p = combinePlans('x', [plan('a', log), failing, plan('c', log)])
    await expect(p.run(() => undefined)).rejects.toThrow('declined')
    expect(log).toEqual(['a'])
  })
  test('mixed permission scopes are refused; one plan passes through', () => {
    expect(() => combinePlans('x', [plan('a', [], { scope: 'swap' }), plan('b', [])])).toThrow(/different permissions/)
    expect(combinePlans('Only', [plan('a', [])]).title).toBe('Only')
    expect(() => combinePlans('x', [])).toThrow()
  })
  test('the value is the sum, and unknown if any step is unknown', () => {
    expect(combinePlans('x', [plan('a', [], { valueUsdc: 5 }), plan('b', [], { valueUsdc: 7 })]).valueUsdc).toBe(12)
    expect(combinePlans('x', [plan('a', [], { valueUsdc: 5 }), plan('b', [], { valueUsdc: null })]).valueUsdc).toBeNull()
  })
})
