import { describe, expect, test } from 'bun:test'
import { openDb, type Db } from '../server/indexer/db'
import { activityPage, clampPage, feeEventsFor, historyPage, orderCreations, swapsPage } from '../server/indexer/paged'
import { decodeActivity, GasLookup, gasUnits, type ActivityRow } from '../server/activity'

const ALICE = '0x00000000000000000000000000000000000a11ce'
const BOB = '0x0000000000000000000000000000000000000b0b'
const USDC = '0x3600000000000000000000000000000000000000'
const TBTC = '0x00000000000000000000000000000000000b7c01'
const CONTRACT = '0x3d77826ee65c042d016a12568320e1a8ae877a52'

let n = 0
async function ev(db: Db, name: string, owner: string | null, itemId: string | null, block: number, tx: string, args: Record<string, unknown>, logIndex = 0) {
  n += 1
  await db`insert into events (id, chain_id, contract, block_number, block_time, tx_hash, log_index, name, owner, item_id, args)
    values (${`1:${tx}:${logIndex}:${n}`}, ${1}, ${CONTRACT}, ${block}, ${block * 10}, ${tx}, ${logIndex}, ${name}, ${owner}, ${itemId}, ${JSON.stringify(args)})`
}

/** Set PG_TEST_URL=postgres://... to run these same tests on Postgres instead of in-memory SQLite. */
const PG = process.env.PG_TEST_URL

// One connection pool for the whole file on Postgres (a pool per test would run the server out of connections).
let shared: Db | null = null

async function seed() {
  const db = PG ? (shared ??= await openDb(PG)) : await openDb('sqlite://:memory:')
  if (PG) {
    await db`delete from events`
    await db`delete from swaps`
  }
  // Alice: a stop-loss order (id 7) filled in tx t1 with both fees, a DCA buy in t2, a batched fill pair in t3, and a swap.
  await ev(db, 'OrderCreated', ALICE, '7', 1, '0xc1', { id: '7', owner: ALICE, base: TBTC, params: { side: 1, orderType: 1 } })
  await ev(db, 'OrderExecuted', ALICE, '7', 5, '0xt1', { id: '7', owner: ALICE, amountIn: '1000000', net: '990000', keeperFee: '0', executionPrice: '80000000000000000000000' })
  await ev(db, 'PlatformFeePaid', null, null, 5, '0xt1', { token: USDC, treasury: BOB, amount: '990' }, 1)
  await ev(db, 'KeeperFlatFeePaid', null, null, 5, '0xt1', { keeper: BOB, amount: '10000' }, 2)
  await ev(db, 'DcaCreated', ALICE, '3', 1, '0xc2', { id: '3', owner: ALICE, plan: { base: TBTC } })
  await ev(db, 'DcaExecuted', ALICE, '3', 6, '0xt2', { id: '3', owner: ALICE, amountIn: '2000000', net: '1900000', keeperFee: '0' })
  await ev(db, 'OrderExecuted', ALICE, '8', 7, '0xt3', { id: '8', owner: ALICE, amountIn: '5000000', net: '4900000', keeperFee: '0', executionPrice: '1' })
  await ev(db, 'OrderExecuted', BOB, '9', 7, '0xt3', { id: '9', owner: BOB, amountIn: '5000000', net: '4900000', keeperFee: '0', executionPrice: '1' }, 1)
  await ev(db, 'PlatformFeePaid', null, null, 7, '0xt3', { token: USDC, treasury: BOB, amount: '999' }, 2)
  await db`insert into swaps (chain_id, tx_hash, owner, target, sell_token, sell_amount, buy_token, buy_amount, block_number, block_time)
    values (${1}, ${'0xs1'}, ${ALICE}, ${BOB}, ${USDC}, ${'5000000'}, ${TBTC}, ${'6000'}, ${8}, ${80})`
  return db
}

describe('paged history', () => {
  test('page numbers are clamped to whole numbers from 1', () => {
    expect(clampPage(null)).toBe(1)
    expect(clampPage('0')).toBe(1)
    expect(clampPage('-4')).toBe(1)
    expect(clampPage('2.5')).toBe(1)
    expect(clampPage('abc')).toBe(1)
    expect(clampPage('3')).toBe(3)
  })

  test('historyPage cuts by page, reports the total and pages, and never runs past the last page', async () => {
    const db = await seed()
    const first = await historyPage(db, { chainId: 1, owner: ALICE, page: 1, limit: 3 })
    expect(first.total).toBe(5)
    expect(first.pages).toBe(2)
    expect(first.rows).toHaveLength(3)
    const last = await historyPage(db, { chainId: 1, owner: ALICE, page: 99, limit: 3 })
    expect(last.page).toBe(2)
    expect(last.rows).toHaveLength(2)
    const all = [...first.rows, ...last.rows]
    expect(new Set(all.map((r) => r.id)).size).toBe(5)
    // Newest first.
    expect(all.map((r) => r.blockNumber)).toEqual([...all.map((r) => r.blockNumber)].sort((a, b) => b - a))
  })

  test('the limit is at most 50 and an empty wallet gives one empty page', async () => {
    const db = await seed()
    expect((await historyPage(db, { chainId: 1, owner: ALICE, page: 1, limit: 5000 })).limit).toBe(50)
    const none = await historyPage(db, { chainId: 1, owner: '0x00000000000000000000000000000000000000ff', page: 1, limit: 20 })
    expect(none).toMatchObject({ total: 0, pages: 1, page: 1, rows: [] })
  })

  test('swapsPage pages the swaps of one wallet', async () => {
    const db = await seed()
    const r = await swapsPage(db, { chainId: 1, owner: ALICE, page: 1, limit: 20 })
    expect(r.total).toBe(1)
    expect(r.rows[0].txHash).toBe('0xs1')
  })

  test('the history queries use the owner and time indexes', async () => {
    const db = await seed()
    if (PG) {
      // Tables this small are read by a sequential scan whatever the indexes, so on Postgres check the indexes exist and are on the right columns.
      const rows = (await db`select indexname, indexdef from pg_indexes where indexname in ('events_owner_time', 'events_name_time', 'swaps_owner_time', 'chat_wallet_time')`) as { indexname: string; indexdef: string }[]
      expect(rows.map((r) => r.indexname).sort()).toEqual(['chat_wallet_time', 'events_name_time', 'events_owner_time', 'swaps_owner_time'])
      expect(rows.find((r) => r.indexname === 'events_owner_time')!.indexdef).toMatch(/\(owner, block_time DESC\)/)
      expect(rows.find((r) => r.indexname === 'chat_wallet_time')!.indexdef).toMatch(/\(wallet_address, created_at DESC\)/)
      return
    }
    const plan = (await db`explain query plan select * from events where owner = ${ALICE} order by block_time desc limit 20`) as { detail: string }[]
    expect(plan.map((p) => p.detail).join(' ')).toContain('events_owner')
    const names = (await db`select name from sqlite_master where type = 'index'`) as { name: string }[]
    for (const i of ['events_owner_time', 'events_name_time', 'swaps_owner_time', 'chat_wallet_time']) expect(names.map((x) => x.name)).toContain(i)
  })
})

describe('activity log', () => {
  test('lists fills and swaps together, newest first, in one total', async () => {
    const db = await seed()
    const page = await activityPage(db, { chainId: 1, owner: ALICE, page: 1, limit: 20, contract: CONTRACT })
    expect(page.total).toBe(4)
    expect(page.rows.map((r) => r.txHash)).toEqual(['0xs1', '0xt3', '0xt2', '0xt1'])
    const second = await activityPage(db, { chainId: 1, owner: ALICE, page: 2, limit: 2, contract: CONTRACT })
    expect(second.rows.map((r) => r.txHash)).toEqual(['0xt2', '0xt1'])
  })

  test('decodes the order type and the fees of the filling transaction', async () => {
    const db = await seed()
    const page = await activityPage(db, { chainId: 1, owner: ALICE, page: 1, limit: 20, contract: CONTRACT })
    const creations = await orderCreations(db, { chainId: 1, owner: ALICE, contract: CONTRACT, ids: ['7', '8', '3'] })
    const fees = await feeEventsFor(db, { chainId: 1, contract: CONTRACT, txHashes: page.rows.map((r) => r.txHash) })
    const rows = decodeActivity(page.rows, creations, fees, USDC)
    const stop = rows.find((r) => r.txHash === '0xt1')!
    expect(stop).toMatchObject({ kind: 'order', type: 'Stop-loss', side: 'sell', base: TBTC, protocolFee: '990', flatFee: '10000', feeNote: null })
    // Two fills in one transaction: the fee events cannot be split between them, and the row says so.
    const batched = rows.find((r) => r.txHash === '0xt3')!
    expect(batched).toMatchObject({ protocolFee: null, flatFee: null, feeNote: 'batched' })
    const dca = rows.find((r) => r.kind === 'dca')!
    expect(dca).toMatchObject({ type: 'DCA buy', side: 'buy', amountIn: '2000000', net: '1900000', base: TBTC })
    const swap = rows.find((r) => r.kind === 'swap')!
    expect(swap).toMatchObject({ type: 'Market swap', side: 'buy', base: TBTC, feeNote: 'in-price', protocolFee: null })
  })

  test('a fee paid in another token is not counted as USDC', () => {
    const rows = decodeActivity(
      [{ src: 'e', txHash: '0xa', blockTime: 1, blockNumber: 1, logIndex: 0, name: 'OrderExecuted', itemId: '1', data: '{"amountIn":"5","net":"4","executionPrice":"1"}' }],
      new Map(),
      [
        { tx: '0xa', name: 'OrderExecuted', args: {} },
        { tx: '0xa', name: 'PlatformFeePaid', args: { token: TBTC, amount: '77' } },
      ],
      USDC,
    )
    expect(rows[0].protocolFee).toBeNull()
    expect(rows[0].type).toBe('Order')
  })

  test('gas: whole USDC units from gas used and price, looked up once per transaction, never invented', async () => {
    // 100000 gas at 1 gwei of 18-decimal USDC = 1e14 wei = 100 units of 6 decimals.
    expect(gasUnits({ gasUsed: 100_000n, effectiveGasPrice: 1_000_000_000n })).toBe('100')
    expect(gasUnits(null)).toBeNull()
    expect(gasUnits({ gasUsed: 1n })).toBeNull()
    let calls = 0
    const lookup = new GasLookup(async (h) => {
      calls += 1
      if (h === '0xbad') throw new Error('rpc down')
      return { gasUsed: 100_000n, effectiveGasPrice: 1_000_000_000n }
    })
    const mk = (tx: string): ActivityRow => ({ kind: 'order', type: 'Limit', side: 'buy', time: 1, txHash: tx, itemId: null, base: null, sellToken: null, buyToken: null, amountIn: null, net: null, price18: null, protocolFee: null, flatFee: null, feeNote: null, gas: null })
    const rows = [{ ...mk('0xok') }, { ...mk('0xbad') }]
    await lookup.fill(rows)
    expect(rows.map((r) => r.gas)).toEqual(['100', null])
    await lookup.fill(rows)
    expect(calls).toBe(3) // the good one is remembered, the failed one is tried again
  })
})
