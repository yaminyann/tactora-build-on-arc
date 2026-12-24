/**
 * What ArcTradeOrders asks of the market before a conditional order fills. This mirrors `_orderMinOut` and `_swap`, so the
 * order forms and the Agent say what the contract will do.
 *
 * - Limit, take-profit and stop-limit orders carry their own price. The contract takes no slippage off it.
 * - Stop-loss and trailing orders carry none: their floor is the live price less the slippage limit.
 * - On a sell the fees come out of the USDC received, so the market has to make them up.
 * - On a buy they come out of the USDC spent and the minimum is scaled down to match, so they do not move the price needed.
 *   Only the percentage keeper fee (0 on the current contract) does.
 *
 * The pool's own fee and price impact come on top of everything here: they are not known until the swap is quoted.
 */
import { applySlippage } from './math'
import { OrderType } from './types'

export interface OrderFees {
  platformBps: number
  keeperBps: number
  /** Flat keeper fee in quote units. */
  flat: bigint
}

export const hasOwnPrice = (orderType: number): boolean => orderType === OrderType.LIMIT || orderType === OrderType.TAKE_PROFIT || orderType === OrderType.STOP_LIMIT

/** The flat fee as the contract takes it: never more than a tenth of the order (FLAT_FEE_SHARE_DIVISOR). */
const flatOn = (value: bigint, flat: bigint) => (flat > value / 10n ? value / 10n : flat)

/** All fees together as basis points of an order worth `value` quote units, rounded up. */
export function feeShareBps(value: bigint, f: OrderFees): number {
  if (value <= 0n) return 0
  return Math.max(0, f.platformBps) + Math.max(0, f.keeperBps) + Number((flatOn(value, f.flat) * 10_000n + value - 1n) / value)
}

/** The part of the fees the market price has to make up before the order can fill. */
export const fillGapBps = (buy: boolean, value: bigint, f: OrderFees): number => (buy ? Math.max(0, f.keeperBps) : feeShareBps(value, f))

/** The market price a sell needs before the pool's own cost: the order's price plus room for the fees. */
export const sellPriceNeeded = (price18: bigint, gapBps: number): bigint => (price18 * 10_000n) / BigInt(10_000 - Math.min(9_999, Math.max(0, gapBps)))

/**
 * The least the contract accepts. `estimate` is the order converted at its own price (limit, take-profit, stop-limit) or at
 * the stop price (stop-loss, OCO).
 */
export function contractMinimum(a: { orderType: number; buy: boolean; estimate: bigint; amountIn: bigint; slippageBps: number; fees: OrderFees }): bigint {
  const floor = hasOwnPrice(a.orderType) ? a.estimate : applySlippage(a.estimate, a.slippageBps)
  return a.buy ? afterSpendFees(floor, a.amountIn, a.fees) : floor
}

/** On a buy, the protocol and flat fee leave the spend before the swap, so what is received shrinks by the same share. */
export function afterSpendFees(out: bigint, amountIn: bigint, f: OrderFees): bigint {
  if (amountIn <= 0n) return out
  const protocol = (amountIn * BigInt(Math.max(0, f.platformBps))) / 10_000n
  return (out * (amountIn - protocol - flatOn(amountIn, f.flat))) / amountIn
}
