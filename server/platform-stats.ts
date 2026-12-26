/**
 * Numbers for the platform dashboard, derived only from what the indexer already stored: contract events and the
 * market swaps users reported (each of those re-checked against the chain before it was saved).
 *
 * Everything is measured in USDC, the quote token of every order. The USDC leg of a trade is:
 *   buy order or DCA buy   the amount spent (amountIn)
 *   sell order             the USDC received (net + keeper fee)
 *   market swap            the sell amount when USDC was sold, the buy amount when USDC was bought
 * A swap between two other tokens has no USDC leg and is counted but not valued. Nothing is guessed or priced from outside.
 *
 * Fees:
 *   market swap fee   estimated as the current fee rate on swaps that sold USDC. It is an estimate: the aggregator
 *                     pays the real amount straight to the fee wallet, whose live balance the dashboard also shows.
 *   keeper fee        comes out of what the order bought. It is USDC only for sell orders, and goes to whoever ran
 *                     the keeper, not to the fee wallet.
 */
import { USDC_DECIMALS } from '../src/onchain-facts'

export interface EventLite {
  name: string
  owner: string | null
  itemId: string | null
  blockTime: number
  txHash: string
  args: Record<string, unknown>
}

export interface SwapLite {
  owner: string
  txHash: string
  sellToken: string
  sellAmount: string
  buyToken: string
  buyAmount: string
  blockTime: number
}

export interface UserStat {
  address: string
  orders: number
  filled: number
  dcaPlans: number
  dcaRuns: number
  swaps: number
  volumeUnits: string
  firstSeen: number
  lastSeen: number
}

export interface DayPoint {
  date: string
  orderUnits: string
  dcaUnits: string
  swapUnits: string
  totalUnits: string
  trades: number
}

export interface ActivityItem {
  kind: 'order_created' | 'order_filled' | 'dca_created' | 'dca_run' | 'swap'
  owner: string | null
  txHash: string
  time: number
  usdcUnits: string | null
}

export interface PlatformStats {
  decimals: number
  users: { total: number; active7d: number; new7d: number }
  orders: { created: number; filled: number; cancelled: number; expired: number; open: number; byType: Record<string, number> }
  dca: { plans: number; runs: number; active: number }
  swaps: { count: number; valued: number }
  volumeUnits: { total: string; orders: string; dca: string; swaps: string }
  fees: {
    swapFeeBps: number | null
    swapFeeEstimateUnits: string
    swapsFeeNotValued: number
    keeperFeeUsdcUnits: string
    keeperFeeOtherTokenCount: number
    /** Protocol fee the order contract (v3) paid to its treasury, USDC part. Zero on a contract that predates v3. */
    protocolFeeUsdcUnits: string
    protocolFeeOtherTokenCount: number
  }
  days: DayPoint[]
  topUsers: UserStat[]
  recent: ActivityItem[]
}

const ORDER_TYPES = ['Limit', 'Stop loss', 'Take profit', 'Stop limit', 'Trailing stop', 'OCO']

const big = (v: unknown): bigint => {
  try {
    return typeof v === 'bigint' ? v : BigInt(typeof v === 'number' ? Math.trunc(v) : String(v ?? '0'))
  } catch {
    return 0n
  }
}

const num = (v: unknown): number | null => {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

const dayOf = (t: number) => new Date(t * 1000).toISOString().slice(0, 10)

interface Acc {
  address: string
  orders: number
  filled: number
  dcaPlans: number
  dcaRuns: number
  swaps: number
  volume: bigint
  firstSeen: number
  lastSeen: number
}

/** The recent list is cut back to this many once it has grown to RECENT_TRIM, so it never holds more than a few dozen items. */
const RECENT_KEEP = 25
const RECENT_TRIM = 200
/** The fee wallet check looks at a few dozen tokens, so the sets of tokens seen stop growing at this size. */
const TOKEN_KEEP = 200

/**
 * The platform numbers as a running total: events and swaps are added one at a time and the answer is read when it is wanted, so a
 * history of any length is never held in memory (M2-1). Per-wallet totals, per-day volume and a few counters are all it keeps.
 *
 * The rules are the ones the earlier all-in-memory version used. Two things differ by design: an order's side is remembered from its
 * OrderCreated event (so events must arrive in time order, which the chain guarantees for one order), and with `pruneSides` it is
 * forgotten again when the order ends, which keeps memory to the open orders. The fee estimate depends on the swap fee rate, so a
 * running total is only valid for the rate it was built with: change the rate and build a new one.
 */
export class PlatformAccumulator {
  private readonly usdc: string
  private readonly feeBps: number | null
  private readonly pruneSides: boolean
  private readonly users = new Map<string, Acc>()
  private readonly sideOf = new Map<string, number>()
  private readonly series = new Map<string, { order: bigint; dca: bigint; swap: bigint; trades: number }>()
  private readonly orders = { created: 0, filled: 0, cancelled: 0, expired: 0, open: 0, byType: {} as Record<string, number> }
  private readonly dca = { plans: 0, runs: 0, active: 0 }
  private dcaCancelled = 0
  private dcaCompleted = 0
  private orderVol = 0n
  private dcaVol = 0n
  private swapVol = 0n
  private keeperUsdc = 0n
  private keeperOther = 0
  private protocolUsdc = 0n
  private protocolOther = 0
  private swapCount = 0
  private swapsValued = 0
  private feeEstimate = 0n
  private feeNotValued = 0
  private latest = 0
  private recent: ActivityItem[] = []
  /** Tokens the platform has seen as the sold side of a swap or as the token of a protocol fee, for the fee wallet's balance check. */
  readonly swapSellTokens = new Set<string>()
  readonly feeTokens = new Set<string>()

  constructor(opts: { usdc: string; feeBps: number | null; pruneSides?: boolean }) {
    this.usdc = opts.usdc.toLowerCase()
    this.feeBps = opts.feeBps
    this.pruneSides = opts.pruneSides ?? false
  }

  /** How many events and swaps this total holds (for the admin status line). */
  get size(): { events: number; swaps: number; users: number; openOrders: number } {
    return { events: this.orders.created + this.orders.filled + this.orders.cancelled + this.orders.expired + this.dca.plans + this.dca.runs, swaps: this.swapCount, users: this.users.size, openOrders: this.sideOf.size }
  }

  /** Every trading address with the time of its last activity, however many there are (result() lists only the top ones). */
  walletActivity(): Map<string, number> {
    return new Map([...this.users.values()].map((u) => [u.address, u.lastSeen]))
  }

  private touch(address: string | null, t: number): Acc | null {
    if (!address) return null
    const a = address.toLowerCase()
    let u = this.users.get(a)
    if (!u) {
      u = { address: a, orders: 0, filled: 0, dcaPlans: 0, dcaRuns: 0, swaps: 0, volume: 0n, firstSeen: t, lastSeen: t }
      this.users.set(a, u)
    }
    if (t < u.firstSeen) u.firstSeen = t
    if (t > u.lastSeen) u.lastSeen = t
    return u
  }

  private bump(t: number, kind: 'order' | 'dca' | 'swap', units: bigint): void {
    const key = dayOf(t)
    let d = this.series.get(key)
    if (!d) {
      d = { order: 0n, dca: 0n, swap: 0n, trades: 0 }
      this.series.set(key, d)
    }
    d[kind] += units
    d.trades += 1
  }

  private note(item: ActivityItem): void {
    this.recent.push(item)
    if (this.recent.length >= RECENT_TRIM) this.recent = this.recent.sort((x, y) => y.time - x.time).slice(0, RECENT_KEEP)
  }

  /** Remembers which side an order is on. Called by addEvent; a caller that adds events out of order can call it for every OrderCreated first. */
  noteSide(e: EventLite): void {
    if (e.name !== 'OrderCreated' || e.itemId === null) return
    const side = num((e.args.params as { side?: unknown } | undefined)?.side)
    if (side !== null) this.sideOf.set(e.itemId, side)
  }

  addEvent(e: EventLite): void {
    if (e.blockTime > this.latest) this.latest = e.blockTime
    const u = this.touch(e.owner, e.blockTime)
    switch (e.name) {
      case 'OrderCreated': {
        this.noteSide(e)
        this.orders.created += 1
        if (u) u.orders += 1
        const t = num((e.args.params as { orderType?: unknown } | undefined)?.orderType)
        const label = t !== null && ORDER_TYPES[t] ? ORDER_TYPES[t] : 'Other'
        this.orders.byType[label] = (this.orders.byType[label] ?? 0) + 1
        this.note({ kind: 'order_created', owner: e.owner, txHash: e.txHash, time: e.blockTime, usdcUnits: null })
        break
      }
      case 'OrderExecuted': {
        this.orders.filled += 1
        if (u) u.filled += 1
        const side = e.itemId === null ? undefined : this.sideOf.get(e.itemId)
        if (this.pruneSides && e.itemId !== null) this.sideOf.delete(e.itemId)
        const fee = big(e.args.keeperFee)
        let leg: bigint | null = null
        if (side === 0) {
          leg = big(e.args.amountIn)
          this.keeperOther += fee > 0n ? 1 : 0
        } else if (side === 1) {
          leg = big(e.args.net) + fee
          this.keeperUsdc += fee
        }
        if (leg !== null) {
          this.orderVol += leg
          if (u) u.volume += leg
          this.bump(e.blockTime, 'order', leg)
        }
        this.note({ kind: 'order_filled', owner: e.owner, txHash: e.txHash, time: e.blockTime, usdcUnits: leg === null ? null : leg.toString() })
        break
      }
      case 'KeeperFlatFeePaid':
        // Flat keeper fee, always USDC, paid to the wallet that ran the execution.
        this.keeperUsdc += big(e.args.amount)
        break
      case 'PlatformFeePaid': {
        const amount = big(e.args.amount)
        const token = String(e.args.token ?? '')
        if (token && this.feeTokens.size < TOKEN_KEEP) this.feeTokens.add(token)
        if (token.toLowerCase() === this.usdc) this.protocolUsdc += amount
        else if (amount > 0n) this.protocolOther += 1
        break
      }
      case 'OrderCancelled':
        this.orders.cancelled += 1
        if (this.pruneSides && e.itemId !== null) this.sideOf.delete(e.itemId)
        break
      case 'OrderExpired':
        this.orders.expired += 1
        if (this.pruneSides && e.itemId !== null) this.sideOf.delete(e.itemId)
        break
      case 'DcaCreated':
        this.dca.plans += 1
        if (u) u.dcaPlans += 1
        this.note({ kind: 'dca_created', owner: e.owner, txHash: e.txHash, time: e.blockTime, usdcUnits: null })
        break
      case 'DcaExecuted': {
        this.dca.runs += 1
        if (u) u.dcaRuns += 1
        const leg = big(e.args.amountIn)
        this.dcaVol += leg
        if (u) u.volume += leg
        if (big(e.args.keeperFee) > 0n) this.keeperOther += 1
        this.bump(e.blockTime, 'dca', leg)
        this.note({ kind: 'dca_run', owner: e.owner, txHash: e.txHash, time: e.blockTime, usdcUnits: leg.toString() })
        break
      }
      case 'DcaCancelled':
        this.dcaCancelled += 1
        break
      case 'DcaCompleted':
        this.dcaCompleted += 1
        break
    }
  }

  addSwap(s: SwapLite): void {
    if (s.blockTime > this.latest) this.latest = s.blockTime
    this.swapCount += 1
    const u = this.touch(s.owner, s.blockTime)
    if (u) u.swaps += 1
    if (s.sellToken && this.swapSellTokens.size < TOKEN_KEEP) this.swapSellTokens.add(s.sellToken)
    let leg: bigint | null = null
    if (s.sellToken.toLowerCase() === this.usdc) {
      leg = big(s.sellAmount)
      if (this.feeBps) this.feeEstimate += (leg * BigInt(this.feeBps)) / 10_000n
    } else if (s.buyToken.toLowerCase() === this.usdc) {
      leg = big(s.buyAmount)
      // Bought with the fee on the output: the stored amount is net, so the fee is net * bps / (1 - bps).
      if (this.feeBps) this.feeEstimate += (leg * BigInt(this.feeBps)) / BigInt(10_000 - this.feeBps)
    }
    // The fee is only taken in USDC. A swap with no USDC side pays no fee.
    if (this.feeBps && leg === null) this.feeNotValued += 1
    if (leg !== null) {
      this.swapsValued += 1
      this.swapVol += leg
      if (u) u.volume += leg
      this.bump(s.blockTime, 'swap', leg)
    }
    this.note({ kind: 'swap', owner: s.owner, txHash: s.txHash, time: s.blockTime, usdcUnits: leg === null ? null : leg.toString() })
  }

  /** The numbers as of `nowSec`. Cheap to call: it reads the running totals and sorts the wallets once. */
  result(opts: { nowSec: number; days: number; topUsers: number }): PlatformStats {
    // A chain clock a little ahead of this machine's must not push recent trades out of the window.
    const nowSec = Math.max(opts.nowSec, this.latest)
    const dayStart = nowSec - (nowSec % 86_400) - (opts.days - 1) * 86_400
    const days: DayPoint[] = []
    for (let i = 0; i < opts.days; i++) {
      const date = dayOf(dayStart + i * 86_400)
      const d = this.series.get(date) ?? { order: 0n, dca: 0n, swap: 0n, trades: 0 }
      days.push({ date, orderUnits: d.order.toString(), dcaUnits: d.dca.toString(), swapUnits: d.swap.toString(), totalUnits: (d.order + d.dca + d.swap).toString(), trades: d.trades })
    }
    const orders = { ...this.orders, byType: { ...this.orders.byType }, open: Math.max(0, this.orders.created - this.orders.filled - this.orders.cancelled - this.orders.expired) }
    const dca = { ...this.dca, active: Math.max(0, this.dca.plans - this.dcaCancelled - this.dcaCompleted) }
    const weekAgo = nowSec - 7 * 86_400
    const all = [...this.users.values()]
    let active7d = 0
    let new7d = 0
    for (const u of all) {
      if (u.lastSeen >= weekAgo) active7d += 1
      if (u.firstSeen >= weekAgo) new7d += 1
    }
    const topUsers = all
      .sort((a, b) => (a.volume === b.volume ? b.lastSeen - a.lastSeen : a.volume < b.volume ? 1 : -1))
      .slice(0, opts.topUsers)
      .map((u): UserStat => ({ address: u.address, orders: u.orders, filled: u.filled, dcaPlans: u.dcaPlans, dcaRuns: u.dcaRuns, swaps: u.swaps, volumeUnits: u.volume.toString(), firstSeen: u.firstSeen, lastSeen: u.lastSeen }))
    return {
      decimals: USDC_DECIMALS,
      users: { total: all.length, active7d, new7d },
      orders,
      dca,
      swaps: { count: this.swapCount, valued: this.swapsValued },
      volumeUnits: { total: (this.orderVol + this.dcaVol + this.swapVol).toString(), orders: this.orderVol.toString(), dca: this.dcaVol.toString(), swaps: this.swapVol.toString() },
      fees: {
        swapFeeBps: this.feeBps,
        swapFeeEstimateUnits: this.feeEstimate.toString(),
        swapsFeeNotValued: this.feeNotValued,
        keeperFeeUsdcUnits: this.keeperUsdc.toString(),
        keeperFeeOtherTokenCount: this.keeperOther,
        protocolFeeUsdcUnits: this.protocolUsdc.toString(),
        protocolFeeOtherTokenCount: this.protocolOther,
      },
      days,
      topUsers,
      recent: [...this.recent].sort((a, b) => b.time - a.time).slice(0, RECENT_KEEP),
    }
  }
}

/** All the events and swaps at once. The same numbers as feeding them to a PlatformAccumulator, whatever the order of the events. */
export function computePlatformStats(
  events: readonly EventLite[],
  swaps: readonly SwapLite[],
  opts: { usdc: string; feeBps: number | null; nowSec: number; days: number; topUsers: number },
): PlatformStats {
  const acc = new PlatformAccumulator({ usdc: opts.usdc, feeBps: opts.feeBps })
  // Which side each order is on decides which leg is USDC. Created events come before executions in time, not in row order.
  for (const e of events) acc.noteSide(e)
  for (const e of events) acc.addEvent(e)
  for (const s of swaps) acc.addSwap(s)
  return acc.result({ nowSec: opts.nowSec, days: opts.days, topUsers: opts.topUsers })
}

export type UserSort = 'volume' | 'recent' | 'newest' | 'orders' | 'swaps'
export const USER_SORTS: readonly UserSort[] = ['volume', 'recent', 'newest', 'orders', 'swaps']

const SORTERS: Record<UserSort, (a: UserStat, b: UserStat) => number> = {
  volume: (a, b) => (big(a.volumeUnits) === big(b.volumeUnits) ? b.lastSeen - a.lastSeen : big(a.volumeUnits) < big(b.volumeUnits) ? 1 : -1),
  recent: (a, b) => b.lastSeen - a.lastSeen,
  newest: (a, b) => b.firstSeen - a.firstSeen,
  orders: (a, b) => b.orders + b.dcaPlans - (a.orders + a.dcaPlans) || b.lastSeen - a.lastSeen,
  swaps: (a, b) => b.swaps - a.swaps || b.lastSeen - a.lastSeen,
}

/**
 * One page of the user list: filtered by part of an address, sorted, and cut on the server so the browser never holds the whole list.
 * A search made only of characters an address cannot contain finds nothing (it must not quietly mean "everyone").
 */
export function pageUserList<U extends UserStat & { kind?: string }>(
  users: readonly U[],
  counts: { total: number; active7d: number; new7d: number },
  query: { q?: string | null; sort?: string | null; page?: unknown; limit?: unknown; kind?: string | null },
) {
  const typed = (query.q ?? '').trim()
  const q = typed.toLowerCase().replace(/[^0-9a-fx]/g, '')
  const sort: UserSort = USER_SORTS.includes(query.sort as UserSort) ? (query.sort as UserSort) : 'volume'
  const kind = (query.kind ?? '').trim()
  const matching = typed === '' ? [...users] : q === '' ? [] : users.filter((u) => u.address.toLowerCase().includes(q))
  const filtered = kind === '' ? matching : matching.filter((u) => u.kind === kind)
  filtered.sort(SORTERS[sort])
  const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit)) || 20))
  const pages = Math.max(1, Math.ceil(filtered.length / limit))
  const page = Math.min(pages, Math.max(1, Math.floor(Number(query.page)) || 1))
  return { rows: filtered.slice((page - 1) * limit, page * limit), page, limit, total: filtered.length, pages, sort, usersTotal: counts.total, active7d: counts.active7d, new7d: counts.new7d }
}

/** The numbers of one wallet, worked out from only its own events and swaps with the same rules as the platform totals. */
export function computeUserStats(events: readonly EventLite[], swaps: readonly SwapLite[], owner: string, opts: { usdc: string; nowSec: number; days: number }) {
  const o = owner.toLowerCase()
  const mine = events.filter((e) => e.owner?.toLowerCase() === o)
  const theirs = swaps.filter((s) => s.owner.toLowerCase() === o)
  const stats = computePlatformStats(mine, theirs, { usdc: opts.usdc, feeBps: null, nowSec: opts.nowSec, days: opts.days, topUsers: 1 })
  return { profile: stats.topUsers[0] ?? null, stats }
}
