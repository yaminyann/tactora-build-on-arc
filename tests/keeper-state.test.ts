/**
 * The keeper's saved state (`server/keeper-state.ts`): what is written, what is accepted back, how often it is written,
 * and the span arithmetic of the history check. The keeper itself is driven with these in keeper-tick.test.ts.
 */
import { describe, expect, test } from 'bun:test'
import { MAX_STATE_IDS, parseSnapshot, restoreState, SnapshotSaver, sweepDone, takeSnapshot, takeSweepSpan, type KeeperSnapshot, type SnapshotStore, type StateCtx } from '../server/keeper-state'

const ADDRESS = '0x00000000000000000000000000000000000000C1'

const state = (over: Partial<StateCtx> = {}): StateCtx => ({
  chainId: 5042002,
  address: ADDRESS,
  shard: { index: 0, count: 1 },
  orderCursor: 1n,
  dcaCursor: 1n,
  openOrders: new Set(),
  openDcas: new Set(),
  retryOrders: new Set(),
  retryDcas: new Set(),
  ...over,
})

const read = (over: Partial<StateCtx> = {}): StateCtx => state({ orderCursor: 101n, dcaCursor: 11n, openOrders: new Set([40n, 7n]), openDcas: new Set([3n]), ...over })

class MemoryStore implements SnapshotStore {
  value: unknown = null
  writes = 0
  failGet = false
  failSet = false
  get = async () => {
    if (this.failGet) throw new Error('redis is down')
    return this.value
  }
  set = async (v: KeeperSnapshot) => {
    if (this.failSet) throw new Error('redis is down')
    this.writes += 1
    this.value = JSON.parse(JSON.stringify(v))
  }
}

describe('what is saved', () => {
  test('nothing is saved before anything was read, so an empty copy never replaces a good one', () => {
    expect(takeSnapshot(state(), 1)).toBeNull()
    expect(takeSnapshot(state({ orderCursor: 1n, dcaCursor: 1n, openOrders: new Set([5n]) }), 1)).toBeNull()
  })

  test('the cursors and the open ids, sorted, with the contract address in lower case', () => {
    const s = takeSnapshot(read(), 1234)!
    expect(s).toEqual({ v: 1, chainId: 5042002, address: ADDRESS.toLowerCase(), shard: { index: 0, count: 1 }, orderCursor: '101', dcaCursor: '11', orders: ['7', '40'], dcas: ['3'], savedAt: 1234 })
  })

  test('an id whose read failed is saved as open, so the next keeper reads it again', () => {
    const s = takeSnapshot(read({ retryOrders: new Set([9n]), retryDcas: new Set([2n]) }), 1)!
    expect(s.orders).toEqual(['7', '9', '40'])
    expect(s.dcas).toEqual(['2', '3'])
  })

  test('one cursor past 1 is enough: a contract that only has plans is saved', () => {
    expect(takeSnapshot(state({ dcaCursor: 4n, openDcas: new Set([2n]) }), 1)?.dcas).toEqual(['2'])
  })

  test('exactly the most that is allowed is still saved', () => {
    const many = new Set<bigint>()
    for (let i = 1n; i <= BigInt(MAX_STATE_IDS); i++) many.add(i)
    expect(takeSnapshot(read({ openOrders: many, orderCursor: BigInt(MAX_STATE_IDS) + 1n }), 1)?.orders).toHaveLength(MAX_STATE_IDS)
  })

  test('too many ids are not saved (the keeper then reads the history as before)', () => {
    const many = new Set<bigint>()
    for (let i = 1n; i <= BigInt(MAX_STATE_IDS) + 1n; i++) many.add(i)
    expect(takeSnapshot(read({ openOrders: many }), 1)).toBeNull()
  })

  test('the copy survives JSON, which has no bigint', () => {
    const s = takeSnapshot(read({ orderCursor: 10n ** 20n }), 1)!
    expect(parseSnapshot(JSON.parse(JSON.stringify(s)), state())?.orderCursor).toBe(10n ** 20n)
  })
})

describe('what is accepted back', () => {
  const good = () => JSON.parse(JSON.stringify(takeSnapshot(read(), 99))) as Record<string, unknown>

  test('a clean copy of this chain, contract and shard', () => {
    expect(parseSnapshot(good(), state())).toEqual({ orderCursor: 101n, dcaCursor: 11n, orders: [7n, 40n], dcas: [3n], savedAt: 99 })
  })

  test('the contract address is compared without regard to case', () => {
    expect(parseSnapshot(good(), state({ address: ADDRESS.toLowerCase() }))).not.toBeNull()
  })

  test.each([
    ['another chain', { chainId: 5042 }],
    ['another contract', { address: '0x00000000000000000000000000000000000000c2' }],
    ['another shard index', { shard: { index: 1, count: 1 } }],
    ['another shard count', { shard: { index: 0, count: 2 } }],
    ['a newer format', { v: 2 }],
    ['no format', { v: undefined }],
    ['a cursor of zero', { orderCursor: '0' }],
    ['a cursor with a sign', { dcaCursor: '-4' }],
    ['a cursor with a decimal point', { orderCursor: '1.5' }],
    ['a cursor that is a number, not a string', { orderCursor: 5 }],
    ['ids that are not an array', { orders: '7,40' }],
    ['an id that is not a string', { orders: [7] }],
    ['an id that is not a number', { orders: ['seven'] }],
    ['an id of zero', { orders: ['0'] }],
    ['an id at the cursor', { orders: ['101'] }],
    ['an id past the cursor', { dcas: ['12'] }],
    ['far too many ids', { orders: new Array(MAX_STATE_IDS + 1).fill('1') }],
  ])('refused: %s', (_why, patch) => {
    expect(parseSnapshot({ ...good(), ...patch }, state())).toBeNull()
  })

  test('refused: anything that is not an object', () => {
    for (const raw of [null, undefined, 5, 'text', [], true]) expect(parseSnapshot(raw, state())).toBeNull()
  })

  test('an id that belongs to another shard means the copy is not ours', () => {
    const two = takeSnapshot(read({ shard: { index: 1, count: 2 }, openOrders: new Set([7n]), openDcas: new Set([3n]) }), 1)!
    expect(parseSnapshot(JSON.parse(JSON.stringify(two)), state({ shard: { index: 1, count: 2 } }))?.orders).toEqual([7n])
    const mixed = { ...JSON.parse(JSON.stringify(two)), orders: ['7', '8'] }
    expect(parseSnapshot(mixed, state({ shard: { index: 1, count: 2 } }))).toBeNull()
  })

  test('repeated ids count once', () => {
    expect(parseSnapshot({ ...good(), orders: ['7', '7', '40'] }, state())?.orders).toEqual([7n, 40n])
  })
})

describe('restoring into a keeper that has read nothing', () => {
  const stored = (): MemoryStore => {
    const store = new MemoryStore()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(read(), 10_000)))
    return store
  }

  test('the cursors and open ids are loaded and the history check is set up to cover the ids below the cursors', async () => {
    const ctx = state()
    const r = await restoreState(ctx, stored(), 70_000, 2)
    expect(r).toEqual({ restored: true, orders: 2, dcas: 1, orderCursor: 101n, dcaCursor: 11n, ageMs: 60_000 })
    expect(ctx.orderCursor).toBe(101n)
    expect(ctx.dcaCursor).toBe(11n)
    expect(ctx.openOrders).toEqual(new Set([7n, 40n]))
    expect([...ctx.openDcas]).toEqual([3n])
    expect(ctx.sweep).toMatchObject({ order: 1n, orderEnd: 101n, dca: 1n, dcaEnd: 11n, perTick: 2, missed: 0, read: 0 })
  })

  test('with the check switched off (0 per tick) there is no sweep', async () => {
    const ctx = state()
    await restoreState(ctx, stored(), 1, 0)
    expect(ctx.sweep).toBeUndefined()
    expect(ctx.orderCursor).toBe(101n)
  })

  test('a clock that is behind the saved time gives an age of zero, not a negative one', async () => {
    const r = await restoreState(state(), stored(), 5, 1)
    expect(r).toMatchObject({ restored: true, ageMs: 0 })
  })

  test('nothing saved: nothing changes', async () => {
    const ctx = state()
    expect(await restoreState(ctx, new MemoryStore(), 1, 2)).toEqual({ restored: false, why: 'no saved state' })
    expect(ctx.orderCursor).toBe(1n)
    expect(ctx.sweep).toBeUndefined()
  })

  test('a store that fails: nothing changes, and no error reaches the keeper', async () => {
    const store = stored()
    store.failGet = true
    const ctx = state()
    expect(await restoreState(ctx, store, 1, 2)).toEqual({ restored: false, why: 'the store did not answer' })
    expect(ctx.orderCursor).toBe(1n)
    expect(ctx.openOrders.size).toBe(0)
  })

  test('a copy of something else is not used, and is not partly applied', async () => {
    const store = stored()
    ;(store.value as { address: string }).address = '0x00000000000000000000000000000000000000c2'
    const ctx = state()
    const r = await restoreState(ctx, store, 1, 2)
    expect(r.restored).toBe(false)
    expect(ctx.orderCursor).toBe(1n)
    expect(ctx.openOrders.size).toBe(0)
    expect(ctx.sweep).toBeUndefined()
  })

  test('a keeper that already read something keeps what it has', async () => {
    const ctx = state({ orderCursor: 5n, openOrders: new Set([2n]) })
    expect(await restoreState(ctx, stored(), 1, 2)).toEqual({ restored: false, why: 'already running' })
    expect(ctx.orderCursor).toBe(5n)
    expect([...ctx.openOrders]).toEqual([2n])
  })
})

describe('how often the copy is written', () => {
  test('the first copy is written at once, then at most once per interval', async () => {
    const store = new MemoryStore()
    const saver = new SnapshotSaver(store, 30_000)
    const ctx = read()
    expect(await saver.save(ctx, 100_000)).toBe(true)
    ctx.openOrders.add(55n)
    expect(await saver.save(ctx, 110_000)).toBe(false)
    expect(await saver.save(ctx, 129_999)).toBe(false)
    expect(await saver.save(ctx, 130_000)).toBe(true)
    expect(store.writes).toBe(2)
    expect((store.value as KeeperSnapshot).orders).toContain('55')
  })

  test('an unchanged copy is not written again, except every few hours so it does not expire', async () => {
    const store = new MemoryStore()
    const saver = new SnapshotSaver(store, 1_000)
    const ctx = read()
    expect(await saver.save(ctx, 1_000_000)).toBe(true)
    expect(await saver.save(ctx, 1_100_000)).toBe(false)
    expect(await saver.save(ctx, 1_000_000 + 5 * 3_600_000)).toBe(false)
    expect(await saver.save(ctx, 1_000_000 + 6 * 3_600_000)).toBe(true)
    expect(store.writes).toBe(2)
  })

  test('a changed cursor alone is a change', async () => {
    const store = new MemoryStore()
    const saver = new SnapshotSaver(store, 1_000)
    const ctx = read()
    await saver.save(ctx, 10_000)
    ctx.orderCursor = 102n
    expect(await saver.save(ctx, 20_000)).toBe(true)
  })

  test('a forced save (a clean stop) skips the pause', async () => {
    const store = new MemoryStore()
    const saver = new SnapshotSaver(store, 60_000)
    const ctx = read()
    await saver.save(ctx, 10_000)
    ctx.openOrders.add(61n)
    expect(await saver.save(ctx, 10_500, true)).toBe(true)
    expect((store.value as KeeperSnapshot).orders).toContain('61')
  })

  test('a keeper that has read nothing writes nothing, even when forced', async () => {
    const store = new MemoryStore()
    const saver = new SnapshotSaver(store, 1)
    expect(await saver.save(state(), 10, true)).toBe(false)
    expect(store.writes).toBe(0)
  })

  test('a failed write is tried again at the next chance, not forgotten', async () => {
    const store = new MemoryStore()
    const saver = new SnapshotSaver(store, 1_000)
    const ctx = read()
    store.failSet = true
    await expect(saver.save(ctx, 10_000)).rejects.toThrow('redis is down')
    store.failSet = false
    expect(await saver.save(ctx, 12_000)).toBe(true)
    expect(store.writes).toBe(1)
  })

  test('two saves at once write once', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    let writes = 0
    const slow: SnapshotStore = {
      get: async () => null,
      set: async () => {
        writes += 1
        await gate
      },
    }
    const saver = new SnapshotSaver(slow, 1)
    const ctx = read()
    const first = saver.save(ctx, 1_000)
    const second = saver.save(ctx, 9_000_000, true)
    release()
    expect(await second).toBe(false)
    expect(await first).toBe(true)
    expect(writes).toBe(1)
  })
})

describe('the history check', () => {
  test('takes the next ids up to the count, and says where it stands', () => {
    expect(takeSweepSpan(1n, 10n, { index: 0, count: 1 }, 4)).toEqual({ ids: [1n, 2n, 3n, 4n], next: 5n })
    expect(takeSweepSpan(5n, 10n, { index: 0, count: 1 }, 100)).toEqual({ ids: [5n, 6n, 7n, 8n, 9n], next: 10n })
  })

  test('the end id itself is not read (it is the first id the normal discovery reads)', () => {
    expect(takeSweepSpan(9n, 10n, { index: 0, count: 1 }, 5).ids).toEqual([9n])
    expect(takeSweepSpan(10n, 10n, { index: 0, count: 1 }, 5)).toEqual({ ids: [], next: 10n })
  })

  test('only ids of this shard are taken, and the count is of ids taken, not ids passed', () => {
    expect(takeSweepSpan(1n, 20n, { index: 1, count: 3 }, 3)).toEqual({ ids: [1n, 4n, 7n], next: 8n })
    expect(takeSweepSpan(8n, 11n, { index: 1, count: 3 }, 3)).toEqual({ ids: [10n], next: 11n })
  })

  test('done when both kinds reached their end', () => {
    const s = { order: 5n, orderEnd: 5n, dca: 3n, dcaEnd: 4n, perTick: 1, missed: 0, read: 0 }
    expect(sweepDone(s)).toBe(false)
    expect(sweepDone({ ...s, dca: 4n })).toBe(true)
    expect(sweepDone({ ...s, order: 4n, dca: 4n })).toBe(false)
  })
})
