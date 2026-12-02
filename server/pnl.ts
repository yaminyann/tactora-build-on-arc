/**
 * Profit and loss, win rate, volume and fees of one wallet, worked out from its own trade log (the same rows as /activity).
 *
 * Method (average cost, in USDC, all whole units of the smallest denomination so nothing is rounded along the way):
 *   - A buy adds the coins received to the position and the USDC spent to its cost.
 *   - A sell removes coins at the position's average cost. Realized PnL = USDC received minus that cost. The USDC received is
 *     already after the protocol and flat keeper fee, so fees are inside the number; they are also reported on their own.
 *   - A sell of more coins than the log ever bought (the coins came from somewhere the log cannot see) has no known cost. It
 *     counts in volume but not in realized PnL or win rate, and is reported as `unmatchedSells` rather than guessed.
 *   - Unrealized PnL needs today's price, which the server does not hold: the browser values each open position (`qty`, `cost`)
 *     with the oracle price it already has.
 *   - Win rate = sells that closed in profit over sells with a known cost.
 *   - Volume = the USDC leg of every fill (what a buy spent, what a sell paid out before fees).
 *   - Fees = protocol fee + flat keeper fee from the contract's events, plus gas of the filling transactions when receipts were
 *     read. A fill whose fee the logs cannot give (a batch, or a swap whose fee is in its price) is counted in `feeUnknownRows`.
 */
import type { ActivityRow } from './activity'

export interface PnlPosition {
  base: string
  /** Coins held according to the log, in the coin's smallest units. */
  qty: string
  /** What those coins cost, in USDC units (6 decimals). */
  cost: string
  /** Realized PnL on this coin, USDC units, signed. */
  realized: string
  wins: number
  losses: number
}

export interface PnlDay {
  /** UTC date, YYYY-MM-DD. */
  day: string
  volume: string
  realized: string
  cumulative: string
  trades: number
}

export interface PnlSummary {
  tradeCount: number
  /** Sells with a known cost, the base of the win rate. */
  closedCount: number
  wins: number
  winRate: number | null
  unmatchedSells: number
  volume: string
  realized: string
  fees: { protocol: string; flat: string; gas: string; total: string }
  feeUnknownRows: number
  gasKnownRows: number
  positions: PnlPosition[]
  daily: PnlDay[]
  /** True when the log held more rows than were read, so the oldest trades are missing. */
  truncated: boolean
}

const big = (v: string | null | undefined): bigint => {
  if (v === null || v === undefined) return 0n
  try {
    return BigInt(v)
  } catch {
    return 0n
  }
}

const dayOf = (unix: number) => new Date(unix * 1000).toISOString().slice(0, 10)

/** `rows` in any order; `usdc` is the quote token address. */
export function computePnl(rows: ActivityRow[], usdc: string, truncated = false): PnlSummary {
  const u = usdc.toLowerCase()
  const ordered = [...rows].sort((a, b) => a.time - b.time)
  const pos = new Map<string, { qty: bigint; cost: bigint; realized: bigint; wins: number; losses: number }>()
  const days = new Map<string, { volume: bigint; realized: bigint; trades: number }>()
  let protocol = 0n
  let flat = 0n
  let gas = 0n
  let volume = 0n
  let realized = 0n
  let wins = 0
  let closed = 0
  let unmatched = 0
  let feeUnknown = 0
  let gasKnown = 0

  for (const r of ordered) {
    const spent = big(r.amountIn)
    const got = big(r.net)
    const p = big(r.protocolFee)
    const f = big(r.flatFee)
    const feeKnown = r.protocolFee !== null || r.flatFee !== null
    if (feeKnown) {
      protocol += p
      flat += f
    } else feeUnknown += 1
    if (r.gas !== null) {
      gas += big(r.gas)
      gasKnown += 1
    }
    // Which coin and which direction. A swap names both tokens; an order or plan names the coin.
    const base = (r.kind === 'swap' ? (r.sellToken?.toLowerCase() === u ? r.buyToken : r.sellToken) : r.base)?.toLowerCase() ?? null
    const buy = r.side === 'buy'
    const legUsdc = buy ? spent : got + (feeKnown ? p + f : 0n)
    volume += legUsdc
    let dayRealized = 0n
    if (base && r.side) {
      const cur = pos.get(base) ?? { qty: 0n, cost: 0n, realized: 0n, wins: 0, losses: 0 }
      if (buy) {
        cur.qty += got
        cur.cost += spent
      } else if (spent > 0n && cur.qty >= spent && cur.qty > 0n) {
        const basis = (cur.cost * spent) / cur.qty
        dayRealized = got - basis
        cur.qty -= spent
        cur.cost -= basis
        cur.realized += dayRealized
        closed += 1
        if (dayRealized > 0n) {
          wins += 1
          cur.wins += 1
        } else cur.losses += 1
        realized += dayRealized
      } else if (spent > 0n) {
        unmatched += 1
      }
      pos.set(base, cur)
    }
    const d = days.get(dayOf(r.time)) ?? { volume: 0n, realized: 0n, trades: 0 }
    d.volume += legUsdc
    d.realized += dayRealized
    d.trades += 1
    days.set(dayOf(r.time), d)
  }

  let running = 0n
  const daily: PnlDay[] = [...days.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, d]) => {
      running += d.realized
      return { day, volume: d.volume.toString(), realized: d.realized.toString(), cumulative: running.toString(), trades: d.trades }
    })

  return {
    tradeCount: ordered.length,
    closedCount: closed,
    wins,
    winRate: closed > 0 ? wins / closed : null,
    unmatchedSells: unmatched,
    volume: volume.toString(),
    realized: realized.toString(),
    fees: { protocol: protocol.toString(), flat: flat.toString(), gas: gas.toString(), total: (protocol + flat + gas).toString() },
    feeUnknownRows: feeUnknown,
    gasKnownRows: gasKnown,
    positions: [...pos.entries()]
      .filter(([, v]) => v.qty > 0n || v.realized !== 0n || v.wins + v.losses > 0)
      .map(([base, v]) => ({ base, qty: v.qty.toString(), cost: v.cost.toString(), realized: v.realized.toString(), wins: v.wins, losses: v.losses })),
    daily,
    truncated,
  }
}
