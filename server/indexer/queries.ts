import type { Db } from './db'

export interface HistoryRow {
  id: string
  chainId: number
  blockNumber: number
  blockTime: number
  txHash: string
  logIndex: number
  name: string
  owner: string | null
  itemId: string | null
  args: unknown
}

export interface SwapRow {
  chainId: number
  txHash: string
  owner: string
  target: string
  sellToken: string
  sellAmount: string
  buyToken: string
  buyAmount: string
  blockNumber: number
  blockTime: number
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/

export function clampLimit(raw: string | null, fallback = 50, max = 200): number {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 ? Math.min(n, max) : fallback
}

export function validOwner(owner: string | null): owner is string {
  return Boolean(owner && ADDRESS_RE.test(owner))
}

type EventRow = {
  id: string
  chain_id: number
  block_number: number | string
  block_time: number | string
  tx_hash: string
  log_index: number
  name: string
  owner: string | null
  item_id: string | null
  args: string
}

/** Newest first. `before` is an exclusive block number for paging. */
/**
 * `contract` limits events to one order contract. Item ids (order #3) repeat across contracts, so a chain that moved to a
 * new contract must not mix its old and new events. Empty means no filter (tests, tools).
 */
export async function historyFor(db: Db, q: { chainId: number; owner: string; limit: number; before?: number; contract?: string }): Promise<HistoryRow[]> {
  const c = (q.contract ?? '').toLowerCase()
  const owner = q.owner.toLowerCase()
  const rows = (q.before
    ? await db`select * from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${owner} and block_number < ${q.before} order by block_number desc, log_index desc limit ${q.limit}`
    : await db`select * from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${owner} order by block_number desc, log_index desc limit ${q.limit}`) as EventRow[]
  return rows.map((r) => ({
    id: r.id,
    chainId: r.chain_id,
    blockNumber: Number(r.block_number),
    blockTime: Number(r.block_time),
    txHash: r.tx_hash,
    logIndex: r.log_index,
    name: r.name,
    owner: r.owner,
    itemId: r.item_id,
    args: JSON.parse(r.args) as unknown,
  }))
}

type SwapDbRow = {
  chain_id: number
  tx_hash: string
  owner: string
  target: string
  sell_token: string
  sell_amount: string
  buy_token: string
  buy_amount: string
  block_number: number | string
  block_time: number | string
}

export async function swapsFor(db: Db, q: { chainId: number; owner: string; limit: number }): Promise<SwapRow[]> {
  const rows = (await db`select * from swaps where chain_id = ${q.chainId} and owner = ${q.owner.toLowerCase()} order by block_number desc limit ${q.limit}`) as SwapDbRow[]
  return rows.map((r) => ({
    chainId: r.chain_id,
    txHash: r.tx_hash,
    owner: r.owner,
    target: r.target,
    sellToken: r.sell_token,
    sellAmount: r.sell_amount,
    buyToken: r.buy_token,
    buyAmount: r.buy_amount,
    blockNumber: Number(r.block_number),
    blockTime: Number(r.block_time),
  }))
}

export async function eventCounts(db: Db, chainId: number, contract = ''): Promise<Record<string, number>> {
  const c = contract.toLowerCase()
  const rows = (await db`select name, count(*) as n from events where chain_id = ${chainId} and (${c} = '' or contract = ${c}) group by name`) as { name: string; n: number | string }[]
  return Object.fromEntries(rows.map((r) => [r.name, Number(r.n)]))
}

export async function swapCount(db: Db, chainId: number): Promise<number> {
  const rows = (await db`select count(*) as n from swaps where chain_id = ${chainId}`) as { n: number | string }[]
  return Number(rows[0]?.n ?? 0)
}

/** Owner actions that change how the contract behaves. Public chain data, newest first. */
const ADMIN_EVENT_NAMES = ['ConfigQueued', 'ConfigCancelled', 'TokenConfigured', 'SwapTargetSet', 'KeeperFeeSet', 'MinOrderQuoteSet', 'Paused', 'Unpaused', 'OwnershipTransferStarted', 'OwnershipTransferred', 'ParamQueued', 'ConfigDelaySet', 'PlatformFeeSet', 'TreasurySet', 'LimitsSet', 'KeeperSet', 'KeeperAllowlistSet'] as const

export async function adminEventsFor(db: Db, q: { chainId: number; limit: number; contract?: string }): Promise<HistoryRow[]> {
  const c = (q.contract ?? '').toLowerCase()
  const rows = (await db`select * from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and (name = 'ConfigQueued' or name = 'ConfigCancelled' or name = 'TokenConfigured' or name = 'SwapTargetSet' or name = 'KeeperFeeSet' or name = 'MinOrderQuoteSet' or name = 'Paused' or name = 'Unpaused' or name = 'OwnershipTransferStarted' or name = 'OwnershipTransferred' or name = 'ParamQueued' or name = 'ConfigDelaySet' or name = 'PlatformFeeSet' or name = 'TreasurySet' or name = 'LimitsSet' or name = 'KeeperSet' or name = 'KeeperAllowlistSet') order by block_number desc, log_index desc limit ${q.limit}`) as EventRow[]
  return rows.map((r) => ({
    id: r.id,
    chainId: r.chain_id,
    blockNumber: Number(r.block_number),
    blockTime: Number(r.block_time),
    txHash: r.tx_hash,
    logIndex: r.log_index,
    name: r.name,
    owner: r.owner,
    itemId: r.item_id,
    args: JSON.parse(r.args) as unknown,
  }))
}

export { ADMIN_EVENT_NAMES }

/** Everything the platform dashboard counts, oldest first, up to `limit` rows of each kind. Kept for small readers and tests: the dashboard reads in pages through platform-feed.ts, which has no such cap. */
export async function platformRows(db: Db, chainId: number, limit = 200_000, contract = '') {
  const c = contract.toLowerCase()
  const ev = (await db`select name, owner, item_id, block_time, tx_hash, args from events where chain_id = ${chainId} and (${c} = '' or contract = ${c}) and (name = 'OrderCreated' or name = 'OrderExecuted' or name = 'OrderCancelled' or name = 'OrderExpired' or name = 'DcaCreated' or name = 'DcaExecuted' or name = 'DcaCancelled' or name = 'DcaCompleted' or name = 'PlatformFeePaid' or name = 'KeeperFlatFeePaid') order by block_number asc, log_index asc limit ${limit}`) as { name: string; owner: string | null; item_id: string | null; block_time: number | string; tx_hash: string; args: string }[]
  const sw = (await db`select owner, tx_hash, sell_token, sell_amount, buy_token, buy_amount, block_time from swaps where chain_id = ${chainId} order by block_number asc limit ${limit}`) as { owner: string; tx_hash: string; sell_token: string; sell_amount: string; buy_token: string; buy_amount: string; block_time: number | string }[]
  return {
    events: ev.map((r) => ({ name: r.name, owner: r.owner, itemId: r.item_id, blockTime: Number(r.block_time), txHash: r.tx_hash, args: JSON.parse(r.args) as Record<string, unknown> })),
    swaps: sw.map((r) => ({ owner: r.owner, txHash: r.tx_hash, sellToken: r.sell_token, sellAmount: r.sell_amount, buyToken: r.buy_token, buyAmount: r.buy_amount, blockTime: Number(r.block_time) })),
  }
}

/** Where a paged read of the platform events stopped. Rows are ordered by block time, then block number and log index. */
export interface EventCursor {
  time: number
  block: number
  log: number
}

export interface PlatformEventRow {
  name: string
  owner: string | null
  itemId: string | null
  blockTime: number
  blockNumber: number
  logIndex: number
  txHash: string
  args: Record<string, unknown>
}

export interface PlatformSwapRow {
  owner: string
  txHash: string
  sellToken: string
  sellAmount: string
  buyToken: string
  buyAmount: string
  blockTime: number
}

/**
 * One page of the events the platform dashboard counts, oldest first, starting after `after` (or at the first row at or past
 * `sinceTime` when there is no cursor). It never reads more than `limit` rows, so a history of any size is read in pieces (M2-1).
 * Needs the events_stream index (schema version 7).
 */
export async function platformEventsPage(db: Db, q: { chainId: number; contract?: string; sinceTime?: number; after?: EventCursor | null; limit: number }): Promise<PlatformEventRow[]> {
  const c = (q.contract ?? '').toLowerCase()
  const t = q.after ? q.after.time : (q.sinceTime ?? 0)
  const b = q.after ? q.after.block : -1
  const i = q.after ? q.after.log : -1
  const rows = (await db`select name, owner, item_id, block_time, block_number, log_index, tx_hash, args from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and (block_time, block_number, log_index) > (${t}, ${b}, ${i}) and (name = 'OrderCreated' or name = 'OrderExecuted' or name = 'OrderCancelled' or name = 'OrderExpired' or name = 'DcaCreated' or name = 'DcaExecuted' or name = 'DcaCancelled' or name = 'DcaCompleted' or name = 'PlatformFeePaid' or name = 'KeeperFlatFeePaid') order by block_time asc, block_number asc, log_index asc limit ${q.limit}`) as { name: string; owner: string | null; item_id: string | null; block_time: number | string; block_number: number | string; log_index: number; tx_hash: string; args: string }[]
  return rows.map((r) => ({ name: r.name, owner: r.owner, itemId: r.item_id, blockTime: Number(r.block_time), blockNumber: Number(r.block_number), logIndex: Number(r.log_index), txHash: r.tx_hash, args: JSON.parse(r.args) as Record<string, unknown> }))
}

/**
 * One page of swaps, oldest first, after the (block time, transaction hash, owner) cursor. A bundle can hold swaps of several
 * wallets under one hash, so the owner is part of the position. Needs the swaps_time index (schema version 7).
 */
export async function platformSwapsPage(db: Db, q: { chainId: number; sinceTime?: number; after?: { time: number; txHash: string; owner: string } | null; limit: number }): Promise<PlatformSwapRow[]> {
  const t = q.after ? q.after.time : (q.sinceTime ?? 0)
  const h = q.after ? q.after.txHash : ''
  const o = q.after ? q.after.owner : ''
  const rows = (await db`select owner, tx_hash, sell_token, sell_amount, buy_token, buy_amount, block_time from swaps where chain_id = ${q.chainId} and (block_time, tx_hash, owner) > (${t}, ${h}, ${o}) order by block_time asc, tx_hash asc, owner asc limit ${q.limit}`) as { owner: string; tx_hash: string; sell_token: string; sell_amount: string; buy_token: string; buy_amount: string; block_time: number | string }[]
  return rows.map((r) => ({ owner: r.owner, txHash: r.tx_hash, sellToken: r.sell_token, sellAmount: r.sell_amount, buyToken: r.buy_token, buyAmount: r.buy_amount, blockTime: Number(r.block_time) }))
}

/** The events and swaps of one wallet, oldest first, for per-user numbers. Capped, so one very busy wallet cannot stall the server. */
export async function userRows(db: Db, chainId: number, owner: string, contract = '', limit = 50_000) {
  const c = contract.toLowerCase()
  const o = owner.toLowerCase()
  const ev = (await db`select name, owner, item_id, block_time, tx_hash, args from events where chain_id = ${chainId} and (${c} = '' or contract = ${c}) and owner = ${o} and (name = 'OrderCreated' or name = 'OrderExecuted' or name = 'OrderCancelled' or name = 'OrderExpired' or name = 'DcaCreated' or name = 'DcaExecuted' or name = 'DcaCancelled' or name = 'DcaCompleted') order by block_number asc, log_index asc limit ${limit}`) as { name: string; owner: string | null; item_id: string | null; block_time: number | string; tx_hash: string; args: string }[]
  const sw = (await db`select owner, tx_hash, sell_token, sell_amount, buy_token, buy_amount, block_time from swaps where chain_id = ${chainId} and owner = ${o} order by block_number asc limit ${limit}`) as { owner: string; tx_hash: string; sell_token: string; sell_amount: string; buy_token: string; buy_amount: string; block_time: number | string }[]
  return {
    events: ev.map((r) => ({ name: r.name, owner: r.owner, itemId: r.item_id, blockTime: Number(r.block_time), txHash: r.tx_hash, args: JSON.parse(r.args) as Record<string, unknown> })),
    swaps: sw.map((r) => ({ owner: r.owner, txHash: r.tx_hash, sellToken: r.sell_token, sellAmount: r.sell_amount, buyToken: r.buy_token, buyAmount: r.buy_amount, blockTime: Number(r.block_time) })),
  }
}
