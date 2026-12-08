/**
 * The arithmetic of the multi-order strategies the Agent can set up: a ladder of limit orders, a TWAP made of DCA buys, and the exit levels of
 * a bracket. Pure functions on integers (prices are 1e18-scaled bigints, amounts are base units), so every figure on a confirmation card can
 * be checked by a test and nothing depends on floating point. No function here sends anything.
 */
import { WAD } from '../math'

/** `count` prices from `from` to `to`, evenly spaced, both ends included. The first rung is `from`, the last is `to`. */
export function ladderPrices(from: bigint, to: bigint, count: number): bigint[] {
  if (!Number.isInteger(count) || count < 2) throw new Error('A ladder needs at least two orders.')
  if (from <= 0n || to <= 0n) throw new Error('Prices must be above zero.')
  const out: bigint[] = []
  const n = BigInt(count - 1)
  for (let i = 0n; i <= n; i++) out.push(from + ((to - from) * i) / n)
  out[out.length - 1] = to
  return out
}

/** Splits `total` into `count` parts that add up to exactly `total` (the extra units go to the first parts). */
export function splitEqual(total: bigint, count: number): bigint[] {
  if (!Number.isInteger(count) || count < 1) throw new Error('At least one part.')
  const n = BigInt(count)
  const base = total / n
  const extra = total % n
  return Array.from({ length: count }, (_, i) => base + (BigInt(i) < extra ? 1n : 0n))
}

/** One exit level of a bracket: an absolute price, or a percentage move from the entry price (positive up, negative down). */
export type Level = { abs: bigint } | { pct: number }

export function resolveLevel(entry: bigint, level: Level): bigint {
  if ('abs' in level) return level.abs
  // basis points keep two decimals of a percent and stay in integers
  const bps = BigInt(Math.round(level.pct * 100))
  return (entry * (10_000n + bps)) / 10_000n
}

export interface Bracket {
  entry: bigint
  takeProfit: bigint
  stopLoss: bigint
}

/** The entry with its two exits. A take-profit must be above the entry and a stop-loss below it, or the bracket makes no sense. */
export function bracketLevels(entry: bigint, tp: Level, sl: Level): Bracket | { error: string } {
  if (entry <= 0n) return { error: 'The entry price must be above zero.' }
  const takeProfit = resolveLevel(entry, tp)
  const stopLoss = resolveLevel(entry, sl)
  if (takeProfit <= entry) return { error: 'The take-profit must be above the entry price.' }
  if (stopLoss >= entry) return { error: 'The stop-loss must be below the entry price.' }
  if (stopLoss <= 0n) return { error: 'The stop-loss must be above zero.' }
  return { entry, takeProfit, stopLoss }
}

/** A price `pct` percent below `price` (a "dip"). */
export const dipPrice = (price: bigint, pct: number): bigint => resolveLevel(price, { pct: -pct })

export interface TwapPlan {
  buys: number
  /** Seconds between buys. */
  every: number
  /** The first buy runs at once and the last this many seconds later. */
  span: number
}

/**
 * A TWAP over `spanSeconds` as DCA buys: the first now, the others `every` seconds apart. `every` is never below the contract's shortest
 * interval, and the plan never exceeds `maxBuys`. Returns an error sentence when the span is too short for even two buys.
 */
export function twapFromSpan(spanSeconds: number, minInterval: number, maxBuys: number, wantedBuys?: number): TwapPlan | { error: string } {
  if (!(spanSeconds > 0)) return { error: 'The time to spread the buys over must be above zero.' }
  if (spanSeconds < minInterval) return { error: `The contract spaces buys at least ${fmtSpan(minInterval)} apart, so it cannot spread a buy over ${fmtSpan(spanSeconds)}.` }
  const maxFit = Math.floor(spanSeconds / minInterval) + 1
  const buys = Math.min(wantedBuys ?? maxFit, maxFit, maxBuys)
  if (buys < 2) return { error: 'That is a single buy. Use a market buy instead.' }
  const every = Math.max(minInterval, Math.floor(spanSeconds / (buys - 1)))
  return { buys, every, span: every * (buys - 1) }
}

/** `buys` buys `every` seconds apart. */
export function twapFromEvery(buys: number, every: number, minInterval: number, maxBuys: number): TwapPlan | { error: string } {
  if (!Number.isInteger(buys) || buys < 2) return { error: 'A TWAP needs at least two buys.' }
  if (buys > maxBuys) return { error: `The most one plan can hold is ${maxBuys} buys.` }
  if (!(every >= minInterval)) return { error: `The contract spaces buys at least ${fmtSpan(minInterval)} apart.` }
  return { buys, every, span: every * (buys - 1) }
}

export function fmtSpan(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400} day${seconds === 86_400 ? '' : 's'}`
  if (seconds % 3_600 === 0) return `${seconds / 3_600} hour${seconds === 3_600 ? '' : 's'}`
  if (seconds % 60 === 0) return `${seconds / 60} minute${seconds === 60 ? '' : 's'}`
  return `${seconds} seconds`
}

/**
 * Break-even for a position: the average price paid for the coins still held, from the same trade log the profit reports use. Quantities are
 * base units and `cost` is quote units (USDC, 6 decimals). Returns null when nothing is held or the cost is unknown (never a guess).
 */
export function breakevenPrice18(qty: bigint, cost: bigint, baseDecimals: number, quoteDecimals: number): bigint | null {
  if (qty <= 0n || cost <= 0n) return null
  return (cost * WAD * 10n ** BigInt(baseDecimals)) / (qty * 10n ** BigInt(quoteDecimals))
}
