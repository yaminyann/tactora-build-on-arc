/**
 * The Dashboard's one-line reading of a portfolio, worked out on the device from what the page already shows: where the value
 * sits, what moved it today, and the one risk worth naming. Nothing is estimated; a coin with no price is not counted.
 */
import type { PriceSource } from './holdings'

export interface InsightHolding {
  symbol: string
  value: number | null
  change24hPct: number | null
  source: PriceSource | null
}

export interface Insight {
  text: string
  risk: string | null
}

const pct = (share: number) => `${Math.round(share * 100)}%`
const signed = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`
/** Coins meant to hold their value: no stop-order advice for them. */
const STABLE: ReadonlySet<string> = new Set(['USDC', 'USDT', 'DAI', 'EURC', 'USDE', 'USDS', 'FDUSD', 'PYUSD', 'USD1', 'TUSD'])

/** `protectedSymbols`: coins with an open stop-loss, stop-limit, trailing stop or OCO sell order. Null when there is nothing priced. */
export function localInsight(holdings: InsightHolding[], protectedSymbols: ReadonlySet<string>): Insight | null {
  const priced = holdings.filter((h): h is InsightHolding & { value: number } => h.value !== null && h.value > 0)
  const total = priced.reduce((sum, h) => sum + h.value, 0)
  if (!(total > 0)) return null
  const coins = priced.filter((h) => h.source !== 'usdc').sort((a, b) => b.value - a.value)
  if (coins.length === 0) return { text: 'Everything is in USDC, so price moves do not change your account value.', risk: null }

  const top = coins[0]
  const share = top.value / total
  const cash = 1 - coins.reduce((sum, h) => sum + h.value, 0) / total
  // What each coin added to or took from the value in 24 hours, holding today's amounts.
  const moves = coins
    .filter((h) => h.change24hPct !== null && h.change24hPct > -100)
    .map((h) => ({ h, change: h.value - h.value / (1 + (h.change24hPct as number) / 100) }))
  const net = moves.reduce((sum, m) => sum + m.change, 0)
  const mover = moves.filter((m) => Math.sign(m.change) === Math.sign(net)).sort((a, b) => Math.abs(b.change) - Math.abs(a.change))[0]
  const today = mover && Math.abs(net) >= total * 0.005 ? `${mover.h.symbol} moved your account the most today (${signed(mover.h.change24hPct as number)}).` : 'Prices have barely moved your account today.'
  const text = cash >= 0.01 ? `USDC is ${pct(cash)} of the account and your largest coin is ${top.symbol} at ${pct(share)}. ${today}` : `${top.symbol} is your largest coin at ${pct(share)} of the account. ${today}`

  const open = coins.find((h) => h.value / total >= 0.1 && !STABLE.has(h.symbol.toUpperCase()) && !protectedSymbols.has(h.symbol))
  const risk = open
    ? `${open.symbol} has no stop order, so a sharp fall is not limited.`
    : share >= 0.5
      ? `Most of your value rides on ${top.symbol} alone.`
      : null
  return { text, risk }
}
