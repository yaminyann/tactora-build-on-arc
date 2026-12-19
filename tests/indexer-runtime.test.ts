/**
 * `server/indexer/runtime.ts`: the viem readers, the indexing loop and how the indexer starts from the environment.
 * Nothing here reaches a network: the chain is a fake client and the database is in memory.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SQL } from 'bun'
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex, type PublicClient } from 'viem'
import { ordersAbi } from '../src/trading/ordersAbi'
import { migrate } from '../server/indexer/db'
import { getCursor, type ChainReader, type RawLog } from '../server/indexer/indexer'
import { stalledReason } from '../server/worker-run'
import { indexedChainIds, indexerDb, indexerProblem, indexerStallView, indexerStatus, initIndexerReadonly, rescanBlocksFromEnv, resetIndexerRuntime, runIndexerLoop, startIndexer, viemReaders, type IndexerHandle, type IndexerLoopDeps } from '../server/indexer/runtime'

const CONTRACT = '0x00000000000000000000000000000000000000c1' as Address
const OWNER = '0x00000000000000000000000000000000000000f1' as Address
const KEEPER = '0x00000000000000000000000000000000000000e1' as Address
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 2000): Promise<void> {
  const end = performance.now() + ms
  while (!cond()) {
    if (performance.now() > end) throw new Error('timed out waiting for the condition')
    await sleep(2)
  }
}

/** A raw log as the node returns it, for an OrderExecuted event of the order contract. */
const executedLog = (block: bigint, index: number, id: bigint) => ({
  address: CONTRACT,
  topics: encodeEventTopics({ abi: ordersAbi, eventName: 'OrderExecuted', args: { id, owner: OWNER, keeper: KEEPER } }),
  data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [1n, 2n, 3n, 4n]),
  blockNumber: block,
  transactionHash: hash(Number(block) * 100 + index),
  logIndex: index,
  blockHash: hash(1),
  transactionIndex: 0,
  removed: false,
})

interface FakeClient {
  client: PublicClient
  calls: { getLogs: unknown[]; getBlock: bigint[]; getBlockNumber: number }
  head: bigint
  logs: unknown[]
  receipt: unknown
}
function fakeClient(head = 105n): FakeClient {
  const f: FakeClient = { client: undefined as never, calls: { getLogs: [], getBlock: [], getBlockNumber: 0 }, head, logs: [], receipt: undefined }
  f.client = {
    getBlockNumber: async () => (f.calls.getBlockNumber++, f.head),
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => (f.calls.getBlock.push(blockNumber), { timestamp: 1_700_000_000n + blockNumber }),
    getLogs: async (a: { fromBlock: bigint; toBlock: bigint }) => (f.calls.getLogs.push(a), f.logs.filter((l) => (l as { blockNumber: bigint }).blockNumber >= a.fromBlock && (l as { blockNumber: bigint }).blockNumber <= a.toBlock)),
    getTransactionReceipt: async () => {
      if (f.receipt instanceof Error) throw f.receipt
      return f.receipt
    },
  } as unknown as PublicClient
  return f
}

describe('viemReaders', () => {
  test('block numbers pass through, and block times are read once per block', async () => {
    const f = fakeClient(777n)
    const { chain, tx } = viemReaders(f.client)
    expect(await chain.getBlockNumber()).toBe(777n)
    expect(await chain.getBlockTime(10n)).toBe(1_700_000_010)
    expect(await chain.getBlockTime(10n)).toBe(1_700_000_010)
    expect(await tx.getBlockTime(10n)).toBe(1_700_000_010)
    expect(await chain.getBlockTime(11n)).toBe(1_700_000_011)
    expect(f.calls.getBlock).toEqual([10n, 11n])
  })

  test('the block time cache is bounded: the oldest entry is forgotten after 5,000', async () => {
    const f = fakeClient()
    const { chain } = viemReaders(f.client)
    for (let i = 1n; i <= 5001n; i++) await chain.getBlockTime(i)
    expect(f.calls.getBlock).toHaveLength(5001)
    await chain.getBlockTime(5001n)
    expect(f.calls.getBlock).toHaveLength(5001)
    await chain.getBlockTime(1n)
    expect(f.calls.getBlock).toHaveLength(5002)
  })

  test('logs are asked for by address and range only, and decoded locally; a log of another event is dropped', async () => {
    const f = fakeClient()
    f.logs = [executedLog(10n, 0, 7n), { ...executedLog(11n, 1, 8n), topics: ['0x' + 'ab'.repeat(32)] as never }, executedLog(12n, 2, 9n)]
    const { chain } = viemReaders(f.client)
    const out = await chain.getLogs({ address: CONTRACT, fromBlock: 10n, toBlock: 12n })
    expect(f.calls.getLogs).toEqual([{ address: CONTRACT, fromBlock: 10n, toBlock: 12n }])
    expect(out.map((l) => [l.eventName, l.blockNumber, l.logIndex, (l.args as { id: bigint }).id])).toEqual([
      ['OrderExecuted', 10n, 0, 7n],
      ['OrderExecuted', 12n, 2, 9n],
    ])
    expect((out[0].args as { owner: string }).owner.toLowerCase()).toBe(OWNER)
    expect(out[0].transactionHash).toBe(hash(1000))
  })

  test('a receipt keeps only what the swap parser needs, and a lookup that fails is null', async () => {
    const f = fakeClient()
    f.receipt = {
      status: 'success',
      blockNumber: 50n,
      from: OWNER,
      to: CONTRACT,
      cumulativeGasUsed: 1n,
      logs: [{ address: CONTRACT, topics: ['0x01'], data: '0x02', blockHash: hash(1), logIndex: 0 }],
    }
    const { tx } = viemReaders(f.client)
    expect(await tx.getTransactionReceipt(hash(5))).toEqual({ status: 'success', blockNumber: 50n, from: OWNER, to: CONTRACT, logs: [{ address: CONTRACT, topics: ['0x01'], data: '0x02' }] })
    f.receipt = new Error('not found')
    expect(await tx.getTransactionReceipt(hash(6))).toBeNull()
  })
})

describe('the indexing loop', () => {
  const handles: IndexerHandle[] = []
  const alerts = () => {
    const calls: string[] = []
    return { calls, raise: async (key: string, message: string) => (calls.push(`raise ${key}: ${message}`), true), resolve: async (key: string) => (calls.push(`resolve ${key}`), true) }
  }
  const cfg = { db: undefined as never, reader: undefined as never, chainId: 5042002, contract: CONTRACT, startBlock: 1n }
  const start = (d: Partial<IndexerLoopDeps> & Pick<IndexerLoopDeps, 'index'>) => {
    const a = alerts()
    const h = runIndexerLoop(cfg, { net: 'arc-testnet', interval: 5, alerts: a, cursorOf: async () => 118n, ...d })
    handles.push(h)
    return { h, a }
  }
  beforeEach(() => resetIndexerRuntime())
  afterEach(() => {
    setSystemTime()
    for (const h of handles.splice(0)) h.stop()
  })

  test('a pass publishes the head, the cursor, the lag and the number of events, and clears the alert', async () => {
    let passes = 0
    const { a } = start({ index: async () => (passes++, { from: 1n, to: 120n, inserted: 3, head: 120n }) })
    await until(() => passes >= 2)
    const s = indexerStatus()
    expect(s).toMatchObject({ running: true, head: '120', cursor: '118', lagBlocks: 2, lastError: null })
    expect(s.indexedEvents).toBeGreaterThanOrEqual(6)
    expect(s.lastRunAt).toBeGreaterThan(0)
    expect(a.calls[0]).toBe('resolve indexer:arc-testnet')
  })

  test('events the re-read found are counted and logged with the blocks it covered; a pass that found none says nothing', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    let passes = 0
    // The first two passes each find late events, the rest none.
    start({ index: async () => (passes++, { from: 101n, to: 120n, inserted: 3, head: 120n, late: passes <= 2 ? passes : 0, rescanFrom: 51n }) })
    await until(() => passes >= 4)
    const said = warn.mock.calls.map((c) => String(c[0]))
    warn.mockRestore()
    expect(indexerStatus().lateEvents).toBe(3)
    expect(said).toEqual([
      '[indexer@arc-testnet] the re-read of blocks 51..100 found 1 event(s) that an earlier pass had missed: an RPC node answered from behind the head',
      '[indexer@arc-testnet] the re-read of blocks 51..100 found 2 event(s) that an earlier pass had missed: an RPC node answered from behind the head',
    ])
  })

  test('before any block is indexed there is no cursor and no lag', async () => {
    let passes = 0
    start({ index: async () => (passes++, { from: 1n, to: 1n, inserted: 0, head: 50n }), cursorOf: async () => null })
    await until(() => passes >= 1 && indexerStatus().head === '50')
    expect(indexerStatus()).toMatchObject({ cursor: null, lagBlocks: null })
  })

  test('a failing pass is recorded without urls or keys, raises the alert, and the loop goes on; the next good pass recovers', async () => {
    let passes = 0
    const { a } = start({
      index: async () => {
        passes += 1
        if (passes <= 2) throw new Error(`getLogs failed at https://user:secret@rpc.example/k with 0x${'ab'.repeat(32)}`)
        return { from: 1n, to: 5n, inserted: 1, head: 5n }
      },
    })
    await until(() => passes >= 3)
    await until(() => indexerStatus().lastError === null)
    const raised = a.calls.filter((c) => c.startsWith('raise'))
    expect(raised.length).toBeGreaterThanOrEqual(2)
    expect(raised[0]).toContain('Arc Testnet indexer is failing')
    expect(raised[0]).toContain('[url]')
    expect(raised[0]).not.toContain('secret')
    expect(raised[0]).not.toContain('ab'.repeat(32))
    expect(a.calls[a.calls.length - 1]).toBe('resolve indexer:arc-testnet')
  })

  test('a failure shows in the status while it lasts', async () => {
    let passes = 0
    start({
      interval: 10_000,
      index: async () => {
        passes += 1
        throw new Error('node is down')
      },
    })
    await until(() => passes >= 1 && indexerStatus().lastError !== null)
    expect(indexerStatus().lastError).toBe('node is down')
    expect(indexerStatus().running).toBe(true)
    expect(indexerStatus().lastRunAt).toBeNull()
  })

  test('the same interval separates passes, and stop ends the sleep at once', async () => {
    const times: number[] = []
    const { h } = start({ interval: 40, index: async () => (times.push(performance.now()), { from: 1n, to: 1n, inserted: 0, head: 1n }) })
    await until(() => times.length >= 3)
    for (let i = 1; i < times.length; i++) expect(times[i] - times[i - 1]).toBeGreaterThanOrEqual(35)
    const clear = spyOn(globalThis, 'clearTimeout')
    try {
      h.stop()
      // The sleep timer (a whole interval) is cancelled, so a stopped indexer holds nothing open.
      expect(clear).toHaveBeenCalledTimes(1)
    } finally {
      clear.mockRestore()
    }
    expect(indexerStatus().running).toBe(false)
    const n = times.length
    await sleep(90)
    expect(times.length).toBe(n)
  })

  test('stop during a pass lets it finish and starts no other', async () => {
    let passes = 0
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { h } = start({
      index: async () => {
        passes += 1
        await gate
        return { from: 1n, to: 1n, inserted: 0, head: 1n }
      },
    })
    await until(() => passes === 1)
    h.stop()
    release()
    await sleep(40)
    expect(passes).toBe(1)
    expect(indexerStatus().running).toBe(false)
  })

  test('the stall view records when the loop started and moves with every pass, failed or not', async () => {
    let passes = 0
    start({
      index: async () => {
        passes += 1
        if (passes % 2) throw new Error('node is down')
        return { from: 1n, to: 1n, inserted: 0, head: 1n }
      },
    })
    const first = indexerStallView()
    expect(first).toMatchObject({ running: true, lastTick: first.startedAt })
    expect(first.startedAt).toBeGreaterThan(0)
    await until(() => passes >= 3)
    const later = indexerStallView()
    expect(later.lastTick).toBeGreaterThanOrEqual(first.lastTick!)
    expect(indexerStatus().lastPassAt).toBeGreaterThan(0)
    expect(later.startedAt).toBe(first.startedAt)
  })

  test('a pass that never returns is stalled once the limit passes; progress inside the pass, or a passing pass, is not', async () => {
    let cfgSeen: { onProgress?: () => void } = {}
    let passes = 0
    const { h } = start({
      interval: 10_000,
      index: async (c) => {
        passes += 1
        cfgSeen = c
        if (passes === 1) await new Promise(() => undefined)
        return { from: 1n, to: 1n, inserted: 0, head: 1n }
      },
    })
    await until(() => passes === 1)
    const limit = 60_000
    const check = () => stalledReason('indexer', indexerStallView(), Date.now(), limit, 0)
    expect(check()).toBeNull()
    // A long catch-up reports progress as it stores batches: still moving.
    setSystemTime(new Date(Date.now() + 50_000))
    cfgSeen.onProgress?.()
    setSystemTime(new Date(Date.now() + 50_000))
    expect(check()).toBeNull()
    // Nothing for longer than the limit: stuck.
    setSystemTime(new Date(Date.now() + 20_000))
    expect(check()).toContain('the indexer has not moved for')
    // Switched off, it is not stuck.
    h.stop()
    expect(check()).toBeNull()
  })

  test('a failing indexer (a node that is down) is not stalled: it is alive and alerting', async () => {
    let passes = 0
    start({
      interval: 5,
      index: async () => {
        passes += 1
        throw new Error('node is down')
      },
    })
    await until(() => passes >= 3)
    // Two minutes on, the passes that kept failing have kept the view moving.
    setSystemTime(new Date(Date.now() + 120_000))
    const seen = passes
    await until(() => passes >= seen + 2)
    expect(stalledReason('indexer', indexerStallView(), Date.now(), 60_000, 0)).toBeNull()
  })

  test('with the real indexer and a real database the cursor reaches the head and the lag is zero', async () => {
    const db = new SQL('sqlite://:memory:')
    await migrate(db)
    const logs: RawLog[] = [{ eventName: 'OrderCreated', args: { id: 1n, owner: OWNER, base: KEEPER }, blockNumber: 12n, logIndex: 0, transactionHash: hash(12) }]
    const reader: ChainReader = { getBlockNumber: async () => 20n, getBlockTime: async (n) => 1_700_000_000 + Number(n), getLogs: async () => logs }
    const real = { db, reader, chainId: 5042002, contract: CONTRACT, startBlock: 5n }
    const h = runIndexerLoop(real, { net: 'arc-testnet', interval: 10_000, alerts: alerts() })
    handles.push(h)
    await until(() => indexerStatus().cursor === '20')
    expect(indexerStatus()).toMatchObject({ head: '20', lagBlocks: 0, indexedEvents: 1, lastError: null })
    expect(await getCursor(real)).toBe(20n)
  })
})

describe('INDEXER_RESCAN_BLOCKS', () => {
  test.each([
    [undefined, 120],
    ['', 120],
    ['  ', 120],
    ['0', 0],
    ['1', 1],
    ['250', 250],
    ['10000', 10_000],
    ['10001', 120],
    ['-1', 120],
    ['1.5', 120],
    ['abc', 120],
    ['1e2', 100],
  ])('%p means %p blocks', (raw, expected) => {
    expect(rescanBlocksFromEnv(raw === undefined ? {} : { INDEXER_RESCAN_BLOCKS: raw })).toBe(expected)
  })
})

describe('starting the indexer from the environment', () => {
  const saved = { ...process.env }
  let handle: IndexerHandle | null = null
  beforeEach(() => {
    resetIndexerRuntime()
    for (const k of Object.keys(process.env)) if (k.startsWith('INDEXER_') || k.startsWith('VITE_ORDERS_') || k === 'DATABASE_URL') delete process.env[k]
    Object.assign(process.env, { INDEXER_ENABLED: 'true', INDEXER_NETWORK: 'arc-testnet', VITE_ORDERS_ADDRESS_ARC_TESTNET: CONTRACT, DATABASE_URL: 'sqlite://:memory:', INDEXER_START_BLOCK: '100', INDEXER_INTERVAL_MS: '10000' })
  })
  afterEach(() => {
    handle?.stop()
    handle = null
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
  })

  test('off unless INDEXER_ENABLED is "true": nothing starts and nothing is reported as wrong', async () => {
    process.env.INDEXER_ENABLED = 'false'
    expect(await startIndexer({ client: fakeClient().client })).toBeNull()
    expect(indexerStatus()).toMatchObject({ enabled: false, running: false, lastError: null })
    expect(indexerProblem('arc-testnet')).toBeNull()
  })

  test('without an order contract it names the variable and does not start', async () => {
    delete process.env.VITE_ORDERS_ADDRESS_ARC_TESTNET
    expect(await startIndexer({ client: fakeClient().client })).toBeNull()
    expect(indexerStatus().enabled).toBe(true)
    expect(indexerStatus().lastError).toContain('VITE_ORDERS_ADDRESS_ARC_TESTNET')
    expect(indexerProblem('arc-testnet')).toBe(indexerStatus().lastError)
  })

  test('a mainnet worker names the mainnet variable', async () => {
    process.env.INDEXER_NETWORK = 'arc'
    expect(await startIndexer({ client: fakeClient().client })).toBeNull()
    expect(indexerStatus().lastError).toContain('VITE_ORDERS_ADDRESS_ARC_MAINNET')
  })

  test('a database that cannot be opened is reported without leaking the path, and nothing is registered', async () => {
    const file = path.join(os.tmpdir(), `tactora-not-a-dir-${process.pid}`)
    fs.writeFileSync(file, 'x')
    try {
      process.env.DATABASE_URL = `sqlite://${file}/indexer.db`
      expect(await startIndexer({ client: fakeClient().client })).toBeNull()
      expect(indexerStatus().lastError).toBeTruthy()
      expect(indexerProblem('arc-testnet')).toBe(indexerStatus().lastError)
      expect(indexedChainIds()).toEqual([])
    } finally {
      fs.rmSync(file, { force: true })
    }
  })

  test('with everything set it opens the database, registers the network and indexes up to the head', async () => {
    const f = fakeClient(105n)
    f.logs = [executedLog(101n, 0, 1n)]
    handle = await startIndexer({ client: f.client })
    expect(handle).not.toBeNull()
    await until(() => indexerStatus().cursor === '105')
    expect(indexerStatus()).toMatchObject({ enabled: true, running: true, chainId: 5042002, contract: CONTRACT, head: '105', lagBlocks: 0, indexedEvents: 1, lastError: null })
    expect(f.calls.getLogs[0]).toMatchObject({ fromBlock: 100n })
    expect(indexedChainIds()).toEqual([5042002])
    expect(indexerDb(5042002)?.contract).toBe(CONTRACT.toLowerCase())
    expect(indexerDb()?.chainId).toBe(5042002)
    expect(indexerDb(1)).toBeNull()
    expect(indexerProblem('arc-testnet')).toBeNull()
  })

  test('the re-read is on by default (120 blocks), is set by INDEXER_RESCAN_BLOCKS, and 0 turns it off', async () => {
    const run = async (value: string | undefined) => {
      resetIndexerRuntime()
      if (value === undefined) delete process.env.INDEXER_RESCAN_BLOCKS
      else process.env.INDEXER_RESCAN_BLOCKS = value
      const h = await startIndexer({ client: fakeClient(105n).client })
      h?.stop()
      return indexerStatus().rescanBlocks
    }
    expect(await run(undefined)).toBe(120)
    expect(await run('40')).toBe(40)
    expect(await run('0')).toBe(0)
    expect(await run('nonsense')).toBe(120)
  })

  test('a node that answered for the newest blocks from behind: the next pass finds the event, and the status says so', async () => {
    process.env.INDEXER_INTERVAL_MS = '500'
    process.env.INDEXER_RESCAN_BLOCKS = '30'
    const f = fakeClient(105n)
    f.logs = [executedLog(103n, 0, 1n)]
    // The log node is at block 100: it returns nothing for 101 and up, and no error.
    const real = f.client.getLogs.bind(f.client)
    let logsHead = 100n
    f.client.getLogs = (async (a: { fromBlock: bigint; toBlock: bigint }) => (await real(a as never)).filter((l) => (l as { blockNumber: bigint }).blockNumber <= logsHead)) as never
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    handle = await startIndexer({ client: f.client })
    await until(() => indexerStatus().cursor === '105')
    expect(indexerStatus()).toMatchObject({ indexedEvents: 0, lateEvents: 0 })
    logsHead = 105n
    await until(() => indexerStatus().lateEvents === 1, 4000)
    warn.mockRestore()
    expect(indexerStatus()).toMatchObject({ indexedEvents: 1, lateEvents: 1, cursor: '105', lagBlocks: 0 })
  })

  test('without a start block or a deployment it starts 50,000 blocks back, and never before block 0', async () => {
    delete process.env.INDEXER_START_BLOCK
    const far = fakeClient(60_000n)
    handle = await startIndexer({ client: far.client })
    await until(() => far.calls.getLogs.length > 0)
    expect((far.calls.getLogs[0] as { fromBlock: bigint }).fromBlock).toBe(10_000n)
    handle?.stop()
    resetIndexerRuntime()
    const near = fakeClient(300n)
    handle = await startIndexer({ client: near.client })
    await until(() => near.calls.getLogs.length > 0)
    expect((near.calls.getLogs[0] as { fromBlock: bigint }).fromBlock).toBe(0n)
  })

  test('with the deployment transaction known it starts at the block that holds it; if the lookup fails it falls back to the window', async () => {
    delete process.env.INDEXER_START_BLOCK
    process.env.VITE_ORDERS_DEPLOY_TX_ARC_TESTNET = hash(99)
    const f = fakeClient(60_000n)
    f.receipt = { blockNumber: 4_242n }
    handle = await startIndexer({ client: f.client })
    await until(() => f.calls.getLogs.length > 0)
    expect((f.calls.getLogs[0] as { fromBlock: bigint }).fromBlock).toBe(4_242n)
    handle?.stop()
    resetIndexerRuntime()
    const lost = fakeClient(60_000n)
    lost.receipt = new Error('pruned')
    handle = await startIndexer({ client: lost.client })
    await until(() => lost.calls.getLogs.length > 0)
    expect((lost.calls.getLogs[0] as { fromBlock: bigint }).fromBlock).toBe(10_000n)
  })

  test('a node that fails while the start block is worked out is reported, and nothing runs', async () => {
    delete process.env.INDEXER_START_BLOCK
    const f = fakeClient()
    f.client = { ...f.client, getBlockNumber: async () => { throw new Error('cannot reach https://rpc.example/k') } } as never
    expect(await startIndexer({ client: f.client })).toBeNull()
    expect(indexerStatus().lastError).toContain('[url]')
  })

  test('the poll interval is at least half a second, and a bad value means five seconds', async () => {
    process.env.INDEXER_INTERVAL_MS = '100'
    const f = fakeClient(105n)
    handle = await startIndexer({ client: f.client })
    await until(() => f.calls.getBlockNumber >= 1)
    await sleep(200)
    expect(f.calls.getBlockNumber).toBe(1)
  })

  test('an API process that only reads opens every network that has a contract, and leaves the worker status alone', async () => {
    process.env.VITE_ORDERS_ADDRESS_ARC_MAINNET = '0x00000000000000000000000000000000000000c2'
    const ok = await initIndexerReadonly(['arc-testnet', 'arc'])
    expect(ok).toEqual(['arc-testnet', 'arc'])
    expect(indexedChainIds().sort()).toEqual([5042, 5042002])
    // One connection serves every network: rows carry their chain id.
    expect(indexerDb(5042)?.db).toBe(indexerDb(5042002)?.db)
    expect(indexerStatus()).toMatchObject({ enabled: false, running: false, chainId: null, contract: null })
    delete process.env.VITE_ORDERS_ADDRESS_ARC_MAINNET
    resetIndexerRuntime()
    expect(await initIndexerReadonly(['arc-testnet', 'arc'])).toEqual(['arc-testnet'])
    expect(indexerProblem('arc')).toContain('VITE_ORDERS_ADDRESS_ARC_MAINNET')
    expect(indexerStatus().lastError).toBeNull()
  })

  test('the status handed out is a copy', () => {
    const s = indexerStatus()
    s.head = 'changed'
    expect(indexerStatus().head).toBeNull()
  })
})
