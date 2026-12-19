/**
 * Paged reads for the history screens. Every list the app shows (order and trade history, fee log, agent activity) is cut
 * on the server: the browser asks for `page` and `limit` and gets that slice plus the total, so a wallet with thousands of
 * rows costs the same as one with ten. Page numbers start at 1; the default is 20 rows and the most is 50.
 *
 * Reads are covered by indexes on (owner, block_time desc) and (name, block_time desc), added in schema version 4.
 */
import type { Db } from './db'
import type { HistoryRow, SwapRow } from './queries'

export const PAGE_DEFAULT = 20
export const PAGE_MAX = 50

/** `page` is 1-based. Anything that is not a positive whole number is page 1. */
export function clampPage(raw: string | null): number {
  const n = Number(raw)
  return Number.isInteger(n) && n >= 1 && n <= 1_000_000 ? n : 1
}

export interface Paged<T> {
  rows: T[]
  page: number
  limit: number
  total: number
  pages: number
}

export const pagesOf = (total: number, limit: number) => Math.max(1, Math.ceil(total / limit))

const cut = (page: number, limit: number, total: number) => {
  const l = Math.min(PAGE_MAX, Math.max(1, Math.floor(limit) || PAGE_DEFAULT))
  const pages = pagesOf(total, l)
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages)
  return { limit: l, pages, page: p, offset: (p - 1) * l }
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

const num = (v: unknown) => Number(v ?? 0)

/** All of a wallet's contract events, newest first. */
export async function historyPage(db: Db, q: { chainId: number; owner: string; page: number; limit: number; contract?: string }): Promise<Paged<HistoryRow>> {
  const c = (q.contract ?? '').toLowerCase()
  const o = q.owner.toLowerCase()
  const t = (await db`select count(*) as n from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${o}`) as { n: number | string }[]
  const total = num(t[0]?.n)
  const w = cut(q.page, q.limit, total)
  const rows = (await db`select * from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${o} order by block_number desc, log_index desc limit ${w.limit} offset ${w.offset}`) as EventRow[]
  return {
    rows: rows.map((r) => ({ id: r.id, chainId: r.chain_id, blockNumber: Number(r.block_number), blockTime: Number(r.block_time), txHash: r.tx_hash, logIndex: r.log_index, name: r.name, owner: r.owner, itemId: r.item_id, args: JSON.parse(r.args) as unknown })),
    page: w.page,
    limit: w.limit,
    total,
    pages: w.pages,
  }
}

/** A wallet's market swaps, newest first. */
export async function swapsPage(db: Db, q: { chainId: number; owner: string; page: number; limit: number }): Promise<Paged<SwapRow>> {
  const o = q.owner.toLowerCase()
  const t = (await db`select count(*) as n from swaps where chain_id = ${q.chainId} and owner = ${o}`) as { n: number | string }[]
  const total = num(t[0]?.n)
  const w = cut(q.page, q.limit, total)
  const rows = (await db`select * from swaps where chain_id = ${q.chainId} and owner = ${o} order by block_time desc, block_number desc limit ${w.limit} offset ${w.offset}`) as SwapDbRow[]
  return {
    rows: rows.map((r) => ({ chainId: r.chain_id, txHash: r.tx_hash, owner: r.owner, target: r.target, sellToken: r.sell_token, sellAmount: r.sell_amount, buyToken: r.buy_token, buyAmount: r.buy_amount, blockNumber: Number(r.block_number), blockTime: Number(r.block_time) })),
    page: w.page,
    limit: w.limit,
    total,
    pages: w.pages,
  }
}

/** One row of the trade and fee log before it is decoded: an order fill, a DCA buy or a market swap. */
export interface ActivityRaw {
  src: 'e' | 's'
  txHash: string
  blockTime: number
  blockNumber: number
  logIndex: number
  name: string
  itemId: string | null
  /** Event JSON, or "sellToken|sellAmount|buyToken|buyAmount" for a swap. */
  data: string
}

/** Order fills, DCA buys and market swaps of one wallet, newest first, in one ordered list. */
export async function activityPage(db: Db, q: { chainId: number; owner: string; page: number; limit: number; contract?: string }): Promise<Paged<ActivityRaw>> {
  const c = (q.contract ?? '').toLowerCase()
  const o = q.owner.toLowerCase()
  const t = (await db`select
      (select count(*) from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${o} and (name = 'OrderExecuted' or name = 'DcaExecuted'))
      + (select count(*) from swaps where chain_id = ${q.chainId} and owner = ${o}) as n`) as { n: number | string }[]
  const total = num(t[0]?.n)
  const w = cut(q.page, q.limit, total)
  const rows = (await db`select src, tx_hash, block_time, block_number, log_index, name, item_id, data from (
      select 'e' as src, tx_hash, block_time, block_number, log_index, name, item_id, args as data from events
        where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${o} and (name = 'OrderExecuted' or name = 'DcaExecuted')
      union all
      select 's' as src, tx_hash, block_time, block_number, 0 as log_index, 'Swap' as name, null as item_id, sell_token || '|' || sell_amount || '|' || buy_token || '|' || buy_amount as data from swaps
        where chain_id = ${q.chainId} and owner = ${o}
    ) t order by block_time desc, block_number desc, log_index desc limit ${w.limit} offset ${w.offset}`) as { src: string; tx_hash: string; block_time: number | string; block_number: number | string; log_index: number; name: string; item_id: string | null; data: string }[]
  return {
    rows: rows.map((r) => ({ src: r.src === 's' ? 's' : 'e', txHash: r.tx_hash, blockTime: num(r.block_time), blockNumber: num(r.block_number), logIndex: num(r.log_index), name: r.name, itemId: r.item_id, data: r.data })),
    page: w.page,
    limit: w.limit,
    total,
    pages: w.pages,
  }
}

/**
 * The creation record of each order or DCA plan: type, side and token. A fill event does not repeat them. Orders and plans count
 * their ids separately, so the map is keyed "order:7" or "dca:3".
 */
export async function orderCreations(db: Db, q: { chainId: number; owner: string; ids: string[]; contract?: string }): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>()
  if (q.ids.length === 0) return out
  const c = (q.contract ?? '').toLowerCase()
  const rows = (await db`select name, item_id, args from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${q.owner.toLowerCase()} and (name = 'OrderCreated' or name = 'DcaCreated') and item_id in ${db(q.ids)}`) as { name: string; item_id: string; args: string }[]
  for (const r of rows) out.set(`${r.name === 'DcaCreated' ? 'dca' : 'order'}:${r.item_id}`, JSON.parse(r.args) as Record<string, unknown>)
  return out
}

/** Every fill and swap of a wallet, newest `cap` of them, for the profit and loss figures. `truncated` says older rows exist. */
export async function activityAll(db: Db, q: { chainId: number; owner: string; cap: number; contract?: string }): Promise<{ rows: ActivityRaw[]; total: number; truncated: boolean }> {
  const c = (q.contract ?? '').toLowerCase()
  const o = q.owner.toLowerCase()
  const cap = Math.min(10_000, Math.max(1, Math.floor(q.cap)))
  const t = (await db`select
      (select count(*) from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${o} and (name = 'OrderExecuted' or name = 'DcaExecuted'))
      + (select count(*) from swaps where chain_id = ${q.chainId} and owner = ${o}) as n`) as { n: number | string }[]
  const total = num(t[0]?.n)
  const rows = (await db`select src, tx_hash, block_time, block_number, log_index, name, item_id, data from (
      select 'e' as src, tx_hash, block_time, block_number, log_index, name, item_id, args as data from events
        where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and owner = ${o} and (name = 'OrderExecuted' or name = 'DcaExecuted')
      union all
      select 's' as src, tx_hash, block_time, block_number, 0 as log_index, 'Swap' as name, null as item_id, sell_token || '|' || sell_amount || '|' || buy_token || '|' || buy_amount as data from swaps
        where chain_id = ${q.chainId} and owner = ${o}
    ) t order by block_time desc, block_number desc, log_index desc limit ${cap}`) as { src: string; tx_hash: string; block_time: number | string; block_number: number | string; log_index: number; name: string; item_id: string | null; data: string }[]
  return {
    rows: rows.map((r) => ({ src: r.src === 's' ? 's' : 'e', txHash: r.tx_hash, blockTime: num(r.block_time), blockNumber: num(r.block_number), logIndex: num(r.log_index), name: r.name, itemId: r.item_id, data: r.data })),
    total,
    truncated: total > rows.length,
  }
}

/** Fee events and fills of the given transactions. A transaction that fills exactly one order carries that order's fees. */
export async function feeEventsFor(db: Db, q: { chainId: number; txHashes: string[]; contract?: string }): Promise<{ tx: string; name: string; args: Record<string, unknown> }[]> {
  if (q.txHashes.length === 0) return []
  const c = (q.contract ?? '').toLowerCase()
  const rows = (await db`select tx_hash, name, args from events where chain_id = ${q.chainId} and (${c} = '' or contract = ${c}) and tx_hash in ${db(q.txHashes)} and (name = 'PlatformFeePaid' or name = 'KeeperFlatFeePaid' or name = 'OrderExecuted' or name = 'DcaExecuted')`) as { tx_hash: string; name: string; args: string }[]
  return rows.map((r) => ({ tx: r.tx_hash, name: r.name, args: JSON.parse(r.args) as Record<string, unknown> }))
}
