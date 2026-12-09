/**
 * Checks that run before a strategy may be activated. Each one is a plain sentence with a level: a `block` stops activation (and says how to
 * fix it), a `warn` is shown but lets the trader go on. They look only at live data the page already holds, never invent a figure, and they
 * repeat the permission gate that the real plan runs again at the last step, so what the card promises is what will happen.
 */
import { gateCommand, isGrantActive, SCOPE_LABEL, type AgentPermission, type AgentScope } from '../agent-permission'
import { compileStrategy, scheduleRuns, totalSpend, trimNum, FREQUENCY_SECONDS, type Strategy } from './strategy'

export interface Check {
  code: string
  level: 'block' | 'warn'
  message: string
  fix?: 'connect' | 'permission' | 'settings' | 'builder'
}

export interface CheckEnv {
  connected: boolean
  /** Whether the order contract is set up on this network (orders, DCA). */
  ordersAvailable: boolean
  networkLabel: string
  /** Free balance by token symbol. A missing key means it is not known yet. */
  balances: Record<string, number | undefined>
  prices: Record<string, number | undefined>
  grant: AgentPermission
  spentToday: number
  now: number
  settingsSlippagePct: number
  settingsExpiryDays: number
  /** The contract's smallest order in USDC, or null when it cannot say. */
  minOrderUsdc: number | null
  maxDcaBuys: number | null
  minDcaIntervalSeconds: number | null
  /** The wallet's other strategies, to spot a duplicate. */
  others: Strategy[]
}

/** The permission scopes a strategy's commands use. */
export function scopesNeeded(s: Strategy): AgentScope[] {
  const e = s.entryCondition
  if (e.type === 'schedule') return ['dca']
  if (s.action === 'rebalance') return ['swap']
  const exits = s.exitAndRisk.takeProfitPct !== null || s.exitAndRisk.stopLossPct !== null
  if (e.type === 'immediate') return s.action === 'buy' ? (exits ? ['swap', 'orders'] : ['swap']) : exits ? ['orders'] : ['swap']
  return ['orders']
}

const lower = (o: Record<string, number | undefined>, k: string) => Object.entries(o).find(([x]) => x.toLowerCase() === k.toLowerCase())?.[1]

export function checkStrategy(s: Strategy, env: CheckEnv): Check[] {
  const out: Check[] = []
  const block = (code: string, message: string, fix?: Check['fix']) => out.push({ code, level: 'block', message, fix })
  const warn = (code: string, message: string, fix?: Check['fix']) => out.push({ code, level: 'warn', message, fix })
  const e = s.entryCondition
  const token = s.action === 'buy' || s.action === 'dca' ? s.pair.tokenOut : s.pair.tokenIn
  const spend = totalSpend(s)

  if (!env.connected) block('no_wallet', 'Connect a wallet or passkey first. A strategy is a set of orders that your wallet signs.', 'connect')

  const needsContract = e.type !== 'immediate' || s.exitAndRisk.takeProfitPct !== null || s.exitAndRisk.stopLossPct !== null
  if (needsContract && !env.ordersAvailable) block('no_contract', `Orders and DCA are not available on ${env.networkLabel}: the order contract is not set up there. Only an immediate market swap works.`)

  // ---- permission: the same gate the plan will run
  if (!isGrantActive(env.grant, env.now)) block('no_permission', 'The agent has no permission yet, or it has expired. Grant it once, with limits, in the permission panel.', 'permission')
  else {
    const protective = (s.action === 'sell' || s.action === 'trim') && (e.type !== 'immediate' || s.exitAndRisk.takeProfitPct !== null || s.exitAndRisk.stopLossPct !== null)
    for (const scope of scopesNeeded(s)) {
      if (!env.grant.scopes[scope]) {
        block(`scope_${scope}`, `${SCOPE_LABEL[scope]} are switched off in the agent permission, and this strategy needs them.`, 'permission')
        continue
      }
      const value = s.action === 'dca' ? spend : s.sizing.unit === 'usdc' ? s.sizing.amount : s.action === 'rebalance' ? spend : null
      const g = gateCommand(env.grant, scope, value, env.spentToday, env.now, protective)
      if (!g.allowed) block(`limit_${scope}`, g.reason, 'permission')
    }
  }

  // ---- money
  const usdc = lower(env.balances, s.pair.tokenIn)
  if (s.action === 'buy' || s.action === 'dca') {
    if (usdc === undefined) warn('balance_unknown', `Your ${s.pair.tokenIn} balance is not loaded yet, so I cannot check it against ${trimNum(spend, 2)} ${s.pair.tokenIn}.`)
    else if (usdc < spend) block('balance', `You have ${trimNum(usdc, 2)} ${s.pair.tokenIn}, less than the ${trimNum(spend, 2)} this strategy can spend. The budget is locked in the order contract when it starts.`)
  } else {
    const held = lower(env.balances, s.pair.tokenIn)
    if (held === undefined) warn('balance_unknown', `Your ${s.pair.tokenIn} balance is not loaded yet.`)
    else if (held <= 0) block('balance', `You hold no ${s.pair.tokenIn} to sell.`)
    else if (s.sizing.unit === 'token' && s.sizing.amount > held) block('balance', `You hold ${trimNum(held, 8)} ${s.pair.tokenIn}, less than the ${trimNum(s.sizing.amount, 8)} to sell.`)
    if (s.action === 'rebalance' && s.sizing.buyAmount) warn('rebalance_buy', 'The buy after the sale uses USDC from the sale or your balance. If the sale brings less than the buy amount, the buy needs the difference in your wallet.')
  }

  // ---- order sizes and the contract's own limits
  if (env.minOrderUsdc !== null && env.minOrderUsdc > 0) {
    const per = s.action === 'dca' ? s.sizing.amount : e.type === 'ladder' && s.sizing.unit === 'usdc' ? s.sizing.amount / e.orders : s.action === 'buy' && needsContract ? s.sizing.amount : null
    if (per !== null && per < env.minOrderUsdc) block('min_order', `Each order would be ${trimNum(per, 4)} USDC, below the contract's minimum of ${trimNum(env.minOrderUsdc, 4)} USDC.`, 'builder')
  }
  if (e.type === 'schedule') {
    const runs = scheduleRuns(e.every, e.days)
    if (env.maxDcaBuys !== null && runs > env.maxDcaBuys) block('max_buys', `${runs} buys is more than the ${env.maxDcaBuys} one DCA plan can hold. Shorten it or use a slower frequency.`, 'builder')
    if (env.minDcaIntervalSeconds !== null && FREQUENCY_SECONDS[e.every] < env.minDcaIntervalSeconds) block('min_interval', `The contract spaces DCA buys at least ${Math.round(env.minDcaIntervalSeconds / 60)} minutes apart, so ${e.every} is too fast.`, 'builder')
  }

  // ---- prices: levels that depend on "now" need a live price, never a guess
  const price = lower(env.prices, token)
  const comp = compileStrategy(s, { prices: env.prices })
  if (!comp.ok) block('price_missing', comp.error)
  else if ((e.type === 'pct_drop' || e.type === 'pct_rise' || e.type === 'ladder' || e.type === 'immediate') && price === undefined && comp.commands.some((c) => /bracket|limit|ladder|oco|stop|take/.test(c.command))) warn('price_unknown', `The ${token} price is not available, so the levels cannot be previewed.`)
  if (e.type === 'schedule' && e.priceCeiling !== null && price !== undefined && price > e.priceCeiling) warn('ceiling_below_price', `${token} is at ${trimNum(price, 6)} now, above your ceiling of ${trimNum(e.priceCeiling)}. No buy will happen until it comes back under.`)
  if (e.type === 'price_below' && price !== undefined && s.action === 'buy' && e.price >= price) warn('already_triggered', `${token} is already at or below ${trimNum(e.price)} (now ${trimNum(price, 6)}), so this can fill as soon as a keeper picks it up.`)
  if ((e.type === 'price_above' || e.type === 'price_below') && price !== undefined && s.action !== 'buy') {
    if (e.type === 'price_above' && e.price <= price) warn('already_triggered', `${token} is already at or above ${trimNum(e.price)} (now ${trimNum(price, 6)}), so this sells as soon as a keeper picks it up.`)
    if (e.type === 'price_below' && e.price >= price) block('stop_above_price', `A stop-loss must be below the current price. ${token} is at ${trimNum(price, 6)} and your level is ${trimNum(e.price)}, which would trigger at once.`, 'builder')
  }

  // ---- slippage and expiry
  const x = s.exitAndRisk
  if (env.settingsSlippagePct > x.maxSlippagePct) block('slippage_settings', `Your Settings slippage is ${trimNum(env.settingsSlippagePct, 4)}%, above this strategy's limit of ${trimNum(x.maxSlippagePct, 4)}%. Lower the slippage in Settings, or raise the limit here.`, 'settings')
  if (x.maxSlippagePct > 3) warn('slippage_high', `A slippage limit of ${trimNum(x.maxSlippagePct, 4)}% lets a trade fill much worse than the quote. Most trades need under 1%.`)
  else if (x.maxSlippagePct > 1) warn('slippage_high', `A slippage limit of ${trimNum(x.maxSlippagePct, 4)}% is high. Most trades need under 1%.`)
  if (x.expiryDays !== null && needsContract && e.type !== 'schedule' && x.expiryDays !== env.settingsExpiryDays) warn('expiry_settings', `Orders use the expiry in your Settings (${env.settingsExpiryDays} days), not the ${x.expiryDays} days of this strategy.`, 'settings')

  // ---- the same thing twice
  const dup = env.others.find((o) => o.id !== s.id && (o.status === 'active' || o.status === 'pending') && o.action === s.action && o.pair.tokenIn === s.pair.tokenIn && o.pair.tokenOut === s.pair.tokenOut)
  if (dup) warn('duplicate', `"${dup.name}" is already ${dup.status} for the same pair and action. Running both doubles the exposure.`)

  return out
}

export const blocksOf = (c: Check[]) => c.filter((x) => x.level === 'block')
export const warningsOf = (c: Check[]) => c.filter((x) => x.level === 'warn')
