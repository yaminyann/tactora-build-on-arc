/**
 * The fee breakdown shown on an order confirmation card. All numbers come from the contract's own settings and the size of
 * the order, never from a guess: protocol fee (percent of the order, USDC), flat keeper fee (USDC, never more than a tenth of
 * the order, the same cap the contract applies) and the percentage keeper fee (0 on the current contract).
 *
 * `small` is true when the fees the price has to make up are about as large as the slippage the user allows, which is when
 * a conditional order can fail to fill. A buy pays the protocol and flat fee from its spend, so only a percentage keeper fee
 * counts there. It uses the same test as the order forms (../fill), so the card and the form always agree.
 */
import { fillGapBps } from '../fill'
import { formatToken } from '../math'

export interface PlanFees {
  /** Formatted with the quote symbol, for example "0.01 USDC". */
  protocol: string
  flat: string
  total: string
  /** Percentage keeper fee in basis points of the output (0 on the current contract). */
  keeperBps: number
  /** Protocol, flat and keeper fees together as basis points of the order. */
  totalBps: number
  slippageBps: number
  small: boolean
}

export function feeBreakdown(a: { value: bigint; platformBps: number; keeperBps: number; flat: bigint; slippageBps: number; decimals: number; symbol: string; buy?: boolean }): PlanFees {
  const flat = a.flat > a.value / 10n ? a.value / 10n : a.flat
  const protocol = (a.value * BigInt(Math.max(0, a.platformBps))) / 10_000n
  const total = protocol + flat
  const feeBps = a.value > 0n ? Number((total * 10_000n) / a.value) : 0
  const totalBps = feeBps + Math.max(0, a.keeperBps)
  const f = (v: bigint) => `${formatToken(v, a.decimals, 6)} ${a.symbol}`
  return { protocol: f(protocol), flat: f(flat), total: f(total), keeperBps: a.keeperBps, totalBps, slippageBps: a.slippageBps, small: a.value > 0n && a.slippageBps < fillGapBps(a.buy ?? false, a.value, a) + 5 }
}

export const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`
