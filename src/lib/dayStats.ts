/**
 * The last 24 hours of a market from its pool candles. The Markets page, the Trade header and the Agent all call this, so a
 * coin never shows one 24h high on one page and another on the next. Real candles only: without them there are no numbers.
 */

export interface DayCandle {
  /** Unix seconds of the start of the bar. */
  time: number
  high: number
  low: number
  close: number
}

export interface DayStats {
  /** Closes, oldest first, for the small line. */
  points: number[]
  high: number | null
  low: number | null
}

/**
 * `candles` ascending, `price` the live price when there is one. The close just before the window is where the day started
 * (a pool with no trade since then stayed at it), and the live price ends the line, so it is never outside the range.
 */
export function dayStats(candles: readonly DayCandle[], nowSec: number, price?: number | null): DayStats {
  const from = nowSec - 86_400
  let before: DayCandle | undefined
  const recent: DayCandle[] = []
  for (const c of candles) {
    if (c.time < from) before = c
    else recent.push(c)
  }
  if (!before && recent.length === 0) return { points: [], high: null, low: null }
  const points = [...(before ? [before.close] : []), ...recent.map((c) => c.close)]
  if (typeof price === 'number' && Number.isFinite(price) && price > 0) points.push(price)
  return { points, high: Math.max(...points, ...recent.map((c) => c.high)), low: Math.min(...points, ...recent.map((c) => c.low)) }
}
