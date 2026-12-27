/**
 * The chain tape: every swap on Arc, read from free public RPCs and kept in memory as candles and recent trades per pool.
 *
 * The free market APIs answer only a few calls a minute, so many visitors at once were left waiting. The chain is read once
 * per process whatever the number of visitors, and holds what those APIs sell: price, volume, trade counts and candles.
 * Nothing is invented: a pool with no swap in the window has nothing here and the APIs answer instead.
 *
 * History is read backwards from the newest block (the last day is there in seconds, the week in about a minute), then new
 * blocks are read every few seconds. Arc is final at once (no reorgs).
 */

/** Uniswap v3 style Swap (Uniswap v3, Aerodrome Slipstream): the pool emits it; amounts are what the pool gained. */
export const V3_SWAP_TOPIC = '0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67'
/** Uniswap v4 Swap: one PoolManager emits it for every pool (the id is a topic); amounts are what the swapper gained. */
export const V4_SWAP_TOPIC = '0x40e9cecb9f5f1f1c5b9c97dec2917b7ee92e57ba5563708daca94dd84ad7112f'
export const V4_POOL_MANAGER = '0x8366a39cc670b4001a1121b8f6a443a643e40951'
/** Uniswap v2 style pairs: Swap carries the amounts in and out, Sync (just before it) the reserves after the trade. */
export const V2_SWAP_TOPIC = '0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822'
export const V2_SYNC_TOPIC = '0x1c411e9a96e071241c2f21f7726b17ae89e3cab4c78be50e062b03a9fffbbad1'

/** The public Arc endpoints, used when RPC_URL_Arc is not set. One refuses long log ranges; the pool moves on to the next. */
export const PUBLIC_ARC_RPCS = [
  'https://rpc.mainnet.arc.io',
  'https://rpc.blockdaemon.mainnet.arc.io',
  'https://rpc.quicknode.mainnet.arc.io',
  'https://rpc.drpc.mainnet.arc.io',
]

/** One-minute bars are kept for the short charts, one-hour bars for the week. */
export const MINUTE_KEEP_S = 4 * 86_400
export const HOUR_KEEP_S = 7 * 86_400
const SECONDS_PER_BLOCK = 0.5
/** Arc's public RPC refuses log ranges over 10,000 blocks. */
const CHUNK_BLOCKS = 9_999
/** Re-read on every look for new blocks, in case an RPC node answered a little behind. */
const OVERLAP_BLOCKS = 20
const TRADES_KEPT = 60
const MAX_POOLS = 5_000
const POLL_MS = 3_000
const CHUNK_PAUSE_MS = 150
/** No successful read for this long: the figures are no longer "live" and the APIs answer. */
const STALE_MS = 60_000
const TRIM_MS = 5 * 60_000
const TOO_BIG = /too many results|more than \d+ results|response size|block range|range is too (large|wide)|query timeout/i

export interface RawLog {
  address?: string
  topics?: string[]
  data?: string
  blockNumber?: string
  blockTimestamp?: string
  logIndex?: string
  transactionHash?: string
}

export interface Swap {
  /** Lower case: the pool contract (v3) or the 32-byte pool id (v4). */
  pool: string
  block: number
  time: number
  /** Block and log position in one number: the order the trades happened in. */
  order: number
  /** token1 units per token0 unit after the trade (from sqrtPriceX96), without decimals. */
  ratio: number
  amount0: number
  amount1: number
  /** The trader received token0 (a buy of token0). */
  tookToken0: boolean
  tx: string
}

export interface Bar {
  time: number
  first: number
  last: number
  high: number
  low: number
  volume0: number
  volume1: number
  trades: number
  /** Trades in which the trader received token0. */
  took0: number
  firstOrder: number
  lastOrder: number
}

const WORD = 64
const signed = (hex: string): bigint => {
  const v = BigInt(`0x${hex}`)
  return v >= 1n << 255n ? v - (1n << 256n) : v
}

const word = (data: string, i: number): bigint => BigInt(`0x${data.slice(WORD * i, WORD * (i + 1))}`)

/** Where a v2 pair's Sync sits, so the Swap after it can find it. */
const slot = (pool: string, block: number, index: number) => `${pool}:${block}:${index}`

/** The token1-per-token0 ratio a v2 Sync leaves behind, keyed by where it sits. */
export function syncRatios(logs: RawLog[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const log of logs) {
    if (log.topics?.[0]?.toLowerCase() !== V2_SYNC_TOPIC) continue
    const data = log.data?.slice(2) ?? ''
    if (data.length < WORD * 2) continue
    const ratio = Number(word(data, 1)) / Number(word(data, 0))
    if (ratio > 0 && Number.isFinite(ratio)) out.set(slot(log.address?.toLowerCase() ?? '', Number(log.blockNumber), Number(log.logIndex)), ratio)
  }
  return out
}

/** One swap from a log, or null for anything else. `timeOf` estimates a block's time when the RPC does not give it. */
export function parseSwapLog(log: RawLog, timeOf: (block: number) => number, reserves?: Map<string, number>): Swap | null {
  const topic = log.topics?.[0]?.toLowerCase()
  const v4 = topic === V4_SWAP_TOPIC
  const v2 = topic === V2_SWAP_TOPIC
  if (!v4 && !v2 && topic !== V3_SWAP_TOPIC) return null
  // v4 events count only from the real PoolManager: any contract can emit one with a pool's id.
  if (v4 && log.address?.toLowerCase() !== V4_POOL_MANAGER) return null
  const pool = (v4 ? log.topics?.[1] : log.address)?.toLowerCase()
  const data = log.data?.slice(2) ?? ''
  const block = Number(log.blockNumber)
  const index = Number(log.logIndex)
  if (!pool || data.length < WORD * (v2 ? 4 : 3) || !Number.isSafeInteger(block) || !Number.isSafeInteger(index)) return null
  let amount0: bigint
  let amount1: bigint
  let ratio: number
  let tookToken0: boolean
  if (v2) {
    // amount0In, amount1In, amount0Out, amount1Out: what the pair gained, as for v3.
    amount0 = word(data, 0) - word(data, 2)
    amount1 = word(data, 1) - word(data, 3)
    tookToken0 = amount0 < 0n
    // The reserves after the trade give the price; without them, the price this trade paid.
    ratio = reserves?.get(slot(pool, block, index - 1)) ?? Math.abs(Number(amount1) / Number(amount0))
  } else {
    amount0 = signed(data.slice(0, WORD))
    amount1 = signed(data.slice(WORD, WORD * 2))
    tookToken0 = v4 ? amount0 > 0n : amount0 < 0n
    const root = Number(word(data, 2)) / 2 ** 96
    ratio = root * root
  }
  if (!(ratio > 0) || !Number.isFinite(ratio)) return null
  const stamp = Number(log.blockTimestamp)
  return {
    pool,
    block,
    time: stamp > 0 ? stamp : Math.floor(timeOf(block)),
    order: block * 100_000 + index,
    ratio,
    amount0: Math.abs(Number(amount0)),
    amount1: Math.abs(Number(amount1)),
    tookToken0,
    tx: log.transactionHash ?? '',
  }
}

/** Adds a swap to its bar, in any arrival order. True when it opened a new bar. */
export function addToBar(bars: Map<number, Bar>, size: number, s: Swap): boolean {
  const time = s.time - (s.time % size)
  const b = bars.get(time)
  if (!b) {
    bars.set(time, { time, first: s.ratio, last: s.ratio, high: s.ratio, low: s.ratio, volume0: s.amount0, volume1: s.amount1, trades: 1, took0: s.tookToken0 ? 1 : 0, firstOrder: s.order, lastOrder: s.order })
    return true
  }
  if (s.order < b.firstOrder) {
    b.first = s.ratio
    b.firstOrder = s.order
  }
  if (s.order > b.lastOrder) {
    b.last = s.ratio
    b.lastOrder = s.order
  }
  b.high = Math.max(b.high, s.ratio)
  b.low = Math.min(b.low, s.ratio)
  b.volume0 += s.amount0
  b.volume1 += s.amount1
  b.trades += 1
  if (s.tookToken0) b.took0 += 1
  return false
}

/** Keeps the newest `max` trades, oldest first. */
export function keepTrade(list: Swap[], s: Swap, max = TRADES_KEPT): void {
  if (list.length >= max && s.order < list[0].order) return
  let i = list.length
  while (i > 0 && list[i - 1].order > s.order) i--
  list.splice(i, 0, s)
  if (list.length > max) list.shift()
}

interface PoolTape {
  m1: Map<number, Bar>
  h1: Map<number, Bar>
  /** Sorted views of the two maps, built again only when a bar is added or dropped. */
  sorted: { m1?: Bar[]; h1?: Bar[] }
  trades: Swap[]
}

export interface TapeOptions {
  request: (args: { method: string; params?: unknown }) => Promise<unknown>
  now?: () => number
  /** How far back to read, in seconds. */
  historySec?: number
  pollMs?: number
  chunkBlocks?: number
  /** How many pieces of history are asked for at once. */
  parallel?: number
}

export interface TapeStatus {
  head: number
  /** Unix seconds from which the tape holds every swap, or null before the first read. */
  coveredFrom: number | null
  pools: number
  live: boolean
  complete: boolean
  errors: number
  lastError: string | null
}

export class SwapTape {
  private readonly pools = new Map<string, PoolTape>()
  private readonly request: TapeOptions['request']
  private readonly now: () => number
  private readonly historySec: number
  private readonly pollMs: number
  private readonly chunk: number
  private readonly parallel: number
  private head = 0
  private headTime = 0
  /** Every block from here to the head has been read (history is read backwards). */
  private lowest = 0
  private coveredFromSec: number | null = null
  /** Log positions near the head already counted, so the overlap is not counted twice. */
  private readonly seen = new Set<number>()
  private lastOkAt = 0
  private polledAt = 0
  private trimmedAt = 0
  private errors = 0
  private failures = 0
  private lastError: string | null = null
  private running = false
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(opts: TapeOptions) {
    this.request = opts.request
    this.now = opts.now ?? (() => Date.now())
    this.historySec = opts.historySec ?? HOUR_KEEP_S
    this.pollMs = opts.pollMs ?? POLL_MS
    this.chunk = opts.chunkBlocks ?? CHUNK_BLOCKS
    this.parallel = Math.max(1, opts.parallel ?? 3)
  }

  /** Starts reading; later calls do nothing. */
  start(): void {
    if (this.running) return
    this.running = true
    void this.loop()
  }

  stop(): void {
    this.running = false
    clearTimeout(this.timer)
  }

  /** One turn: new blocks when due, then one piece of history while there is any left. */
  async step(): Promise<void> {
    if (this.now() - this.polledAt >= this.pollMs) await this.poll()
    if (this.head > 0 && !this.complete()) await this.backfill()
    if (this.now() - this.trimmedAt >= TRIM_MS) this.trim()
  }

  /** Whether every swap of the last `seconds` is in, and the tape is still being kept up to date. */
  covers(seconds: number): boolean {
    return this.coveredFromSec !== null && this.live() && this.coveredFromSec <= this.now() / 1000 - seconds
  }

  live(): boolean {
    return this.lastOkAt > 0 && this.now() - this.lastOkAt < STALE_MS
  }

  coveredFrom(): number | null {
    return this.coveredFromSec
  }

  /** Bars of 60 s or 3600 s, oldest first, in the pool's raw token1-per-token0 terms. */
  bars(pool: string, size: 60 | 3600): readonly Bar[] {
    const p = this.pools.get(pool.toLowerCase())
    if (!p) return []
    const key = size === 60 ? 'm1' : 'h1'
    return (p.sorted[key] ??= [...p[key].values()].sort((a, b) => a.time - b.time))
  }

  /** Newest first. */
  trades(pool: string, limit = TRADES_KEPT): Swap[] {
    return this.pools.get(pool.toLowerCase())?.trades.slice(-limit).reverse() ?? []
  }

  latest(pool: string): Swap | null {
    const list = this.pools.get(pool.toLowerCase())?.trades
    return list?.[list.length - 1] ?? null
  }

  status(): TapeStatus {
    return { head: this.head, coveredFrom: this.coveredFromSec, pools: this.pools.size, live: this.live(), complete: this.head > 0 && this.complete(), errors: this.errors, lastError: this.lastError }
  }

  private complete(): boolean {
    return this.lowest <= 0 || (this.coveredFromSec !== null && this.coveredFromSec <= this.headTime - this.historySec)
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let wait = this.pollMs
      try {
        await this.step()
        this.failures = 0
        if (this.head > 0 && !this.complete()) wait = CHUNK_PAUSE_MS
      } catch (e) {
        this.errors += 1
        this.failures += 1
        this.lastError = e instanceof Error ? e.message.replace(/https?:\/\/\S+/g, '[url]').slice(0, 160) : 'failed'
        if (this.failures === 1 || this.failures % 20 === 0) console.warn(`[market] the chain could not be read (${this.failures} in a row): ${this.lastError}`)
        wait = Math.min(60_000, 1_000 * 2 ** Math.min(6, this.failures))
      }
      await new Promise<void>((resolve) => {
        this.timer = setTimeout(resolve, wait)
        this.timer.unref?.()
      })
    }
  }

  private async poll(): Promise<void> {
    const latest = (await this.request({ method: 'eth_getBlockByNumber', params: ['latest', false] })) as { number?: string; timestamp?: string } | null
    const number = Number(latest?.number)
    const time = Number(latest?.timestamp)
    if (!(number > 0) || !(time > 0)) throw new Error('the RPC did not return the latest block')
    this.polledAt = this.now()
    if (this.head === 0) {
      // Nothing is read yet: history is read backwards from here, new blocks forwards.
      this.head = number
      this.headTime = time
      this.lowest = number + 1
    } else if (number > this.head) {
      const from = Math.max(this.lowest, this.head - OVERLAP_BLOCKS + 1)
      const to = Math.min(number, from + this.chunk - 1)
      const logs = await this.logs(from, to)
      this.head = to
      this.headTime = time - (number - to) * SECONDS_PER_BLOCK
      this.ingest(logs)
    }
    this.lastOkAt = this.now()
  }

  /** The next pieces of history, a few at once (busy days are megabytes each), taken in from the newest down. */
  private async backfill(): Promise<void> {
    const ranges: [number, number][] = []
    for (let to = this.lowest - 1; to >= 0 && ranges.length < this.parallel; ) {
      const from = Math.max(0, to - this.chunk + 1)
      ranges.push([from, to])
      to = from - 1
    }
    const answers = await Promise.allSettled(ranges.map(([from, to]) => this.logs(from, to)))
    for (const [i, [from, to]] of ranges.entries()) {
      const answer = answers[i]
      // What was read is kept; a piece that failed, and everything older than it, is asked for again next turn.
      if (answer.status === 'rejected') {
        if (i === 0) throw answer.reason
        break
      }
      const logs = answer.value
      this.ingest(logs)
      this.lowest = from
      // The time of the oldest block read: from the nearest log in it, or counted back from what was covered before.
      const first = logs[0]
      const stamp = Number(first?.blockTimestamp)
      this.coveredFromSec = stamp > 0 ? stamp - (Number(first.blockNumber) - from) * SECONDS_PER_BLOCK : (this.coveredFromSec ?? this.headTime) - (to - from + 1) * SECONDS_PER_BLOCK
    }
    this.lastOkAt = this.now()
  }

  private async logs(from: number, to: number): Promise<RawLog[]> {
    try {
      const out = await this.request({ method: 'eth_getLogs', params: [{ fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}`, topics: [[V3_SWAP_TOPIC, V4_SWAP_TOPIC, V2_SWAP_TOPIC, V2_SYNC_TOPIC]] }] })
      if (!Array.isArray(out)) throw new Error('the RPC did not return a list of logs')
      return out as RawLog[]
    } catch (e) {
      // Too much for one answer: ask for half at a time.
      if (to > from && TOO_BIG.test(e instanceof Error ? e.message : '')) {
        const mid = Math.floor((from + to) / 2)
        return [...(await this.logs(from, mid)), ...(await this.logs(mid + 1, to))]
      }
      throw e
    }
  }

  private ingest(logs: RawLog[]): void {
    const timeOf = (block: number) => this.headTime - (this.head - block) * SECONDS_PER_BLOCK
    const recent = (this.head - OVERLAP_BLOCKS * 2) * 100_000
    const reserves = syncRatios(logs)
    for (const log of logs) {
      const s = parseSwapLog(log, timeOf, reserves)
      if (!s) continue
      if (s.order > recent) {
        if (this.seen.has(s.order)) continue
        this.seen.add(s.order)
      }
      this.add(s)
    }
    for (const order of this.seen) if (order <= recent) this.seen.delete(order)
  }

  private add(s: Swap): void {
    let p = this.pools.get(s.pool)
    if (!p) {
      if (this.pools.size >= MAX_POOLS) this.dropQuietest()
      p = { m1: new Map(), h1: new Map(), sorted: {}, trades: [] }
      this.pools.set(s.pool, p)
    }
    const nowSec = this.now() / 1000
    if (s.time >= nowSec - MINUTE_KEEP_S && addToBar(p.m1, 60, s)) p.sorted.m1 = undefined
    if (s.time >= nowSec - HOUR_KEEP_S && addToBar(p.h1, 3600, s)) p.sorted.h1 = undefined
    keepTrade(p.trades, s)
  }

  private dropQuietest(): void {
    let id: string | undefined
    let oldest = Number.POSITIVE_INFINITY
    for (const [key, p] of this.pools) {
      const at = p.trades[p.trades.length - 1]?.order ?? 0
      if (at < oldest) {
        oldest = at
        id = key
      }
    }
    if (id !== undefined) this.pools.delete(id)
  }

  private trim(): void {
    this.trimmedAt = this.now()
    const nowSec = this.now() / 1000
    for (const [id, p] of this.pools) {
      if (dropBefore(p.m1, nowSec - MINUTE_KEEP_S)) p.sorted.m1 = undefined
      if (dropBefore(p.h1, nowSec - HOUR_KEEP_S)) p.sorted.h1 = undefined
      if (p.h1.size === 0) this.pools.delete(id)
    }
  }
}

/** Removes the bars that start before `time`; true when there were any. */
function dropBefore(bars: Map<number, Bar>, time: number): boolean {
  let dropped = false
  for (const start of bars.keys()) if (start < time) dropped = bars.delete(start) || dropped
  return dropped
}
