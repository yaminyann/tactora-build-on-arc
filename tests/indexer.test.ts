import { describe, expect, test } from 'bun:test'
import { SQL } from 'bun'
import { encodeAbiParameters, encodeEventTopics, encodeFunctionData, erc20Abi, pad, parseAbi, type Address, type Hex } from 'viem'
import { entryPoint07Abi, entryPoint07Address } from 'viem/account-abstraction'
import { migrate } from '../server/indexer/db'
import { eventId, getCursor, indexOnce, type ChainReader, type RawLog } from '../server/indexer/indexer'
import { clampLimit, eventCounts, historyFor, swapCount, swapsFor, validOwner } from '../server/indexer/queries'
import { deriveSwap, deriveUserOpSwaps, recordSwap, type ReceiptLike, type TxReader } from '../server/indexer/swaps'
import { swapTargetsFor } from '../server/gateway/targets'

const CONTRACT = '0x259d5810aadfde23ac193dce84e6462025cea02c' as Address
const ALICE = '0x00000000000000000000000000000000000a11ce' as Address
const BOB = '0x0000000000000000000000000000000000000b0b' as Address
const ROUTER = '0x6812943fc8cf6acf9a098cbabb2277112d77a93f' as Address
const USDC = '0x3600000000000000000000000000000000000000' as Address
const TBTC = '0x661bf226688f011115a84f5a1243ca6b467c8dfe' as Address

async function freshDb() {
  const db = new SQL('sqlite://:memory:')
  await migrate(db)
  return db
}

const hash = (n: number) => (`0x${n.toString(16).padStart(64, '0')}`) as Hex

function log(block: number, idx: number, eventName: string, args: Record<string, unknown>): RawLog {
  return { eventName, args, blockNumber: BigInt(block), logIndex: idx, transactionHash: hash(block * 100 + idx) }
}

function reader(head: bigint, logs: RawLog[], opts: { maxRange?: bigint; calls?: { from: bigint; to: bigint }[] } = {}): ChainReader {
  return {
    getBlockNumber: async () => head,
    getBlockTime: async (n) => 1_700_000_000 + Number(n),
    getLogs: async ({ fromBlock, toBlock }) => {
      opts.calls?.push({ from: fromBlock, to: toBlock })
      if (opts.maxRange !== undefined && toBlock - fromBlock + 1n > opts.maxRange) throw new Error('range too large')
      return logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock)
    },
  }
}

const LOGS: RawLog[] = [
  log(10, 0, 'OrderCreated', { id: 1n, owner: ALICE, base: TBTC, createdAt: 123 }),
  log(12, 1, 'OrderExecuted', { id: 1n, owner: ALICE, amountIn: 5_000_000n, net: 12_345_678_901_234_567_890n, keeperFee: 1n }),
  log(12, 2, 'OrderCreated', { id: 2n, owner: BOB, base: TBTC }),
  log(15, 0, 'DcaCompleted', { id: 3n }),
]

describe('indexer progress', () => {
  test('is reported after the head is read and after each batch is stored, so a long catch-up shows as moving', async () => {
    const db = await freshDb()
    let calls = 0
    const cfg = { db, reader: reader(20n, LOGS), chainId: 5042002, contract: CONTRACT, startBlock: 5n, batch: 5, onProgress: () => void (calls += 1) }
    await indexOnce(cfg)
    // The head, then the batches 5-9, 10-14, 15-19 and 20.
    expect(calls).toBe(5)
  })

  test('is not reported by a pass that has nothing to do beyond reading the head', async () => {
    const db = await freshDb()
    let calls = 0
    const cfg = { db, reader: reader(4n, []), chainId: 5042002, contract: CONTRACT, startBlock: 5n, onProgress: () => void (calls += 1) }
    await indexOnce(cfg)
    expect(calls).toBe(1)
  })
})

/**
 * The RPC pool answers request by request, so the head can come from one node and the logs from another. `logsHead` is how far
 * the node that answers getLogs has got: it returns what it has up to there and no error for a range that reaches past it.
 */
function laggingReader(chain: RawLog[], node: { head: bigint; logsHead: bigint; calls?: { from: bigint; to: bigint }[]; failOnCall?: number }): ChainReader {
  let n = 0
  return {
    getBlockNumber: async () => node.head,
    getBlockTime: async (b) => 1_700_000_000 + Number(b),
    getLogs: async ({ fromBlock, toBlock }) => {
      n += 1
      node.calls?.push({ from: fromBlock, to: toBlock })
      if (node.failOnCall === n) throw new Error('rpc down')
      return chain.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock && l.blockNumber <= node.logsHead)
    },
  }
}

describe('a node that answered for the newest blocks from behind the head', () => {
  const created = (block: number, id: bigint) => log(block, 0, 'OrderCreated', { id, owner: ALICE, base: TBTC })
  const count = async (db: SQL) => Object.values(await eventCounts(db, 5042002)).reduce((a, b) => a + b, 0)
  const setup = async (window: number | undefined, chain: RawLog[], node: { head: bigint; logsHead: bigint; calls?: { from: bigint; to: bigint }[]; failOnCall?: number }) => {
    const db = await freshDb()
    const cfg = { db, reader: laggingReader(chain, node), chainId: 5042002, contract: CONTRACT, startBlock: 900n, rescanBlocks: window }
    return { db, cfg }
  }

  test('without a re-read the event is lost for good: the cursor moved past a block whose logs were never seen', async () => {
    const chain = [created(950, 1n), created(995, 2n)]
    const node = { head: 1000n, logsHead: 990n }
    const { db, cfg } = await setup(undefined, chain, node)
    await indexOnce(cfg)
    expect(await getCursor(cfg)).toBe(1000n)
    expect(await count(db)).toBe(1)
    // The lagging node catches up. The next pass starts after the cursor and never looks at block 995.
    node.head = 1010n
    node.logsHead = 1010n
    await indexOnce(cfg)
    expect(await count(db)).toBe(1)
  })

  test('with a re-read the event turns up on the next pass, once, and is counted as late', async () => {
    const chain = [created(950, 1n), created(995, 2n)]
    const node = { head: 1000n, logsHead: 990n }
    const { db, cfg } = await setup(50, chain, node)
    const first = await indexOnce(cfg)
    expect(first).toMatchObject({ inserted: 1, late: 0, rescanFrom: null })
    node.head = 1010n
    node.logsHead = 1010n
    const second = await indexOnce(cfg)
    expect(second).toMatchObject({ inserted: 1, late: 1, from: 1001n, rescanFrom: 951n, head: 1010n })
    expect(await count(db)).toBe(2)
    // A third pass finds nothing new and nothing late, and the rows are not duplicated.
    const third = await indexOnce(cfg)
    expect(third).toMatchObject({ inserted: 0, late: 0 })
    expect(await count(db)).toBe(2)
  })

  test('an event that is new but not late is not counted as late', async () => {
    const chain = [created(1005, 3n)]
    const node = { head: 1000n, logsHead: 1000n }
    const { cfg } = await setup(50, chain, node)
    await indexOnce(cfg)
    node.head = 1010n
    node.logsHead = 1010n
    expect(await indexOnce(cfg)).toMatchObject({ inserted: 1, late: 0 })
  })

  test('the re-read covers exactly the window: the first block of it is read, the block before it is not', async () => {
    const chain = [created(950, 1n), created(951, 2n)]
    const node = { head: 1000n, logsHead: 940n }
    const { db, cfg } = await setup(50, chain, node)
    await indexOnce(cfg)
    expect(await count(db)).toBe(0)
    node.logsHead = 1000n
    // The cursor is 1000: with 50 blocks the pass reads 951 to 1000.
    const r = await indexOnce(cfg)
    expect(r.rescanFrom).toBe(951n)
    expect(await count(db)).toBe(1)
    expect(r.late).toBe(1)
  })

  test('the block at the cursor itself counts as late when it was missed', async () => {
    const chain = [created(1000, 1n)]
    const node = { head: 1000n, logsHead: 999n }
    const { db, cfg } = await setup(10, chain, node)
    await indexOnce(cfg)
    expect(await count(db)).toBe(0)
    node.logsHead = 1000n
    expect(await indexOnce(cfg)).toMatchObject({ inserted: 1, late: 1 })
  })

  test('a window of one block reads the block at the head again', async () => {
    const calls: { from: bigint; to: bigint }[] = []
    const node = { head: 1000n, logsHead: 1000n, calls }
    const { cfg } = await setup(1, [], node)
    await indexOnce(cfg)
    calls.length = 0
    await indexOnce(cfg)
    expect(calls).toEqual([{ from: 1000n, to: 1000n }])
  })

  test('a pass with nothing new still reads the window once, and stores nothing', async () => {
    const calls: { from: bigint; to: bigint }[] = []
    const node = { head: 1000n, logsHead: 1000n, calls }
    const { cfg } = await setup(30, [], node)
    await indexOnce(cfg)
    calls.length = 0
    const r = await indexOnce(cfg)
    expect(calls).toEqual([{ from: 971n, to: 1000n }])
    expect(r).toMatchObject({ inserted: 0, late: 0, from: 1001n, rescanFrom: 971n })
  })

  test('the first pass reads from the start block and re-reads nothing', async () => {
    const calls: { from: bigint; to: bigint }[] = []
    const { cfg } = await setup(500, [], { head: 1000n, logsHead: 1000n, calls })
    const r = await indexOnce(cfg)
    expect(calls[0].from).toBe(900n)
    expect(r.rescanFrom).toBeNull()
  })

  test('the re-read never goes below the start block', async () => {
    const calls: { from: bigint; to: bigint }[] = []
    const node = { head: 920n, logsHead: 920n, calls }
    const { cfg } = await setup(500, [], node)
    await indexOnce(cfg)
    calls.length = 0
    node.head = 925n
    const r = await indexOnce(cfg)
    expect(calls[0].from).toBe(900n)
    expect(r.rescanFrom).toBe(900n)
  })

  test('a start block above the cursor changes nothing: the pass goes on from the block after the cursor', async () => {
    const calls: { from: bigint; to: bigint }[] = []
    const node = { head: 1000n, logsHead: 1000n, calls }
    const { db, cfg } = await setup(100, [], node)
    await indexOnce(cfg)
    calls.length = 0
    node.head = 1010n
    await indexOnce({ ...cfg, startBlock: 1005n })
    expect(calls[0].from).toBe(1001n)
    expect(await getCursor({ db, chainId: 5042002, contract: CONTRACT })).toBe(1010n)
  })

  test('the cursor never moves back, even when a batch of the re-read part is stored and a later batch fails', async () => {
    const chain = [created(960, 1n)]
    const node = { head: 1000n, logsHead: 1000n, failOnCall: undefined as number | undefined }
    const { cfg } = await setup(50, chain, node)
    await indexOnce(cfg)
    expect(await getCursor(cfg)).toBe(1000n)
    node.head = 1020n
    // Small batches: 951-960 is stored (it is below the cursor), then every call fails, down to a single block.
    let calls = 0
    const failing: ChainReader = { ...laggingReader(chain, node), getLogs: async (a) => (++calls >= 2 ? Promise.reject(new Error('rpc down')) : laggingReader(chain, node).getLogs(a)) }
    await expect(indexOnce({ ...cfg, reader: failing, batch: 10 })).rejects.toThrow('rpc down')
    expect(await getCursor(cfg)).toBe(1000n)
  })

  test('a head behind the cursor reads only what is at or before it, and leaves the cursor alone', async () => {
    const calls: { from: bigint; to: bigint }[] = []
    const node = { head: 1000n, logsHead: 1000n, calls }
    const { cfg } = await setup(20, [], node)
    await indexOnce(cfg)
    calls.length = 0
    node.head = 990n
    const r = await indexOnce(cfg)
    expect(calls).toEqual([{ from: 981n, to: 990n }])
    expect(r).toMatchObject({ to: 990n, inserted: 0 })
    expect(await getCursor(cfg)).toBe(1000n)
  })

  test('a head more than a window behind the cursor reads nothing', async () => {
    const calls: { from: bigint; to: bigint }[] = []
    const node = { head: 1000n, logsHead: 1000n, calls }
    const { cfg } = await setup(5, [], node)
    await indexOnce(cfg)
    calls.length = 0
    node.head = 990n
    const r = await indexOnce(cfg)
    expect(calls).toEqual([])
    expect(r).toMatchObject({ inserted: 0, late: 0, rescanFrom: null })
    expect(await getCursor(cfg)).toBe(1000n)
  })

  test.each([[-5], [Number.NaN], [Number.POSITIVE_INFINITY], [0], [0.4]])('a window of %p blocks means no re-read', async (window) => {
    const calls: { from: bigint; to: bigint }[] = []
    const node = { head: 1000n, logsHead: 1000n, calls }
    const { cfg } = await setup(window, [], node)
    await indexOnce(cfg)
    calls.length = 0
    node.head = 1010n
    await indexOnce(cfg)
    expect(calls[0].from).toBe(1001n)
  })

  test('progress is still reported after the head and after each stored batch', async () => {
    let n = 0
    const node = { head: 1000n, logsHead: 1000n }
    const { cfg } = await setup(30, [], node)
    await indexOnce(cfg)
    n = 0
    await indexOnce({ ...cfg, onProgress: () => void (n += 1) })
    // The head, then the one batch that re-reads the window.
    expect(n).toBe(2)
  })
})

describe('indexer', () => {
  test('indexes from the start block, stores bigints losslessly, and sets the cursor', async () => {
    const db = await freshDb()
    const cfg = { db, reader: reader(20n, LOGS), chainId: 5042002, contract: CONTRACT, startBlock: 5n }
    const r = await indexOnce(cfg)
    expect(r.inserted).toBe(4)
    expect(await getCursor(cfg)).toBe(20n)
    const rows = await historyFor(db, { chainId: 5042002, owner: ALICE, limit: 10 })
    expect(rows.map((x) => x.name)).toEqual(['OrderExecuted', 'OrderCreated'])
    expect((rows[0].args as { net: string }).net).toBe('12345678901234567890')
    expect(rows[0].blockTime).toBe(1_700_000_012)
    expect(rows[0].itemId).toBe('1')
  })

  test('is idempotent: a re-run or a lowered cursor never duplicates rows', async () => {
    const db = await freshDb()
    const cfg = { db, reader: reader(20n, LOGS), chainId: 5042002, contract: CONTRACT, startBlock: 0n }
    await indexOnce(cfg)
    expect((await indexOnce(cfg)).inserted).toBe(0)
    await db`update meta set value = ${'0'}`
    expect((await indexOnce(cfg)).inserted).toBe(0)
    expect(Object.values(await eventCounts(db, 5042002)).reduce((a, b) => a + b, 0)).toBe(4)
  })

  test('picks up new blocks on the next run', async () => {
    const db = await freshDb()
    const logs = [...LOGS]
    const first = { db, reader: reader(20n, logs), chainId: 5042002, contract: CONTRACT, startBlock: 0n }
    await indexOnce(first)
    logs.push(log(25, 0, 'OrderCancelled', { id: 2n, owner: BOB, refund: 1n }))
    const second = { ...first, reader: reader(30n, logs) }
    const r = await indexOnce(second)
    expect(r.inserted).toBe(1)
    expect(r.from).toBe(21n)
  })

  test('splits the range into batches and shrinks them when the RPC rejects a range', async () => {
    const db = await freshDb()
    const calls: { from: bigint; to: bigint }[] = []
    const cfg = { db, reader: reader(40n, LOGS, { maxRange: 8n, calls }), chainId: 5042002, contract: CONTRACT, startBlock: 0n, batch: 32 }
    const r = await indexOnce(cfg)
    expect(r.inserted).toBe(4)
    expect(Math.max(...calls.filter((c) => c.to - c.from + 1n <= 8n).map((c) => Number(c.to - c.from + 1n)))).toBeLessThanOrEqual(8)
    expect(await getCursor(cfg)).toBe(40n)
  })

  test('a failing single-block range surfaces the error without advancing past it', async () => {
    const db = await freshDb()
    const bad: ChainReader = { ...reader(5n, []), getLogs: async () => { throw new Error('rpc down') } }
    const cfg = { db, reader: bad, chainId: 5042002, contract: CONTRACT, startBlock: 0n, batch: 4 }
    await expect(indexOnce(cfg)).rejects.toThrow('rpc down')
    expect(await getCursor(cfg)).toBeNull()
  })

  test('history pages newest first and is scoped to the owner and chain', async () => {
    const db = await freshDb()
    await indexOnce({ db, reader: reader(20n, LOGS), chainId: 5042002, contract: CONTRACT, startBlock: 0n })
    const page1 = await historyFor(db, { chainId: 5042002, owner: ALICE, limit: 1 })
    expect(page1).toHaveLength(1)
    const page2 = await historyFor(db, { chainId: 5042002, owner: ALICE, limit: 5, before: page1[0].blockNumber })
    expect(page2.map((x) => x.name)).toEqual(['OrderCreated'])
    expect(await historyFor(db, { chainId: 1, owner: ALICE, limit: 5 })).toEqual([])
    expect((await historyFor(db, { chainId: 5042002, owner: ALICE.toUpperCase().replace('0X', '0x') as Address, limit: 5 })).length).toBe(2)
  })

  test('event ids and query helpers', () => {
    expect(eventId(1, '0xABC', 2)).toBe('1:0xabc:2')
    expect(clampLimit(null)).toBe(50)
    expect(clampLimit('9999')).toBe(200)
    expect(clampLimit('0')).toBe(50)
    expect(validOwner(ALICE)).toBe(true)
    expect(validOwner('nope')).toBe(false)
  })
})

function transfer(token: Address, from: Address, to: Address, value: bigint) {
  return {
    address: token,
    topics: encodeEventTopics({ abi: erc20Abi, eventName: 'Transfer', args: { from, to } }) as Hex[],
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
  }
}

function receipt(over: Partial<ReceiptLike> = {}): ReceiptLike {
  return {
    status: 'success',
    blockNumber: 77n,
    from: ALICE,
    to: ROUTER,
    logs: [transfer(USDC, ALICE, ROUTER, 1_000_000n), transfer(TBTC, ROUTER, ALICE, 1_300n)],
    ...over,
  }
}

describe('swap verification', () => {
  test('derives the sold and bought token and amounts from the sender transfers', () => {
    const v = deriveSwap(receipt(), [ROUTER])
    expect(v.ok && v.swap).toMatchObject({ owner: ALICE.toLowerCase(), sellToken: USDC.toLowerCase(), sellAmount: 1_000_000n, buyToken: TBTC.toLowerCase(), buyAmount: 1_300n })
  })

  test('ignores the native gas-fee transfer Arc emits from its pseudo-address', () => {
    const gas = transfer('0xfffffffffffffffffffffffffffffffffffffffe' as Address, ALICE, BOB, 12_345_678_901_234_567n)
    const v = deriveSwap(receipt({ logs: [gas, transfer(USDC, ALICE, ROUTER, 1_000_000n), transfer(TBTC, '0x0000000000000000000000000000000000000000' as Address, ALICE, 1_300n)] }), [ROUTER])
    expect(v.ok && v.swap.sellToken).toBe(USDC.toLowerCase())
    expect(v.ok && v.swap.buyAmount).toBe(1_300n)
  })

  test('nets out a partial refund of the sold token', () => {
    const r = receipt({ logs: [transfer(USDC, ALICE, ROUTER, 1_000_000n), transfer(TBTC, ROUTER, ALICE, 1_300n), transfer(USDC, ROUTER, ALICE, 100_000n)] })
    const v = deriveSwap(r, [ROUTER])
    expect(v.ok && v.swap.sellAmount).toBe(900_000n)
  })

  test('rejects an unknown target, a reverted transaction and ambiguous transfers', () => {
    expect(deriveSwap(receipt({ to: BOB }), [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
    expect(deriveSwap(receipt({ to: null }), [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
    expect(deriveSwap(receipt({ status: 'reverted' }), [ROUTER])).toMatchObject({ ok: false, code: 'REVERTED' })
    expect(deriveSwap(receipt({ logs: [transfer(USDC, ALICE, ROUTER, 1n)] }), [ROUTER])).toMatchObject({ ok: false, code: 'UNRECOGNIZED_SWAP' })
    expect(deriveSwap(receipt({ logs: [transfer(USDC, ALICE, ROUTER, 1n), transfer(TBTC, ALICE, ROUTER, 1n), transfer(TBTC, ROUTER, ALICE, 1n)] }), [ROUTER])).toMatchObject({ ok: false, code: 'UNRECOGNIZED_SWAP' }) // a token sent and returned is not a swap
  })

  test('recording is stored once, queryable, and a forged hash cannot write anything', async () => {
    const db = await freshDb()
    const txReader: TxReader = {
      getTransactionReceipt: async (h) => (h === hash(1) ? receipt() : h === hash(2) ? receipt({ to: BOB }) : null),
      getBlockTime: async () => 1_700_000_077,
      getTransactionInput: async () => null,
    }
    const args = { chainId: 5042002, allowedTargets: [ROUTER] }
    expect((await recordSwap(db, txReader, { ...args, hash: hash(1) })).ok).toBe(true)
    expect((await recordSwap(db, txReader, { ...args, hash: hash(1) })).ok).toBe(true)
    expect(await swapCount(db, 5042002)).toBe(1)
    expect(await recordSwap(db, txReader, { ...args, hash: hash(2) })).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
    expect(await recordSwap(db, txReader, { ...args, hash: hash(3) })).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(await swapCount(db, 5042002)).toBe(1)
    const [row] = await swapsFor(db, { chainId: 5042002, owner: ALICE, limit: 5 })
    expect(row).toMatchObject({ sellAmount: '1000000', buyAmount: '1300', blockTime: 1_700_000_077 })
  })

  test('known swap targets per chain', () => {
    expect(swapTargetsFor(5042).length).toBeGreaterThanOrEqual(2)
    expect(swapTargetsFor(5042002).length).toBeGreaterThanOrEqual(1)
    expect(swapTargetsFor(1)).toEqual([])
  })
})

/** A passkey wallet is a smart account: its swap is a user operation inside a bundle sent to the ERC-4337 EntryPoint. */
describe('swap verification for passkey (ERC-4337) wallets', () => {
  const BUNDLER = '0x00000000000000000000000000000000000b0d1e' as Address
  const PAYMASTER = '0x0000000000000000000000000000000000009a5e' as Address
  const CAROL = '0x000000000000000000000000000000000000ca01' as Address
  const account = parseAbi(['function execute(address target, uint256 value, bytes data)', 'function executeBatch((address target, uint256 value, bytes data)[] calls)'])
  const swapData = '0xdeadbeef' as Hex
  const call = (target: Address, data: Hex = swapData, value = 0n) => encodeFunctionData({ abi: account, functionName: 'execute', args: [target, value, data] })
  const batch = (calls: { target: Address; value: bigint; data: Hex }[]) => encodeFunctionData({ abi: account, functionName: 'executeBatch', args: [calls] })
  const approve = (spender: Address) => encodeFunctionData({ abi: erc20Abi, functionName: 'approve', args: [spender, 1_000_000n] })

  const op = (sender: Address, callData: Hex, nonce = 7n) => ({
    sender, nonce, initCode: '0x' as Hex, callData, accountGasLimits: pad('0x'), preVerificationGas: 0n, gasFees: pad('0x'), paymasterAndData: '0x' as Hex, signature: '0x' as Hex,
  })
  const bundle = (...ops: ReturnType<typeof op>[]) => encodeFunctionData({ abi: entryPoint07Abi, functionName: 'handleOps', args: [ops, BUNDLER] })

  const epLog = (topics: unknown, data: Hex = '0x') => ({ address: entryPoint07Address, topics: topics as Hex[], data })
  const before = () => epLog(encodeEventTopics({ abi: entryPoint07Abi, eventName: 'BeforeExecution' }))
  const opDone = (sender: Address, success = true, nonce = 7n) =>
    epLog(
      encodeEventTopics({ abi: entryPoint07Abi, eventName: 'UserOperationEvent', args: { userOpHash: hash(9), sender, paymaster: PAYMASTER } }),
      encodeAbiParameters([{ type: 'uint256' }, { type: 'bool' }, { type: 'uint256' }, { type: 'uint256' }], [nonce, success, 1n, 1n]),
    )
  const swapLogs = (who: Address, usdc = 1_000_000n, btc = 1_300n) => [transfer(USDC, who, ROUTER, usdc), transfer(TBTC, ROUTER, who, btc)]
  const mined = (logs: ReceiptLike['logs']) => receipt({ from: BUNDLER, to: entryPoint07Address, logs })

  test('the swap belongs to the smart account, not to the bundler that sent the transaction', () => {
    const r = mined([before(), ...swapLogs(ALICE), opDone(ALICE)])
    expect(deriveSwap(r, [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' }) // the rule for a plain transaction cannot see it
    const v = deriveUserOpSwaps(r, bundle(op(ALICE, call(ROUTER))), [ROUTER])
    expect(v.ok && v.swaps).toEqual([{ owner: ALICE.toLowerCase(), target: ROUTER.toLowerCase(), sellToken: USDC.toLowerCase(), sellAmount: 1_000_000n, buyToken: TBTC.toLowerCase(), buyAmount: 1_300n, blockNumber: 77n }])
  })

  test('an approval and the swap in one batch count, a batch with any other call does not', () => {
    const r = mined([before(), ...swapLogs(ALICE), opDone(ALICE)])
    const approveAndSwap = batch([{ target: USDC, value: 0n, data: approve(ROUTER) }, { target: ROUTER, value: 0n, data: swapData }])
    expect(deriveUserOpSwaps(r, bundle(op(ALICE, approveAndSwap)), [ROUTER]).ok).toBe(true)
    const smuggled = batch([{ target: ROUTER, value: 0n, data: swapData }, { target: USDC, value: 0n, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [BOB, 1n] }) }])
    expect(deriveUserOpSwaps(r, bundle(op(ALICE, smuggled)), [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
    const approvesSomeoneElse = batch([{ target: USDC, value: 0n, data: approve(BOB) }, { target: ROUTER, value: 0n, data: swapData }])
    expect(deriveUserOpSwaps(r, bundle(op(ALICE, approvesSomeoneElse)), [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
    expect(deriveUserOpSwaps(r, bundle(op(ALICE, batch([{ target: USDC, value: 0n, data: approve(ROUTER) }]))), [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
  })

  test('only execution-phase logs of the operation count, so gas the account paid beforehand is left out', () => {
    const prefund = transfer(USDC, ALICE, PAYMASTER, 5_000n)
    const r = mined([prefund, before(), ...swapLogs(ALICE), opDone(ALICE)])
    const v = deriveUserOpSwaps(r, bundle(op(ALICE, call(ROUTER))), [ROUTER])
    expect(v.ok && v.swaps[0]?.sellAmount).toBe(1_000_000n)
  })

  test('each wallet in a bundle gets its own swap and nobody else is credited', () => {
    const other = [transfer(USDC, CAROL, BOB, 9n)]
    const r = mined([before(), ...swapLogs(ALICE), opDone(ALICE), ...other, opDone(CAROL), ...swapLogs(BOB, 2_000_000n, 2_600n), opDone(BOB)])
    const v = deriveUserOpSwaps(r, bundle(op(ALICE, call(ROUTER)), op(CAROL, call(USDC)), op(BOB, call(ROUTER))), [ROUTER])
    expect(v.ok && v.swaps.map((s) => [s.owner, s.sellAmount])).toEqual([[ALICE.toLowerCase(), 1_000_000n], [BOB.toLowerCase(), 2_000_000n]])
  })

  test('a failed operation, a reverted bundle, an unknown target and unreadable input record nothing', () => {
    const r = mined([before(), opDone(ALICE, false)])
    expect(deriveUserOpSwaps(r, bundle(op(ALICE, call(ROUTER))), [ROUTER])).toMatchObject({ ok: false, code: 'REVERTED' })
    const good = mined([before(), ...swapLogs(ALICE), opDone(ALICE)])
    expect(deriveUserOpSwaps({ ...good, status: 'reverted' }, bundle(op(ALICE, call(ROUTER))), [ROUTER])).toMatchObject({ ok: false, code: 'REVERTED' })
    expect(deriveUserOpSwaps(good, bundle(op(ALICE, call(BOB))), [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
    expect(deriveUserOpSwaps(good, '0x12345678', [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' })
    expect(deriveUserOpSwaps(good, bundle(op(ALICE, call(ROUTER), 8n)), [ROUTER])).toMatchObject({ ok: false, code: 'NOT_A_SWAP_TARGET' }) // no operation with that nonce
  })

  test('recording stores one row per wallet, once, and each wallet sees its own', async () => {
    const db = await freshDb()
    const r = mined([before(), ...swapLogs(ALICE), opDone(ALICE), ...swapLogs(BOB, 2_000_000n, 2_600n), opDone(BOB)])
    const input = bundle(op(ALICE, call(ROUTER)), op(BOB, call(ROUTER)))
    const txReader: TxReader = { getTransactionReceipt: async () => r, getBlockTime: async () => 1_700_000_077, getTransactionInput: async () => input }
    const args = { chainId: 5042002, allowedTargets: [ROUTER], hash: hash(5) }
    expect((await recordSwap(db, txReader, args)).ok).toBe(true)
    expect((await recordSwap(db, txReader, args)).ok).toBe(true)
    expect(await swapCount(db, 5042002)).toBe(2)
    expect((await swapsFor(db, { chainId: 5042002, owner: BOB, limit: 5 }))[0]).toMatchObject({ sellAmount: '2000000', buyAmount: '2600' })
    expect(await swapsFor(db, { chainId: 5042002, owner: BUNDLER, limit: 5 })).toEqual([])
    const unreadable = { ...txReader, getTransactionInput: async () => null }
    expect(await recordSwap(db, unreadable, { ...args, hash: hash(6) })).toMatchObject({ ok: false, code: 'NOT_FOUND' })
  })
})

describe('history is limited to the active contract', () => {
  const OLD = '0xa83efe842010dbd470dfe7cc210d61c4edd908aa' as Address

  test('a chain that moved to a new contract does not mix the old events into history or counts', async () => {
    const db = await freshDb()
    await indexOnce({ db, reader: reader(20n, LOGS), chainId: 5042002, contract: OLD, startBlock: 0n })
    const next: RawLog[] = [log(30, 0, 'OrderCreated', { id: 1n, owner: ALICE, base: TBTC })]
    await indexOnce({ db, reader: reader(40n, next), chainId: 5042002, contract: CONTRACT, startBlock: 25n })
    // Both contracts have an "order 1" for Alice; each view sees only its own.
    expect((await historyFor(db, { chainId: 5042002, owner: ALICE, limit: 10, contract: CONTRACT })).length).toBe(1)
    expect((await historyFor(db, { chainId: 5042002, owner: ALICE, limit: 10, contract: OLD })).length).toBe(2)
    expect((await historyFor(db, { chainId: 5042002, owner: ALICE, limit: 10 })).length).toBe(3)
    expect(Object.values(await eventCounts(db, 5042002, CONTRACT)).reduce((a, b) => a + b, 0)).toBe(1)
    expect(Object.values(await eventCounts(db, 5042002, OLD)).reduce((a, b) => a + b, 0)).toBe(4)
  })
})
