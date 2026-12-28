/**
 * Profit and loss, win rate, volume and fees of one wallet, worked out from its own trade log (the same rows as /activity).
 *
 * Method (average cost, in USDC, all whole units of the smallest denomination so nothing is rounded along the way):
 *   - A buy adds the coins received to the position and the USDC spent to its cost.
 *   - A sell removes coins at the position's average cost. Realized PnL = USDC received minus that cost. The USDC received is
 *     already after the protocol and flat keeper fee, so fees are inside the number; they are also reported on their own.
 *   - A sell of more coins than the log ever bought (the coins came from somewhere the log cannot see) has no known cost. It
 *     counts in volume but not in realized PnL or win rate, and is reported as `unmatchedSells` rather than guessed.
 *   - A swap from one coin to another has no USDC leg, so its value is not known: it counts as a trade, adds no volume and
 *     realizes nothing. The coins sold leave the position at their average cost.
 *   - Unrealized PnL needs today's price, which the server does not hold: the browser values each open position (`qty`, `cost`)
 *     with the oracle or market price it already has.
 *   - Win rate = sells that closed in profit over sells with a known cost.
 *   - Volume = the USDC leg of every fill (what a buy spent, what a sell paid out before fees).
 *   - Fees = protocol fee + flat keeper fee from the contract's events, plus gas of the filling transactions when receipts were
 *     read. A fill whose fee the logs cannot give (a batch, or a swap whose fee is in its price) is counted in `feeUnknownRows`.
 *
 * `since` cuts every figure to a window (unix seconds). The average cost still comes from the whole log, so a sell inside the
 * window is measured against what its coins really cost, and `positions` (what is held now) is always the whole log.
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
  /** Protocol fee, flat fee and known gas of that day. */
  fees: string
}

export interface PnlSide {
  count: number
  volume: string
}

export interface PnlType extends PnlSide {
  /** The order type as the trade log names it ("Limit", "Stop-loss", "DCA buy", "Market swap" and so on). */
  type: string
}

export interface PnlCoin {
  base: string
  count: number
  buys: number
  sells: number
  volume: string
  realized: string
  wins: number
  losses: number
}

export interface PnlExtreme {
  base: string
  realized: string
  time: number
}

export interface PnlSummary {
  /** Start of the window the figures cover, unix seconds (0 = the whole log). */
  since: number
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
  sides: { buy: PnlSide; sell: PnlSide }
  types: PnlType[]
  coins: PnlCoin[]
  /** Sum of the profitable sells, and of the losing ones as a positive number. */
  grossProfit: string
  grossLoss: string
  /** The largest single fill in USDC. */
  largest: string
  /** The sells with the highest and lowest realized PnL, when any sell closed. */
  best: PnlExtreme | null
  worst: PnlExtreme | null
  activeDays: number
  /** First and last fill of the whole log, not only of the window. */
  firstTradeAt: number | null
  lastTradeAt: number | null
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

/** Highest volume first, then most trades. */
const byVolume = <T extends { volume: bigint; count: number }>(a: T, b: T) => (a.volume === b.volume ? b.count - a.count : a.volume > b.volume ? -1 : 1)

/** `rows` in any order; `usdc` is the quote token address; `since` limits the figures to fills from that time on. */
export function computePnl(rows: ActivityRow[], usdc: string, truncated = false, since = 0): PnlSummary {
  const u = usdc.toLowerCase()
  const ordered = [...rows].sort((a, b) => a.time - b.time)
  const pos = new Map<string, { qty: bigint; cost: bigint; realized: bigint; wins: number; losses: number }>()
  const days = new Map<string, { volume: bigint; realized: bigint; trades: number; fees: bigint }>()
  const types = new Map<string, { count: number; volume: bigint }>()
  const coins = new Map<string, { count: number; buys: number; sells: number; volume: bigint; realized: bigint; wins: number; losses: number }>()
  const sides = { buy: { count: 0, volume: 0n }, sell: { count: 0, volume: 0n } }
  let protocol = 0n
  let flat = 0n
  let gas = 0n
  let volume = 0n
  let realized = 0n
  let grossProfit = 0n
  let grossLoss = 0n
  let largest = 0n
  let best: PnlExtreme | null = null
  let worst: PnlExtreme | null = null
  let bestValue = 0n
  let worstValue = 0n
  let count = 0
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
    // A swap between two coins: neither side is USDC, so what it was worth in USDC is not in the log.
    const coinToCoin = r.kind === 'swap' && r.sellToken?.toLowerCase() !== u && r.buyToken?.toLowerCase() !== u
    // Which coin and which direction. A swap names both tokens; an order or plan names the coin.
    const base = (r.kind === 'swap' ? (r.sellToken?.toLowerCase() === u ? r.buyToken : r.sellToken) : r.base)?.toLowerCase() ?? null
    const buy = r.side === 'buy'
    const legUsdc = coinToCoin ? 0n : buy ? spent : got + (feeKnown ? p + f : 0n)

    // The position is kept over the whole log, whatever the window, so the average cost of a later sell is right.
    let closedPnl: bigint | null = null
    let noCost = false
    if (base && r.side) {
      const cur = pos.get(base) ?? { qty: 0n, cost: 0n, realized: 0n, wins: 0, losses: 0 }
      if (coinToCoin) {
        const out = spent < cur.qty ? spent : cur.qty
        if (out > 0n && cur.qty > 0n) {
          cur.cost -= (cur.cost * out) / cur.qty
          cur.qty -= out
        }
      } else if (buy) {
        cur.qty += got
        cur.cost += spent
      } else if (spent > 0n && cur.qty >= spent && cur.qty > 0n) {
        const basis = (cur.cost * spent) / cur.qty
        closedPnl = got - basis
        cur.qty -= spent
        cur.cost -= basis
        cur.realized += closedPnl
        if (closedPnl > 0n) cur.wins += 1
        else cur.losses += 1
      } else if (spent > 0n) {
        noCost = true
      }
      pos.set(base, cur)
    }

    if (r.time < since) continue
    count += 1
    if (feeKnown) {
      protocol += p
      flat += f
    } else feeUnknown += 1
    if (r.gas !== null) {
      gas += big(r.gas)
      gasKnown += 1
    }
    volume += legUsdc
    if (legUsdc > largest) largest = legUsdc
    if (noCost) unmatched += 1
    if (closedPnl !== null) {
      closed += 1
      realized += closedPnl
      if (closedPnl > 0n) {
        wins += 1
        grossProfit += closedPnl
      } else grossLoss -= closedPnl
      if (base) {
        if (best === null || closedPnl > bestValue) {
          bestValue = closedPnl
          best = { base, realized: closedPnl.toString(), time: r.time }
        }
        if (worst === null || closedPnl < worstValue) {
          worstValue = closedPnl
          worst = { base, realized: closedPnl.toString(), time: r.time }
        }
      }
    }
    if (r.side && !coinToCoin) {
      sides[r.side].count += 1
      sides[r.side].volume += legUsdc
    }
    const t = types.get(r.type) ?? { count: 0, volume: 0n }
    t.count += 1
    t.volume += legUsdc
    types.set(r.type, t)
    if (base) {
      const c = coins.get(base) ?? { count: 0, buys: 0, sells: 0, volume: 0n, realized: 0n, wins: 0, losses: 0 }
      c.count += 1
      c.volume += legUsdc
      if (!coinToCoin && r.side === 'buy') c.buys += 1
      if (!coinToCoin && r.side === 'sell') c.sells += 1
      if (closedPnl !== null) {
        c.realized += closedPnl
        if (closedPnl > 0n) c.wins += 1
        else c.losses += 1
      }
      coins.set(base, c)
    }
    const d = days.get(dayOf(r.time)) ?? { volume: 0n, realized: 0n, trades: 0, fees: 0n }
    d.volume += legUsdc
    d.realized += closedPnl ?? 0n
    d.trades += 1
    d.fees += (feeKnown ? p + f : 0n) + big(r.gas)
    days.set(dayOf(r.time), d)
  }

  let running = 0n
  const daily: PnlDay[] = [...days.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([day, d]) => {
      running += d.realized
      return { day, volume: d.volume.toString(), realized: d.realized.toString(), cumulative: running.toString(), trades: d.trades, fees: d.fees.toString() }
    })

  return {
    since,
    tradeCount: count,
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
    sides: { buy: { count: sides.buy.count, volume: sides.buy.volume.toString() }, sell: { count: sides.sell.count, volume: sides.sell.volume.toString() } },
    types: [...types.entries()]
      .map(([type, t]) => ({ type, ...t }))
      .sort(byVolume)
      .map(({ type, count: n, volume: v }) => ({ type, count: n, volume: v.toString() })),
    coins: [...coins.entries()]
      .map(([base, c]) => ({ base, ...c }))
      .sort(byVolume)
      .map((c) => ({ ...c, volume: c.volume.toString(), realized: c.realized.toString() })),
    grossProfit: grossProfit.toString(),
    grossLoss: grossLoss.toString(),
    largest: largest.toString(),
    best,
    worst,
    activeDays: days.size,
    firstTradeAt: ordered[0]?.time ?? null,
    lastTradeAt: ordered[ordered.length - 1]?.time ?? null,
    truncated,
  }
}
