/**
 * Event indexer for ArcTradeOrders. Reads contract logs in block ranges from a stored cursor and
 * writes them idempotently, so a crash, a restart or a re-scan never duplicates rows. Arc has
 * deterministic finality, so there is no reorg handling; if you point this at a chain that can reorg,
 * re-scan a trailing window by lowering the cursor.
 *
 * One thing can still lose events without any reorg: the head and the logs may come from different nodes (the RPC pool
 * fails over request by request). When a node that is a few blocks behind answers `eth_getLogs` for a range that reaches
 * past its own head, it may return what it has, or nothing, and no error. The cursor then moves past blocks whose logs were
 * never seen. So every pass reads again the last `rescanBlocks` blocks before the cursor; the inserts are idempotent, and
 * an event that turns up there is counted in `late` so the lag is visible.
 */
import type { Address, Hex } from 'viem'
import { getMeta, setMeta, type Db } from './db'

export interface ChainReader {
  getBlockNumber(): Promise<bigint>
  getLogs(args: { address: Address; fromBlock: bigint; toBlock: bigint }): Promise<RawLog[]>
  getBlockTime(blockNumber: bigint): Promise<number>
}

export interface RawLog {
  eventName: string
  args: Record<string, unknown>
  blockNumber: bigint
  logIndex: number
  transactionHash: Hex
}

export interface IndexerConfig {
  db: Db
  reader: ChainReader
  chainId: number
  contract: Address
  /** First block to scan when no cursor exists yet. */
  startBlock: bigint
  /** Initial blocks per getLogs call. Halves automatically when the RPC rejects a range. */
  batch?: number
  /** Called after the head is read and after each batch is stored, so a caller can tell a long catch-up from a stuck one. */
  onProgress?: () => void
  /** Blocks before the cursor that every pass reads again (default 0: none). Covers a node that answered from behind the head. */
  rescanBlocks?: number
}

/** The rescan size as a whole number of blocks: anything that is not a positive finite number means none. */
export function rescanWindow(n: number | undefined): bigint {
  return typeof n === 'number' && Number.isFinite(n) && n >= 1 ? BigInt(Math.floor(n)) : 0n
}

/** JSON with bigint as decimal strings. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
}

export function eventId(chainId: number, txHash: string, logIndex: number): string {
  return `${chainId}:${txHash.toLowerCase()}:${logIndex}`
}

const cursorKey = (chainId: number, contract: string) => `cursor:${chainId}:${contract.toLowerCase()}`

export async function getCursor(cfg: Pick<IndexerConfig, 'db' | 'chainId' | 'contract'>): Promise<bigint | null> {
  const v = await getMeta(cfg.db, cursorKey(cfg.chainId, cfg.contract))
  return v === null ? null : BigInt(v)
}

export interface IndexResult {
  /** The first block after the cursor, whether or not blocks before it were read again. */
  from: bigint
  to: bigint
  inserted: number
  head: bigint
  /** Events stored that sit at or before the old cursor: an earlier pass did not see them. Zero when nothing was missed. */
  late?: number
  /** The first block read again before the cursor, or null when the pass read none. */
  rescanFrom?: bigint | null
}

/** Stores the logs. Returns how many rows were new, and how many of those were at or before `lateAt` (a block an earlier pass had already passed). */
async function insertEvents(cfg: IndexerConfig, logs: RawLog[], lateAt: bigint | null): Promise<{ inserted: number; late: number }> {
  const times = new Map<bigint, number>()
  for (const l of logs) if (!times.has(l.blockNumber)) times.set(l.blockNumber, await cfg.reader.getBlockTime(l.blockNumber))
  let inserted = 0
  let late = 0
  for (const l of logs) {
    const owner = typeof l.args.owner === 'string' ? l.args.owner.toLowerCase() : null
    const itemId = l.args.id === undefined ? null : String(l.args.id)
    const res = await cfg.db`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args)
      values (${eventId(cfg.chainId, l.transactionHash, l.logIndex)}, ${cfg.chainId}, ${cfg.contract.toLowerCase()}, ${Number(l.blockNumber)}, ${times.get(l.blockNumber) ?? 0},
              ${l.transactionHash.toLowerCase()}, ${l.logIndex}, ${l.eventName}, ${owner}, ${itemId}, ${toJson(l.args)})
      on conflict (id) do nothing`
    const added = Number((res as { count?: number }).count ?? 0)
    inserted += added
    if (lateAt !== null && l.blockNumber <= lateAt) late += added
  }
  return { inserted, late }
}

/** Indexes everything from the cursor up to the chain head. Returns what it did. */
export async function indexOnce(cfg: IndexerConfig): Promise<IndexResult> {
  const head = await cfg.reader.getBlockNumber()
  cfg.onProgress?.()
  const cursor = await getCursor(cfg)
  const first = cursor === null ? cfg.startBlock : cursor + 1n
  // Read again the last blocks before the cursor, but never before the start block (and nothing on the first pass).
  const window = rescanWindow(cfg.rescanBlocks)
  let from = first
  if (cursor !== null && window > 0n) {
    const floor = cfg.startBlock < first ? cfg.startBlock : first
    from = first - window < floor ? floor : first - window
  }
  if (from > head) return { from: first, to: head, inserted: 0, head, late: 0, rescanFrom: null }
  const rescanFrom = from < first ? from : null

  let batch = BigInt(cfg.batch ?? 2000)
  let next = from
  let inserted = 0
  let late = 0
  // The stored cursor only ever moves forward: a batch of the re-read part must not pull it back if a later batch fails.
  let stored = cursor
  while (next <= head) {
    const to = next + batch - 1n > head ? head : next + batch - 1n
    let logs: RawLog[]
    try {
      logs = await cfg.reader.getLogs({ address: cfg.contract, fromBlock: next, toBlock: to })
    } catch (e) {
      // Many RPCs cap the range or result size: shrink and retry, and give up only at a single block.
      if (batch > 1n) {
        batch = batch / 2n
        continue
      }
      throw e
    }
    const r = await insertEvents(cfg, logs, cursor)
    inserted += r.inserted
    late += r.late
    if (stored === null || to > stored) {
      await setMeta(cfg.db, cursorKey(cfg.chainId, cfg.contract), to.toString())
      stored = to
    }
    cfg.onProgress?.()
    next = to + 1n
  }
  return { from: first, to: head, inserted, head, late, rescanFrom }
}
