/**
 * The keeper's saved state: what a new leader needs to carry on instead of reading every order id ever created.
 *
 * The keeper finds work by reading `getOrder` for each id from 1 up to `nextOrderId` and keeping the open ones. On a
 * busy contract that is one multicall per 100 orders ever created, paid again by every restart and every standby that
 * takes over. The leader now saves two cursors and the open ids to Redis; a keeper that starts reads them back and
 * only reads the ids created since.
 *
 * Why this is safe:
 *   - An order or plan never goes back to open once it has left that state, so "the ids below the cursor that were open
 *     at some earlier moment" is a superset of "open now". Any saved copy is valid, however old: it only costs more
 *     catch-up. Stale ids are dropped on the first refresh.
 *   - The copy is only written when every id below the cursor has been read (the cursor moves after the read, and an
 *     id whose read failed is saved as open).
 *   - A copy is used only when it names this chain, this contract and this shard; anything unreadable is ignored and the
 *     keeper reads the whole history, as before.
 *   - The saved copy is not trusted for good. After a restore the keeper re-reads the whole history in small steps behind
 *     its normal work (`takeSweepSpan`), so a copy that missed an order costs at most one sweep.
 */
import { getJson, rkey, setJson } from './redis'
import { inShard } from './scale'
import type { NetKey } from './networks'

/** More ids than this in one set is not saved (a pathological contract), and the keeper reads the history as before. */
export const MAX_STATE_IDS = 200_000
/** The saved copy is kept this long. A keeper that is down longer than this reads the whole history. */
const STATE_TTL_MS = 30 * 24 * 3_600_000
/** An unchanged copy is written again at least this often, so it does not expire while nothing happens. */
const REFRESH_MS = 6 * 3_600_000

export interface KeeperSnapshot {
  v: 1
  chainId: number
  address: string
  shard: { index: number; count: number }
  /** First id that has not been read yet, as a decimal string (JSON has no bigint). */
  orderCursor: string
  dcaCursor: string
  /** Ids that are open or whose read failed. */
  orders: string[]
  dcas: string[]
  savedAt: number
}

/** The parts of the keeper context the saved state covers. */
export interface StateCtx {
  chainId: number
  address: string
  shard: { index: number; count: number }
  orderCursor: bigint
  dcaCursor: bigint
  openOrders: Set<bigint>
  openDcas: Set<bigint>
  retryOrders: Set<bigint>
  retryDcas: Set<bigint>
  sweep?: Sweep
}

/** Where the copy lives. Failures are the caller's to swallow: the keeper works without it. */
export interface SnapshotStore {
  get: () => Promise<unknown>
  set: (value: KeeperSnapshot) => Promise<void>
}

export function redisSnapshotStore(net: NetKey, shard: { index: number; count: number }): SnapshotStore {
  const key = rkey('keeper-state', net, `${shard.index}of${shard.count}`)
  return {
    get: () => getJson<unknown>(key),
    set: (value) => setJson(key, value, STATE_TTL_MS),
  }
}

// ---------------------------------------------------------------- write

/** The copy of the state, or null when there is nothing worth saving yet or too much to save. */
export function takeSnapshot(ctx: StateCtx, now: number): KeeperSnapshot | null {
  // Nothing has been read yet: saving this would replace a good copy with an empty one.
  if (ctx.orderCursor <= 1n && ctx.dcaCursor <= 1n) return null
  const orders = new Set<bigint>([...ctx.openOrders, ...ctx.retryOrders])
  const dcas = new Set<bigint>([...ctx.openDcas, ...ctx.retryDcas])
  if (orders.size > MAX_STATE_IDS || dcas.size > MAX_STATE_IDS) return null
  const sorted = (s: Set<bigint>) => [...s].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map(String)
  return {
    v: 1,
    chainId: ctx.chainId,
    address: ctx.address.toLowerCase(),
    shard: { index: ctx.shard.index, count: ctx.shard.count },
    orderCursor: String(ctx.orderCursor),
    dcaCursor: String(ctx.dcaCursor),
    orders: sorted(orders),
    dcas: sorted(dcas),
    savedAt: now,
  }
}

/** Writes the copy now and then: at most once per `everyMs`, and an unchanged copy only every few hours. One write at a time. */
export class SnapshotSaver {
  private lastAt = 0
  private lastBody = ''
  private lastWrite = 0
  private busy = false

  constructor(
    private readonly store: SnapshotStore,
    private readonly everyMs: number,
  ) {}

  /** `force` skips the pause between writes (a clean stop). Returns true when something was written. */
  async save(ctx: StateCtx, now: number, force = false): Promise<boolean> {
    if (this.busy || (!force && now - this.lastAt < this.everyMs)) return false
    const snap = takeSnapshot(ctx, now)
    if (!snap) return false
    this.lastAt = now
    const body = JSON.stringify({ ...snap, savedAt: 0 })
    if (body === this.lastBody && now - this.lastWrite < REFRESH_MS) return false
    this.busy = true
    try {
      await this.store.set(snap)
      this.lastBody = body
      this.lastWrite = now
      return true
    } finally {
      this.busy = false
    }
  }
}

// ---------------------------------------------------------------- read

const ID = /^[1-9][0-9]{0,29}$/

function ids(raw: unknown, below: bigint, shard: { index: number; count: number }): bigint[] | null {
  if (!Array.isArray(raw) || raw.length > MAX_STATE_IDS) return null
  const out = new Set<bigint>()
  for (const x of raw) {
    if (typeof x !== 'string' || !ID.test(x)) return null
    const id = BigInt(x)
    // An id at or past the cursor, or from another shard, means the copy is not ours.
    if (id >= below || !inShard(id, shard.index, shard.count)) return null
    out.add(id)
  }
  return [...out]
}

export interface RestoredState {
  orderCursor: bigint
  dcaCursor: bigint
  orders: bigint[]
  dcas: bigint[]
  savedAt: number
}

/** Checks a saved copy against this keeper. Null for anything that is not a clean copy of this chain, contract and shard. */
export function parseSnapshot(raw: unknown, ctx: Pick<StateCtx, 'chainId' | 'address' | 'shard'>): RestoredState | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Record<string, unknown>
  if (s.v !== 1 || s.chainId !== ctx.chainId) return null
  if (typeof s.address !== 'string' || s.address.toLowerCase() !== ctx.address.toLowerCase()) return null
  const shard = s.shard as { index?: unknown; count?: unknown } | undefined
  if (!shard || shard.index !== ctx.shard.index || shard.count !== ctx.shard.count) return null
  if (typeof s.orderCursor !== 'string' || typeof s.dcaCursor !== 'string' || !ID.test(s.orderCursor) || !ID.test(s.dcaCursor)) return null
  const orderCursor = BigInt(s.orderCursor)
  const dcaCursor = BigInt(s.dcaCursor)
  const orders = ids(s.orders, orderCursor, ctx.shard)
  const dcas = ids(s.dcas, dcaCursor, ctx.shard)
  if (!orders || !dcas) return null
  return { orderCursor, dcaCursor, orders, dcas, savedAt: typeof s.savedAt === 'number' && Number.isFinite(s.savedAt) ? s.savedAt : 0 }
}

export type RestoreResult = { restored: false; why: string } | { restored: true; orders: number; dcas: number; orderCursor: bigint; dcaCursor: bigint; ageMs: number }

/**
 * Loads the saved copy into a keeper that has read nothing yet and starts the history check. A keeper that already
 * read something, a missing copy, a copy of something else and a store that fails all leave it as it was.
 */
export async function restoreState(ctx: StateCtx, store: SnapshotStore, now: number, sweepPerTick: number): Promise<RestoreResult> {
  if (ctx.orderCursor !== 1n || ctx.dcaCursor !== 1n || ctx.openOrders.size > 0 || ctx.openDcas.size > 0) return { restored: false, why: 'already running' }
  let raw: unknown
  try {
    raw = await store.get()
  } catch {
    return { restored: false, why: 'the store did not answer' }
  }
  if (raw === null || raw === undefined) return { restored: false, why: 'no saved state' }
  const s = parseSnapshot(raw, ctx)
  if (!s) return { restored: false, why: 'the saved state is not for this contract and shard, or is damaged' }
  ctx.orderCursor = s.orderCursor
  ctx.dcaCursor = s.dcaCursor
  for (const id of s.orders) ctx.openOrders.add(id)
  for (const id of s.dcas) ctx.openDcas.add(id)
  ctx.sweep = newSweep(s.orderCursor, s.dcaCursor, sweepPerTick)
  return { restored: true, orders: s.orders.length, dcas: s.dcas.length, orderCursor: s.orderCursor, dcaCursor: s.dcaCursor, ageMs: Math.max(0, now - s.savedAt) }
}

// ---------------------------------------------------------------- history check (sweep)

/** The re-read of ids 1 up to the cursor the saved copy started from, a few reads per tick. */
export interface Sweep {
  order: bigint
  orderEnd: bigint
  dca: bigint
  dcaEnd: bigint
  /** Reads per tick: how many multicalls of ids each kind may use in one tick. 0 turns the check off. */
  perTick: number
  /** Open ids the check found that the saved copy did not have. */
  missed: number
  /** Ids read so far, for the status line. */
  read: number
}

export function newSweep(orderEnd: bigint, dcaEnd: bigint, perTick: number): Sweep | undefined {
  if (perTick <= 0) return undefined
  return { order: 1n, orderEnd, dca: 1n, dcaEnd, perTick, missed: 0, read: 0 }
}

/** The next ids of the sweep for one kind: up to `count` ids of this shard from `from`, and where the sweep stands after them. */
export function takeSweepSpan(from: bigint, end: bigint, shard: { index: number; count: number }, count: number): { ids: bigint[]; next: bigint } {
  const out: bigint[] = []
  let id = from
  while (id < end && out.length < count) {
    if (inShard(id, shard.index, shard.count)) out.push(id)
    id++
  }
  return { ids: out, next: id }
}

export const sweepDone = (s: Sweep): boolean => s.order >= s.orderEnd && s.dca >= s.dcaEnd
