/**
 * The platform statistics, kept up to date in pieces (M2-1).
 *
 * The dashboard used to read every event and swap into memory on each refresh, and cut the read off at 200,000 rows, so a busy
 * platform silently showed only its oldest activity. This reads the history once, in pages, into a PlatformAccumulator (a handful of
 * numbers and one small record per wallet), and afterwards reads only the rows from the last couple of hours. Memory follows the
 * number of wallets and open orders, not the length of the history.
 *
 * Late rows: the indexer re-reads its newest blocks, so a row can appear a little after the ones around it. Each refresh therefore
 * starts a little before the newest time it has seen and skips what it already counted. A row that appears further back than that
 * is counted by the full rebuild, which runs in the background every few hours while the old numbers keep being served.
 */
import { PlatformAccumulator, type PlatformStats } from './platform-stats'
import type { Db } from './indexer/db'
import { platformEventsPage, platformSwapsPage, type EventCursor } from './indexer/queries'

export const FEED_PAGE = 5_000
/** How far before its newest row a refresh starts reading again, in seconds. */
export const FEED_OVERLAP_S = 7_200
/** After this long the whole history is read again in the background. */
export const FEED_REBUILD_MS = 6 * 3_600_000
/** Two refreshes closer than this share one read. */
export const FEED_MIN_GAP_MS = 3_000

export interface FeedOptions {
  db: Db
  chainId: number
  /** Only this contract's events count. Empty: every contract on the chain. */
  contract: string
  usdc: string
  page?: number
  overlapSec?: number
  rebuildMs?: number
  minGapMs?: number
  now?: () => number
}

export interface FeedStatus {
  /** When the numbers were last brought up to date (ms), 0 before the first read. */
  refreshedAt: number
  /** When the whole history was last read (ms). */
  builtAt: number
  /** How long the last full read took (ms). */
  buildMs: number
  events: number
  swaps: number
  users: number
  openOrders: number
  /** Rows kept only to avoid counting them twice: those from the last overlap window. Stays small however long the history is. */
  remembered: number
  lastError: string | null
}

interface State {
  acc: PlatformAccumulator
  feeBps: number | null
  seenEvents: Map<string, number>
  seenSwaps: Map<string, number>
  /** The newest block time read so far, per kind: the next incremental read starts a little before it. */
  maxEventTime: number
  maxSwapTime: number
  builtAt: number
  buildMs: number
}

/** After a failed full rebuild, wait this long before trying again, so a database that keeps timing out is not hammered. */
const REBUILD_RETRY_MS = 5 * 60_000

export class StatsFeed {
  private state: State | null = null
  private inflight: Promise<void> | null = null
  private rebuilding: Promise<void> | null = null
  private rebuildRetryAt = 0
  private lastError: string | null = null
  private refreshedAt = 0
  private readonly page: number
  private readonly overlap: number
  private readonly rebuildMs: number
  private readonly minGap: number
  private readonly now: () => number

  constructor(private readonly o: FeedOptions) {
    this.page = Math.max(1, o.page ?? FEED_PAGE)
    this.overlap = Math.max(0, o.overlapSec ?? FEED_OVERLAP_S)
    this.rebuildMs = Math.max(0, o.rebuildMs ?? FEED_REBUILD_MS)
    this.minGap = Math.max(0, o.minGapMs ?? FEED_MIN_GAP_MS)
    this.now = o.now ?? Date.now
  }

  /**
   * Brings the numbers up to date. Runs one read at a time: callers that arrive meanwhile wait for it. The first call reads the
   * whole history and rejects if that fails; later calls that fail keep the numbers they have and record the reason in status().
   * A different swap fee rate needs a new total (the fee estimate is added up per swap), so it reads the history again and waits for it.
   * When the history is due to be read again in full, that happens beside the running numbers and does not hold the caller up.
   */
  refresh(feeBps: number | null): Promise<void> {
    const s = this.state
    const same = s !== null && s.feeBps === feeBps
    if (same && !this.rebuilding && this.rebuildMs > 0 && this.now() >= Math.max(s.builtAt + this.rebuildMs, this.rebuildRetryAt)) {
      this.rebuilding = this.build(feeBps).then(
        (next) => {
          this.state = next
        },
        (e) => {
          this.lastError = e instanceof Error ? e.message : String(e)
          this.rebuildRetryAt = this.now() + REBUILD_RETRY_MS
        },
      ).finally(() => {
        this.rebuilding = null
      })
    }
    if (this.inflight) return this.inflight
    if (same && this.now() - this.refreshedAt < this.minGap) return Promise.resolve()
    const run = (same ? this.increment(s) : this.first(feeBps)).finally(() => {
      this.inflight = null
    })
    this.inflight = run
    return run
  }

  private async first(feeBps: number | null): Promise<void> {
    this.state = await this.build(feeBps)
    this.lastError = null
    this.refreshedAt = this.now()
  }

  private async increment(s: State): Promise<void> {
    try {
      await this.read(s, Math.max(0, s.maxEventTime - this.overlap), Math.max(0, s.maxSwapTime - this.overlap))
      this.lastError = null
      this.refreshedAt = this.now()
    } catch (e) {
      // The numbers read so far stay right, and the next call starts again from the same place.
      this.lastError = e instanceof Error ? e.message : String(e)
    }
  }

  private async build(feeBps: number | null): Promise<State> {
    const t0 = this.now()
    const next: State = {
      acc: new PlatformAccumulator({ usdc: this.o.usdc, feeBps, pruneSides: true }),
      feeBps,
      seenEvents: new Map(),
      seenSwaps: new Map(),
      maxEventTime: 0,
      maxSwapTime: 0,
      builtAt: 0,
      buildMs: 0,
    }
    await this.read(next, 0, 0)
    next.builtAt = this.now()
    next.buildMs = next.builtAt - t0
    return next
  }

  /** Reads every row from the given times on into `s`, a page at a time, skipping rows `s` has counted already. */
  private async read(s: State, eventsSince: number, swapsSince: number): Promise<void> {
    let after: EventCursor | null = null
    for (;;) {
      const rows = await platformEventsPage(this.o.db, { chainId: this.o.chainId, contract: this.o.contract, sinceTime: eventsSince, after, limit: this.page })
      for (const r of rows) {
        const key = `${r.txHash}:${r.logIndex}`
        if (!s.seenEvents.has(key)) {
          s.seenEvents.set(key, r.blockTime)
          s.acc.addEvent({ name: r.name, owner: r.owner, itemId: r.itemId, blockTime: r.blockTime, txHash: r.txHash, args: r.args })
        }
        if (r.blockTime > s.maxEventTime) s.maxEventTime = r.blockTime
      }
      forget(s.seenEvents, s.maxEventTime - this.overlap)
      const last = rows[rows.length - 1]
      if (last) after = { time: last.blockTime, block: last.blockNumber, log: last.logIndex }
      if (rows.length < this.page) break
    }
    let swapAfter: { time: number; txHash: string; owner: string } | null = null
    for (;;) {
      const rows = await platformSwapsPage(this.o.db, { chainId: this.o.chainId, sinceTime: swapsSince, after: swapAfter, limit: this.page })
      for (const r of rows) {
        // One bundle transaction can hold a swap for each of several wallets.
        const key = `${r.txHash}:${r.owner}`
        if (!s.seenSwaps.has(key)) {
          s.seenSwaps.set(key, r.blockTime)
          s.acc.addSwap(r)
        }
        if (r.blockTime > s.maxSwapTime) s.maxSwapTime = r.blockTime
      }
      forget(s.seenSwaps, s.maxSwapTime - this.overlap)
      const last = rows[rows.length - 1]
      if (last) swapAfter = { time: last.blockTime, txHash: last.txHash, owner: last.owner }
      if (rows.length < this.page) break
    }
  }

  /** The numbers as of now. Throws before the first refresh has finished. */
  stats(opts: { nowSec: number; days: number; topUsers: number }): PlatformStats {
    if (!this.state) throw new Error('The statistics have not been read yet.')
    return this.state.acc.result(opts)
  }

  /** Every trading address with the time of its last activity. Empty before the first refresh. */
  walletActivity(): Map<string, number> {
    return this.state?.acc.walletActivity() ?? new Map()
  }

  /** Tokens seen as the sold side of a swap or as a protocol fee token, for the fee wallet's balance check. */
  tokens(): { swapSell: string[]; fee: string[] } {
    if (!this.state) return { swapSell: [], fee: [] }
    return { swapSell: [...this.state.acc.swapSellTokens], fee: [...this.state.acc.feeTokens] }
  }

  status(): FeedStatus {
    const s = this.state
    const size = s?.acc.size ?? { events: 0, swaps: 0, users: 0, openOrders: 0 }
    return { refreshedAt: this.refreshedAt, builtAt: s?.builtAt ?? 0, buildMs: s?.buildMs ?? 0, events: size.events, swaps: size.swaps, users: size.users, openOrders: size.openOrders, remembered: (s?.seenEvents.size ?? 0) + (s?.seenSwaps.size ?? 0), lastError: this.lastError }
  }

  /** Resolves when no read is running, including a background rebuild. For tests and for a clean shutdown. */
  async settled(): Promise<void> {
    await Promise.allSettled([this.inflight, this.rebuilding])
  }
}

/** What is older than the overlap can never be read again, so it no longer needs remembering. */
function forget(seen: Map<string, number>, floor: number): void {
  for (const [k, t] of seen) if (t < floor) seen.delete(k)
}
