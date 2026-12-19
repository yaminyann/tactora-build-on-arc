/**
 * Drives the keeper's `tick()` against a fake chain and a fake quote source: discovery, quoting, backoff, claims, batching,
 * standby grace, the keeper allowlist and the send and confirm path. Nothing here touches a network or a key.
 */
import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from 'bun:test'
import { encodeAbiParameters, encodeEventTopics, type Address, type Hex } from 'viem'
import { ordersAbi } from '../src/trading/ordersAbi'
import { keeperStatus, startKeeper, tick, type Ctx, type QuoteSource } from '../server/keeper'
import { StandbyGate } from '../server/keeper-core'
import { Backoff, metrics } from '../server/scale'
import { restoreState, takeSnapshot, type KeeperSnapshot, type SnapshotStore } from '../server/keeper-state'

const CONTRACT = '0x00000000000000000000000000000000000000c1' as Address
const USDC = '0x3600000000000000000000000000000000000000' as Address
const TOKEN = '0x00000000000000000000000000000000000000b1' as Address
const ROUTER = '0x00000000000000000000000000000000000000d1' as Address
const ROUTER_B = '0x00000000000000000000000000000000000000d2' as Address
const KEEPER = '0x00000000000000000000000000000000000000e1' as Address
const OWNER = '0x00000000000000000000000000000000000000f1' as Address

const OPEN = 0
const FILLED = 1
const LIMIT = 0
const STOP_LIMIT = 3
const TRAILING_STOP = 4
const BUY = 0
const SELL = 1

interface Order {
  status: number
  orderType: number
  side: number
  expiry: number
  stopActivated: boolean
  base: Address
  maxSlippageBps: number
  amountIn: bigint
  triggerPrice: bigint
  limitPrice?: bigint
  peakPrice: bigint
}
interface Dca {
  status: number
  base: Address
  maxSlippageBps: number
  amountPerBuy: bigint
  budgetRemaining: bigint
  nextExecution?: number
}
type Check = readonly [boolean, number, bigint, bigint]

const nowSec = () => Math.floor(Date.now() / 1000)
const order = (over: Partial<Order> = {}): Order => ({ status: OPEN, orderType: LIMIT, side: SELL, expiry: nowSec() + 86_400, stopActivated: false, base: TOKEN, maxSlippageBps: 50, amountIn: 10n ** 18n, triggerPrice: 0n, peakPrice: 0n, ...over })

interface Sent {
  fn: string
  args: readonly unknown[]
  nonce: number
  gas: bigint
  maxFeePerGas: bigint
}

/** Just enough of the orders contract and an RPC node for the keeper's reads and sends. */
class FakeChain {
  orders = new Map<bigint, Order>()
  checks = new Map<bigint, Check>()
  dcas = new Map<bigint, Dca>()
  dcaChecks = new Map<bigint, Check>()
  nextOrderId = 1n
  nextDcaId = 1n
  /** `getOrder:3`, `checkOrder:3`, ...: answers that fail as if the node had a hiccup. */
  unreadable = new Set<string>()
  allowlist = { enabled: false, authorized: false }
  targets = new Set<string>([ROUTER.toLowerCase(), ROUTER_B.toLowerCase()])
  hasExecuteMany = true
  protocol: { platformFeeBps: number; keeperFlatFee: bigint } | null = { platformFeeBps: 0, keeperFlatFee: 0n }
  estimate: (fn: string, args: readonly unknown[]) => bigint = () => 200_000n
  receiptOk: (fn: string, args: readonly unknown[]) => boolean = () => true
  /** For executeMany: which ids emit OrderExecuted. Default: all of them. */
  executedIds: (ids: bigint[]) => bigint[] = (ids) => ids
  failSend = false
  /** The next this many sends are accepted by the node but never mined (until a send with the same nonce and a higher fee). */
  stickNext = 0
  /** Transactions the node never mines. */
  stuck = new Set<Hex>()
  /** Transactions that were mined, but only after the keeper's first wait ran out. */
  lateMined = new Set<Hex>()
  waits: Hex[] = []
  /** The oracle price of each token (quote per base, 1e18), by lower-case address. A token with none fails to read, like a dead feed. */
  prices = new Map<string, bigint>()
  /** How many multicall requests were made (a request carries many calls). */
  multicallRequests = 0
  /** `getOrder:3`, `checkDca:2`, ...: every per-item read, in order. */
  polled: string[] = []
  pendingNonce = 10
  sent: Sent[] = []
  reads: string[] = []
  multicalls: string[] = []
  private receipts = new Map<Hex, { ok: boolean; logs: unknown[] }>()
  private hashes = 0

  addOrder(id: bigint, o: Partial<Order> = {}, check: Check | null = [true, 0, 2_000n * 10n ** 18n, 0n]) {
    this.orders.set(id, order(o))
    if (check) this.checks.set(id, check)
    if (id >= this.nextOrderId) this.nextOrderId = id + 1n
  }
  addDca(id: bigint, d: Partial<Dca> = {}, check: Check | null = [true, 0, 0n, 0n]) {
    this.dcas.set(id, { status: 0, base: TOKEN, maxSlippageBps: 50, amountPerBuy: 100_000_000n, budgetRemaining: 1_000_000_000n, ...d })
    if (check) this.dcaChecks.set(id, check)
    if (id >= this.nextDcaId) this.nextDcaId = id + 1n
  }

  private answer(c: { functionName: string; args?: readonly unknown[] }) {
    this.multicalls.push(c.functionName)
    const id = c.args?.[0] as bigint | undefined
    const ok = (result: unknown) => ({ status: 'success', result })
    const fail = { status: 'failure', error: new Error('execution reverted') }
    const read = (name: string, table: Map<bigint, unknown>, fallback?: unknown) => {
      if (id === undefined || this.unreadable.has(`${name}:${id}`)) return fail
      const v = table.get(id) ?? fallback
      return v === undefined ? fail : ok(v)
    }
    if (id !== undefined && /^(getOrder|checkOrder|getDca|checkDca)$/.test(c.functionName)) this.polled.push(`${c.functionName}:${id}`)
    switch (c.functionName) {
      case 'currentPrice': {
        const p = this.prices.get(String(c.args?.[0]).toLowerCase())
        return p === undefined ? fail : ok([p, 0n])
      }
      case 'getOrder':
        return read('getOrder', this.orders)
      case 'checkOrder':
        return read('checkOrder', this.checks, [false, 0, 0n, 0n])
      case 'getDca':
        return read('getDca', this.dcas)
      case 'checkDca':
        return read('checkDca', this.dcaChecks, [false, 0, 0n, 0n])
      case 'keeperAllowlistEnabled':
        return ok(this.allowlist.enabled)
      case 'authorizedKeepers':
        return ok(this.allowlist.authorized)
      default:
        return fail
    }
  }

  publicClient = {
    readContract: async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      this.reads.push(functionName)
      switch (functionName) {
        case 'nextOrderId':
          return this.nextOrderId
        case 'nextDcaId':
          return this.nextDcaId
        case 'quote':
          return USDC
        case 'keeperFeeBps':
          return 10
        case 'protocolConfig':
          if (!this.protocol) throw new Error('execution reverted')
          return this.protocol
        case 'balanceOf':
          return 5_000_000n
        case 'swapTargets':
          return this.targets.has(String(args?.[0]).toLowerCase())
        case 'minOrderQuote':
          if (!this.hasExecuteMany) throw new Error('execution reverted')
          return 1_000_000n
        default:
          throw new Error(`unexpected read ${functionName}`)
      }
    },
    multicall: async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) => {
      this.multicallRequests += 1
      return contracts.map((c) => this.answer(c))
    },
    getGasPrice: async () => 20n * 10n ** 9n,
    estimateContractGas: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => this.estimate(functionName, args),
    estimateFeesPerGas: async () => ({ maxFeePerGas: 30n * 10n ** 9n, maxPriorityFeePerGas: 10n ** 9n }),
    getTransactionCount: async () => this.pendingNonce,
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      this.waits.push(hash)
      if (this.stuck.has(hash) || this.lateMined.has(hash)) throw new Error('Timed out while waiting for transaction')
      return { status: this.receipts.get(hash)?.ok ? 'success' : 'reverted' }
    },
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      if (this.stuck.has(hash)) throw new Error('Transaction receipt not found')
      return { status: 'success', logs: this.receipts.get(hash)?.logs ?? [] }
    },
  }

  wallet = {
    account: { address: KEEPER },
    chain: undefined,
    writeContract: async (req: { functionName: string; args: readonly unknown[]; nonce: number; gas: bigint; maxFeePerGas: bigint }) => {
      if (this.failSend) throw new Error('nonce too low')
      this.sent.push({ fn: req.functionName, args: req.args, nonce: req.nonce, gas: req.gas, maxFeePerGas: req.maxFeePerGas })
      const hash = `0x${(++this.hashes).toString(16).padStart(64, '0')}` as Hex
      if (this.stickNext > 0) {
        this.stickNext -= 1
        this.stuck.add(hash)
      }
      const ok = this.receiptOk(req.functionName, req.args)
      const logs: unknown[] = []
      if (ok && req.functionName === 'executeMany') {
        for (const id of this.executedIds(req.args[0] as bigint[])) {
          logs.push({
            address: CONTRACT,
            topics: encodeEventTopics({ abi: ordersAbi, eventName: 'OrderExecuted', args: { id, owner: OWNER, keeper: KEEPER } }),
            data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [1n, 1n, 1n, 1n]),
            blockNumber: 1n,
            transactionHash: hash,
            logIndex: logs.length,
            blockHash: hash,
            transactionIndex: 0,
            removed: false,
          })
        }
      }
      this.receipts.set(hash, { ok, logs })
      return hash
    },
  }
}

interface Req {
  chainId: number
  sellToken: string
  buyToken: string
  sellAmount: string
  taker: string
  slippageBps: number
}

class FakeQuotes {
  requests: Req[] = []
  supports = true
  buyAmount = 1_000_000_000n
  /** Answer for one request. Default: one quote through ROUTER. Throw to simulate a provider outage. */
  answer: (req: Req) => { to: string; data: string }[] = () => [{ to: ROUTER, data: '0xdeadbeef' }]
  supportsChain = () => this.supports
  rank = async (_kind: string, req: Req) => {
    this.requests.push(req)
    return {
      ranked: this.answer(req).map((t) => ({
        provider: `via-${t.to.slice(-2)}`,
        sellAmount: BigInt(req.sellAmount),
        buyAmount: this.buyAmount,
        minBuyAmount: this.buyAmount,
        route: [],
        networkFeeNative: null,
        allowance: null,
        transaction: { to: t.to, data: t.data, value: 0n, gas: null },
      })),
      outcomes: [],
    }
  }
}

interface Rig {
  chain: FakeChain
  quotes: FakeQuotes
  ctx: Ctx
  locks: { locked: string[]; unlocked: string[]; deny: Set<string> }
}

function rig(over: Partial<Ctx> = {}, withLocks = false): Rig {
  const chain = new FakeChain()
  const quotes = new FakeQuotes()
  const locks = { locked: [] as string[], unlocked: [] as string[], deny: new Set<string>() }
  const ctx: Ctx = {
    publicClient: chain.publicClient as never,
    wallet: chain.wallet as never,
    address: CONTRACT,
    chainId: 5042002,
    shard: { index: 0, count: 1 },
    maxActions: 25,
    quoteConcurrency: 4,
    orderCursor: 1n,
    dcaCursor: 1n,
    openOrders: new Set(),
    openDcas: new Set(),
    retryOrders: new Set(),
    retryDcas: new Set(),
    backoff: new Backoff(5_000, 60_000),
    role: 'primary',
    standby: new StandbyGate(90_000),
    profit: { require: false, marginBps: 0, minFeeUsdc6: 0n },
    gasFloorWei: 20n * 10n ** 9n,
    usdc: USDC,
    feeBps: 10,
    platformBps: 0,
    paramsAt: 0,
    balanceAt: 0,
    keeperFlatFee: 0n,
    batch: undefined,
    batchMax: 10,
    confirmMs: 60_000,
    replaceBumpPercent: 25,
    quotes: quotes as unknown as QuoteSource,
    ...over,
  }
  if (withLocks) {
    ctx.lockItem = async (k) => {
      if (locks.deny.has(k)) return false
      locks.locked.push(k)
      return true
    }
    ctx.unlockItem = async (k) => void locks.unlocked.push(k)
  }
  return { chain, quotes, ctx, locks }
}

const snap = () => ({ ...metrics.keeper })
const diff = (before: ReturnType<typeof snap>, key: keyof ReturnType<typeof snap>) => metrics.keeper[key] - before[key]

let logSpy: { mockRestore: () => void }
beforeEach(() => {
  logSpy = spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
  logSpy.mockRestore()
  setSystemTime()
})

describe('finding orders and plans', () => {
  test('new ids are read once: open ones are kept, finished ones dropped, and the cursor moves past them', async () => {
    const { chain, ctx } = rig()
    chain.addOrder(1n)
    chain.addOrder(2n, { status: FILLED })
    chain.addDca(1n)
    chain.addDca(2n, { status: 2 })
    chain.checks.set(1n, [false, 0, 0n, 0n])
    chain.dcaChecks.set(1n, [false, 0, 0n, 0n])
    await tick(ctx)
    expect([...ctx.openOrders]).toEqual([1n])
    expect([...ctx.openDcas]).toEqual([1n])
    expect(ctx.orderCursor).toBe(3n)
    expect(ctx.dcaCursor).toBe(3n)
    // The second pass does not read ids 1 and 2 again as "new".
    const before = chain.multicalls.length
    await tick(ctx)
    expect(chain.multicalls.slice(before).filter((f) => f === 'getOrder')).toHaveLength(1)
    expect(chain.sent).toEqual([])
  })

  test('a read that failed is retried on the next pass, not skipped for good', async () => {
    const { chain, ctx } = rig()
    chain.addOrder(1n, {}, [false, 0, 0n, 0n])
    chain.unreadable.add('getOrder:1')
    await tick(ctx)
    expect([...ctx.retryOrders]).toEqual([1n])
    expect(ctx.openOrders.size).toBe(0)
    chain.unreadable.clear()
    await tick(ctx)
    expect([...ctx.openOrders]).toEqual([1n])
    expect(ctx.retryOrders.size).toBe(0)
  })

  test('with several keepers, each only reads the ids of its own shard', async () => {
    const { chain, ctx } = rig({ shard: { index: 1, count: 2 } })
    for (let id = 1n; id <= 4n; id++) chain.addOrder(id, {}, [false, 0, 0n, 0n])
    await tick(ctx)
    expect([...ctx.openOrders].sort()).toEqual([1n, 3n])
  })

  test('an order that is no longer open leaves the set and its backoff is cleared (a resting order is not read until its pause is over)', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, ctx } = rig()
    chain.addOrder(1n, { status: FILLED })
    ctx.openOrders.add(1n)
    ctx.orderCursor = 2n
    ctx.backoff.fail('o1')
    await tick(ctx)
    expect(ctx.openOrders.has(1n)).toBe(true)
    setSystemTime(new Date('2026-12-19T10:00:06Z'))
    await tick(ctx)
    expect(ctx.openOrders.size).toBe(0)
    expect(ctx.backoff.ready('o1')).toBe(true)
  })

  test('contract settings and the wallet balance are read once, then reused between passes', async () => {
    const { chain, ctx } = rig()
    chain.protocol = { platformFeeBps: 10, keeperFlatFee: 10_000n }
    await tick(ctx)
    await tick(ctx)
    await tick(ctx)
    const count = (name: string) => chain.reads.filter((r) => r === name).length
    expect(count('keeperFeeBps')).toBe(1)
    expect(count('protocolConfig')).toBe(1)
    expect(count('balanceOf')).toBe(1)
    expect(count('nextOrderId')).toBe(3)
    expect(ctx.platformBps).toBe(10)
    expect(ctx.keeperFlatFee).toBe(10_000n)
    expect(metrics.keeper.balanceUsdc).toBe(5)
  })

  test('an older contract without protocolConfig means no protocol fee and no flat fee', async () => {
    const { chain, ctx } = rig({ platformBps: 99, keeperFlatFee: 5n })
    chain.protocol = null
    await tick(ctx)
    expect(ctx.platformBps).toBe(0)
    expect(ctx.keeperFlatFee).toBe(0n)
  })
})

describe('executing an order', () => {
  test('an executable sell is quoted, simulated and sent with explicit nonce, padded gas and the quote target', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    const before = snap()
    await tick(ctx)
    expect(quotes.requests).toHaveLength(1)
    expect(quotes.requests[0]).toMatchObject({ chainId: 5042002, sellToken: TOKEN, buyToken: USDC, sellAmount: String(10n ** 18n), taker: CONTRACT, slippageBps: 50 })
    expect(chain.sent).toEqual([{ fn: 'execute', args: [1n, ROUTER, '0xdeadbeef'], nonce: 10, gas: 240_000n, maxFeePerGas: 30n * 10n ** 9n }])
    expect(diff(before, 'executed')).toBe(1)
    expect(diff(before, 'txSent')).toBe(1)
    expect(ctx.backoff.ready('o1')).toBe(true)
  })

  test('a buy spends USDC and wants the base token; quote slippage is capped at 1%', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.addOrder(1n, { side: BUY, amountIn: 500_000_000n, maxSlippageBps: 900 })
    await tick(ctx)
    expect(quotes.requests[0]).toMatchObject({ sellToken: USDC, buyToken: TOKEN, sellAmount: '500000000', slippageBps: 100 })
  })

  test('a DCA purchase spends the smaller of the per-buy amount and what is left, minus the protocol and flat fee', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.protocol = { platformFeeBps: 10, keeperFlatFee: 10_000n }
    chain.addDca(1n, { amountPerBuy: 100_000_000n, budgetRemaining: 1_000_000_000n })
    chain.addDca(2n, { amountPerBuy: 100_000_000n, budgetRemaining: 40_000_000n })
    await tick(ctx)
    // 100,000,000 less 0.10% (100,000) less the flat fee (10,000); the second plan has only 40,000,000 left: less 40,000 and 10,000.
    expect(quotes.requests.map((r) => r.sellAmount).sort()).toEqual(['39950000', '99890000'])
    expect(quotes.requests.every((r) => r.sellToken === USDC && r.buyToken === TOKEN)).toBe(true)
    expect(chain.sent.map((s) => s.fn)).toEqual(['executeDca', 'executeDca'])
    expect(chain.sent.map((s) => s.nonce)).toEqual([10, 11])
  })

  test('a paused DCA plan is watched but not executed', async () => {
    const { chain, quotes, ctx } = rig()
    chain.addDca(1n, { status: 1 })
    await tick(ctx)
    expect([...ctx.openDcas]).toEqual([1n])
    expect(quotes.requests).toEqual([])
    expect(chain.sent).toEqual([])
  })

  test('a transaction that reverts is counted as a failure and puts the order on backoff', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.receiptOk = () => false
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toHaveLength(1)
    expect(diff(before, 'executed')).toBe(0)
    expect(diff(before, 'failedExecutions')).toBe(1)
    expect(diff(before, 'txFailed')).toBe(1)
    expect(ctx.backoff.ready('o1')).toBe(false)
  })

  test('a transaction nobody mines is sent again with the same nonce and a higher fee, and counts as one fill', async () => {
    const { chain, ctx, locks } = rig({ batch: false }, true)
    chain.addOrder(1n)
    chain.stickNext = 1
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toHaveLength(2)
    expect(chain.sent[1]?.nonce).toBe(chain.sent[0]?.nonce)
    expect(chain.sent[1]?.fn).toBe(chain.sent[0]?.fn)
    expect(chain.sent[1]?.args).toEqual(chain.sent[0]?.args)
    // 30 gwei raised by 25%.
    expect(chain.sent[0]?.maxFeePerGas).toBe(30n * 10n ** 9n)
    expect(chain.sent[1]?.maxFeePerGas).toBe(3750n * 10n ** 7n)
    expect(diff(before, 'txReplaced')).toBe(1)
    expect(diff(before, 'executed')).toBe(1)
    expect(diff(before, 'failedExecutions')).toBe(0)
    expect(diff(before, 'txFailed')).toBe(0)
    expect(ctx.backoff.ready('o1')).toBe(true)
    expect(locks.unlocked).toEqual(['o1'])
  })

  test('with replacement switched off a transaction that is not mined is a failure, as before', async () => {
    const { chain, ctx } = rig({ batch: false, replaceBumpPercent: 0 })
    chain.addOrder(1n)
    chain.stickNext = 1
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toHaveLength(1)
    expect(diff(before, 'txReplaced')).toBe(0)
    expect(diff(before, 'failedExecutions')).toBe(1)
    expect(ctx.backoff.ready('o1')).toBe(false)
  })

  test('it is not sent again when the call would no longer succeed (someone else filled the order)', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.stickNext = 1
    let calls = 0
    chain.estimate = () => {
      calls += 1
      if (calls > 1) throw new Error('execution reverted')
      return 200_000n
    }
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toHaveLength(1)
    expect(diff(before, 'txReplaced')).toBe(0)
    expect(diff(before, 'failedExecutions')).toBe(1)
  })

  test('a transaction that was mined just after the wait is not sent again', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.stickNext = 0
    const origSend = chain.wallet.writeContract
    chain.wallet.writeContract = async (req) => {
      const h = await origSend(req)
      chain.lateMined.add(h)
      return h
    }
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toHaveLength(1)
    expect(diff(before, 'txReplaced')).toBe(0)
    expect(diff(before, 'executed')).toBe(1)
  })

  test('only one replacement is sent: when that is not mined either the fill counts as failed', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.stickNext = 5
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toHaveLength(2)
    expect(diff(before, 'txReplaced')).toBe(1)
    expect(diff(before, 'executed')).toBe(0)
    expect(diff(before, 'failedExecutions')).toBe(1)
  })

  test('a send that is refused stops the pass, counts a failure and still gives the claims back', async () => {
    const { chain, ctx, locks } = rig({ batch: false }, true)
    chain.addOrder(1n)
    chain.failSend = true
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(diff(before, 'txFailed')).toBe(1)
    expect(locks.locked).toEqual(['o1'])
    expect(locks.unlocked).toEqual(['o1'])
  })
})

describe('items that cannot be executed right now', () => {
  test('an order whose simulation reverts is not sent, and waits out a growing backoff', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.estimate = () => {
      throw new Error('execution reverted')
    }
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(diff(before, 'failedExecutions')).toBe(1)
    expect(ctx.backoff.ready('o1')).toBe(false)
    // One second later it is still resting: no new quote, no new simulation.
    setSystemTime(new Date('2026-12-19T10:00:01Z'))
    const asked = quotes.requests.length
    const skipped = snap()
    await tick(ctx)
    expect(quotes.requests.length).toBe(asked)
    expect(diff(skipped, 'skippedBackoff')).toBe(1)
    // Past the pause it is tried again, and this time it goes through.
    setSystemTime(new Date('2026-12-19T10:00:06Z'))
    chain.estimate = () => 200_000n
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['execute'])
    expect(ctx.backoff.ready('o1')).toBe(true)
  })

  test('the pause doubles with every failure up to its cap', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.estimate = () => {
      throw new Error('execution reverted')
    }
    await tick(ctx)
    const first = ctx.backoff.stuck(1)
    expect(first.map((s) => [s.key, s.fails])).toEqual([['o1', 1]])
    expect(first[0].retryInMs).toBeGreaterThan(4_000)
    expect(first[0].retryInMs).toBeLessThanOrEqual(5_000)
    setSystemTime(new Date('2026-12-19T10:00:06Z'))
    await tick(ctx)
    const second = ctx.backoff.stuck(1)
    expect(second.map((s) => s.fails)).toEqual([2])
    expect(second[0].retryInMs).toBeGreaterThan(9_000)
    expect(second[0].retryInMs).toBeLessThanOrEqual(10_000)
  })

  test('no quote at all (the gateway throws) backs the order off and sends nothing', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    quotes.answer = () => {
      throw new Error('all providers failed')
    }
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(ctx.backoff.ready('o1')).toBe(false)
  })

  test('a quote whose target the contract owner has not allowlisted is never sent', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.targets.clear()
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(keeperStatus().lastError).toContain('is not allowlisted')
    expect(ctx.backoff.ready('o1')).toBe(false)
  })

  test('when the best quote fails to simulate, the next provider is used', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    quotes.answer = () => [
      { to: ROUTER, data: '0xaa' },
      { to: ROUTER_B, data: '0xbb' },
    ]
    chain.estimate = (_fn, args) => {
      if (args[2] === '0xaa') throw new Error('execution reverted')
      return 200_000n
    }
    const before = snap()
    await tick(ctx)
    expect(chain.sent.map((s) => s.args)).toEqual([[1n, ROUTER_B, '0xbb']])
    expect(diff(before, 'providerFallbacks')).toBe(1)
  })

  test('with fees required to cover gas, a fill that would lose money is skipped, and a good one goes', async () => {
    const { chain, quotes, ctx } = rig({ batch: false, profit: { require: true, marginBps: 0, minFeeUsdc6: 0n } })
    chain.addOrder(1n)
    quotes.buyAmount = 1_000_000n // fee 0.10% of 1 USDC = 1,000 micro-USDC, gas is about 4,000
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(diff(before, 'skippedUnprofitable')).toBe(1)
    expect(ctx.backoff.ready('o1')).toBe(false)
    ctx.backoff.clear('o1')
    quotes.buyAmount = 1_000_000_000n // fee 1,000,000 micro-USDC
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['execute'])
  })

  test('an order that cannot be read is backed off alone; the rest of the pass is served', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n)
    chain.addOrder(2n)
    ctx.openOrders.add(1n)
    ctx.openOrders.add(2n)
    ctx.orderCursor = 3n
    chain.unreadable.add('checkOrder:1')
    await tick(ctx)
    expect(ctx.backoff.ready('o1')).toBe(false)
    expect(chain.sent.map((s) => s.args[0])).toEqual([2n])
  })

  test('an expired order is closed by a maintenance call, not filled, and leaves the set once confirmed', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.addOrder(1n, { expiry: nowSec() - 10 })
    await tick(ctx)
    expect(chain.sent.map((s) => [s.fn, s.args])).toEqual([['expireOrder', [1n]]])
    expect(quotes.requests).toEqual([])
    expect(ctx.openOrders.has(1n)).toBe(false)
  })

  test('a trailing stop with a new peak is poked, and a stop-limit past its trigger is activated, before any fill', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.addOrder(1n, { orderType: TRAILING_STOP, peakPrice: 100n }, [false, 0, 150n, 0n])
    chain.addOrder(2n, { orderType: STOP_LIMIT, triggerPrice: 200n, stopActivated: false }, [false, 0, 150n, 0n])
    chain.addOrder(3n, { orderType: STOP_LIMIT, triggerPrice: 200n, stopActivated: true }, [false, 0, 150n, 0n])
    chain.addOrder(4n)
    await tick(ctx)
    expect(chain.sent.map((s) => [s.fn, s.args[0]])).toEqual([['pokeTrailing', 1n], ['activateStop', 2n], ['execute', 4n]])
  })

  test('a chain with no swap provider still gets maintenance, but no fills and no quotes', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    quotes.supports = false
    chain.addOrder(1n, { expiry: nowSec() - 10 })
    chain.addOrder(2n)
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['expireOrder'])
    expect(quotes.requests).toEqual([])
  })

  test('the number of transactions per pass is capped and maintenance comes first', async () => {
    const { chain, ctx } = rig({ batch: false, maxActions: 2 })
    chain.addOrder(1n, { expiry: nowSec() - 10 })
    chain.addOrder(2n)
    chain.addOrder(3n)
    chain.addOrder(4n)
    await tick(ctx)
    expect(chain.sent.map((s) => [s.fn, s.args[0]])).toEqual([['expireOrder', 1n], ['execute', 2n]])
  })
})

describe('the keeper allowlist', () => {
  test('a wallet that is not authorized sends no fills but still does maintenance, and says why', async () => {
    const { chain, quotes, ctx } = rig({ batch: false })
    chain.allowlist = { enabled: true, authorized: false }
    chain.addOrder(1n, { expiry: nowSec() - 10 })
    chain.addOrder(2n)
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['expireOrder'])
    expect(quotes.requests).toEqual([])
    expect(keeperStatus().notes.some((n) => n.includes('keeper allowlist is on and this wallet is not authorized'))).toBe(true)
  })

  test('once the wallet is authorized the fills go out and the note disappears', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.allowlist = { enabled: true, authorized: false }
    chain.addOrder(1n)
    await tick(ctx)
    expect(chain.sent).toEqual([])
    chain.allowlist = { enabled: true, authorized: true }
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['execute'])
    expect(keeperStatus().notes.some((n) => n.includes('keeper allowlist'))).toBe(false)
  })

  test('an allowlist that cannot be read does not stop the keeper', async () => {
    const { chain, ctx } = rig({ batch: false })
    const real = chain.publicClient.multicall
    chain.publicClient.multicall = async (args) => {
      if (args.contracts[0]?.functionName === 'keeperAllowlistEnabled') throw new Error('rpc down')
      return real(args)
    }
    chain.addOrder(1n)
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['execute'])
  })
})

describe('executeMany', () => {
  test('two or more ready fills go in one transaction, and every one that emitted OrderExecuted counts', async () => {
    const { chain, ctx } = rig({ batch: true })
    chain.addOrder(1n)
    chain.addOrder(2n)
    chain.addOrder(3n)
    const before = snap()
    await tick(ctx)
    expect(chain.sent).toHaveLength(1)
    expect(chain.sent[0].fn).toBe('executeMany')
    expect(chain.sent[0].args).toEqual([[1n, 2n, 3n], [ROUTER, ROUTER, ROUTER], ['0xdeadbeef', '0xdeadbeef', '0xdeadbeef']])
    expect(diff(before, 'batches')).toBe(1)
    expect(diff(before, 'executed')).toBe(3)
    expect(diff(before, 'txSent')).toBe(1)
  })

  test('a batch that was sent again is counted from the receipt of the transaction that was mined', async () => {
    const { chain, ctx } = rig({ batch: true })
    chain.addOrder(1n)
    chain.addOrder(2n)
    chain.stickNext = 1
    const before = snap()
    await tick(ctx)
    expect(chain.sent.map((s) => [s.fn, s.nonce])).toEqual([['executeMany', 10], ['executeMany', 10]])
    expect(diff(before, 'txReplaced')).toBe(1)
    expect(diff(before, 'executed')).toBe(2)
    expect(diff(before, 'failedExecutions')).toBe(0)
  })

  test('a member the contract skipped is a failure of that member only', async () => {
    const { chain, ctx } = rig({ batch: true })
    chain.addOrder(1n)
    chain.addOrder(2n)
    chain.executedIds = (ids) => ids.filter((id) => id === 1n)
    const before = snap()
    await tick(ctx)
    expect(diff(before, 'executed')).toBe(1)
    expect(diff(before, 'failedExecutions')).toBe(1)
    expect(ctx.backoff.ready('o1')).toBe(true)
    expect(ctx.backoff.ready('o2')).toBe(false)
  })

  test('if the batch cannot be simulated, the fills fall back to one transaction each, with consecutive nonces', async () => {
    const { chain, ctx } = rig({ batch: true })
    chain.addOrder(1n)
    chain.addOrder(2n)
    chain.estimate = (fn) => {
      if (fn === 'executeMany') throw new Error('execution reverted')
      return 200_000n
    }
    await tick(ctx)
    expect(chain.sent.map((s) => [s.fn, s.args[0], s.nonce])).toEqual([['execute', 1n, 10], ['execute', 2n, 11]])
  })

  test('batches are cut at the configured size and a lone leftover goes as a single execute', async () => {
    const { chain, ctx } = rig({ batch: true, batchMax: 2 })
    for (let id = 1n; id <= 3n; id++) chain.addOrder(id)
    await tick(ctx)
    expect(chain.sent.map((s) => [s.fn, s.nonce])).toEqual([['executeMany', 10], ['execute', 11]])
  })

  test('the first pass asks the contract whether it has executeMany and remembers the answer', async () => {
    const v2 = rig()
    v2.chain.addOrder(1n)
    v2.chain.addOrder(2n)
    await tick(v2.ctx)
    expect(v2.ctx.batch).toBe(true)
    expect(v2.chain.sent.map((s) => s.fn)).toEqual(['executeMany'])
    expect(keeperStatus().notes).toContain('Contract supports executeMany: ready executions are batched.')

    const v1 = rig()
    v1.chain.hasExecuteMany = false
    v1.chain.addOrder(1n)
    v1.chain.addOrder(2n)
    await tick(v1.ctx)
    expect(v1.ctx.batch).toBe(false)
    expect(v1.chain.sent.map((s) => s.fn)).toEqual(['execute', 'execute'])
    expect(keeperStatus().notes).toContain('Contract has no executeMany (v1): executions are sent one by one.')
  })
})

describe('claims, so two keepers never send the same fill', () => {
  test('every item is claimed before sending and released after it confirms', async () => {
    const { chain, ctx, locks } = rig({ batch: false }, true)
    chain.addOrder(1n)
    chain.addDca(1n)
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn).sort()).toEqual(['execute', 'executeDca'])
    expect(locks.locked.sort()).toEqual(['d1', 'o1'])
    expect(locks.unlocked.sort()).toEqual(['d1', 'o1'])
  })

  test('an item another keeper holds is skipped without a penalty, and nothing is released that was not claimed', async () => {
    const { chain, ctx, locks } = rig({ batch: false }, true)
    chain.addOrder(1n)
    locks.deny.add('o1')
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(locks.unlocked).toEqual([])
    expect(ctx.backoff.ready('o1')).toBe(true)
  })

  test('a batch is sent only when every member could be claimed; the claims already taken are given back', async () => {
    const { chain, ctx, locks } = rig({ batch: true }, true)
    chain.addOrder(1n)
    chain.addOrder(2n)
    locks.deny.add('o2')
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(locks.locked).toEqual(['o1'])
    expect(locks.unlocked).toEqual(['o1'])
  })

  test('maintenance needs no claim: anyone may close an expired order', async () => {
    const { chain, ctx, locks } = rig({ batch: false }, true)
    chain.addOrder(1n, { expiry: nowSec() - 10 })
    locks.deny.add('m:expireOrder:1')
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['expireOrder'])
    expect(locks.locked).toEqual([])
  })
})

describe('a standby keeper', () => {
  test('stays quiet while the primary has time, then takes the item after the grace period', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, quotes, ctx } = rig({ batch: false, role: 'standby', standby: new StandbyGate(90_000) })
    chain.addOrder(1n)
    await tick(ctx)
    setSystemTime(new Date('2026-12-19T10:01:00Z'))
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(quotes.requests).toEqual([])
    setSystemTime(new Date('2026-12-19T10:01:31Z'))
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['execute'])
  })

  test('forgets an item the primary handled, so a later one gets a fresh grace period', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, ctx } = rig({ batch: false, role: 'standby', standby: new StandbyGate(90_000) })
    chain.addOrder(1n)
    await tick(ctx)
    // The primary fills it: it is no longer open.
    chain.orders.get(1n)!.status = FILLED
    setSystemTime(new Date('2026-12-19T10:01:00Z'))
    await tick(ctx)
    // The same id cannot come back, but a new order starts its own clock.
    chain.addOrder(2n)
    setSystemTime(new Date('2026-12-19T10:02:00Z'))
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(metrics.keeper.standbyWaiting).toBe(1)
  })

  test('maintenance is also held back until the grace period has passed', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, ctx } = rig({ batch: false, role: 'standby', standby: new StandbyGate(90_000) })
    chain.addOrder(1n, { expiry: nowSec() - 10 })
    await tick(ctx)
    expect(chain.sent).toEqual([])
    setSystemTime(new Date('2026-12-19T10:01:31Z'))
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['expireOrder'])
  })
})

describe('a keeper that must stop', () => {
  test('one that was stopped before it got to send claims and sends nothing', async () => {
    const { chain, ctx, locks } = rig({ batch: false, alive: () => false }, true)
    chain.addOrder(1n)
    chain.addOrder(2n)
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(locks.locked).toEqual([])
  })

  test('one that is stopped while it claims gives the claims back and sends nothing', async () => {
    let alive = true
    const { chain, ctx, locks } = rig({ batch: false, alive: () => alive }, true)
    const lock = ctx.lockItem!
    ctx.lockItem = async (k) => {
      const ok = await lock(k)
      alive = false
      return ok
    }
    chain.addOrder(1n)
    await tick(ctx)
    expect(chain.sent).toEqual([])
    expect(locks.locked).toEqual(['o1'])
    expect(locks.unlocked).toEqual(['o1'])
  })

  test('one that is stopped between two sends does not send the second, and gives its claims back', async () => {
    const { chain, ctx, locks } = rig({ batch: false }, true)
    ctx.alive = () => chain.sent.length === 0
    chain.addOrder(1n)
    chain.addOrder(2n)
    await tick(ctx)
    expect(chain.sent.map((s) => s.args[0])).toHaveLength(1)
    expect(locks.unlocked.sort()).toEqual(locks.locked.sort())
  })

  test('one that is still alive sends everything', async () => {
    const { chain, ctx } = rig({ batch: false, alive: () => true })
    chain.addOrder(1n)
    chain.addOrder(2n)
    await tick(ctx)
    expect(chain.sent.map((s) => s.fn)).toEqual(['execute', 'execute'])
  })
})

describe('a keeper that starts from the saved state', () => {
  class Store implements SnapshotStore {
    value: unknown = null
    get = async () => this.value
    set = async (v: KeeperSnapshot) => void (this.value = JSON.parse(JSON.stringify(v)))
  }
  const reads = (chain: FakeChain, fn: string) => chain.multicalls.filter((f) => f === fn).length

  /** A chain with `total` orders ever created, of which only the ids in `open` are still open. */
  function history(total: number, open: number[]) {
    const r = rig()
    const isOpen = new Set(open)
    for (let id = 1; id <= total; id++) r.chain.addOrder(BigInt(id), { status: isOpen.has(id) ? OPEN : FILLED }, [false, 0, 0n, 0n])
    return r
  }

  test('100,000 orders ever created, 40 open: a restart reads about 300 orders instead of 100,000', async () => {
    const open = Array.from({ length: 40 }, (_, i) => 99_000 + i * 10)
    const first = history(100_000, open)
    await tick(first.ctx)
    expect(first.ctx.orderCursor).toBe(100_001n)
    expect(reads(first.chain, 'getOrder')).toBeGreaterThanOrEqual(100_000)

    // The leader saved its state; a new keeper loads it on the same chain.
    const store = new Store()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(first.ctx, 1)))
    const second = rig()
    second.chain.orders = first.chain.orders
    second.chain.checks = first.chain.checks
    second.chain.nextOrderId = first.chain.nextOrderId
    await restoreState(second.ctx, store, 2, 2)
    await tick(second.ctx)
    // 40 open ones refreshed, plus the history check's two multicalls of 100 ids.
    expect(reads(second.chain, 'getOrder')).toBeLessThanOrEqual(40 + 200)
    expect([...second.ctx.openOrders].sort((a, b) => Number(a - b))).toEqual(open.map(BigInt))
    expect(second.ctx.orderCursor).toBe(100_001n)
  })

  test('orders created since the copy was saved are found from its cursor on', async () => {
    const a = history(50, [10, 20])
    await tick(a.ctx)
    const store = new Store()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1)))
    // Two more orders appear while no keeper is running.
    a.chain.addOrder(51n, {}, [false, 0, 0n, 0n])
    a.chain.addOrder(52n, { status: FILLED }, [false, 0, 0n, 0n])
    const b = rig()
    b.chain.orders = a.chain.orders
    b.chain.checks = a.chain.checks
    b.chain.nextOrderId = a.chain.nextOrderId
    await restoreState(b.ctx, store, 2, 0)
    await tick(b.ctx)
    expect([...b.ctx.openOrders].sort((x, y) => Number(x - y))).toEqual([10n, 20n, 51n])
    expect(b.ctx.orderCursor).toBe(53n)
    // With the history check off, only the new ids and the open ones are read.
    expect(reads(b.chain, 'getOrder')).toBe(2 + 3)
  })

  test('an order that closed since the copy was saved is dropped on the first pass, and plans are restored the same way', async () => {
    const a = history(30, [5, 6])
    a.chain.addDca(1n, {}, [false, 0, 0n, 0n])
    a.chain.addDca(2n, { status: 2 }, [false, 0, 0n, 0n])
    await tick(a.ctx)
    const store = new Store()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1)))
    a.chain.orders.get(5n)!.status = FILLED
    a.chain.dcas.get(1n)!.status = 3
    const b = rig()
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, dcas: a.chain.dcas, dcaChecks: a.chain.dcaChecks, nextOrderId: a.chain.nextOrderId, nextDcaId: a.chain.nextDcaId })
    await restoreState(b.ctx, store, 2, 0)
    expect([...b.ctx.openOrders].sort()).toEqual([5n, 6n])
    expect([...b.ctx.openDcas]).toEqual([1n])
    await tick(b.ctx)
    expect([...b.ctx.openOrders]).toEqual([6n])
    expect(b.ctx.openDcas.size).toBe(0)
  })

  test('the history check finds an open order the saved copy missed, and finishes after reading every id once', async () => {
    const a = history(1_000, [100, 777])
    await tick(a.ctx)
    const store = new Store()
    const snap = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1))) as KeeperSnapshot
    snap.orders = snap.orders.filter((id) => id !== '777')
    store.value = snap
    const b = rig()
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, nextOrderId: a.chain.nextOrderId })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    await restoreState(b.ctx, store, 2, 2)
    expect([...b.ctx.openOrders]).toEqual([100n])

    // 1,000 ids at 2 multicalls of 100 per tick: five ticks.
    for (let i = 0; i < 4; i++) {
      await tick(b.ctx)
      expect(b.ctx.sweep).toBeDefined()
      expect(keeperStatus().historyCheck?.orders).toBe(`${(i + 1) * 200}/1000`)
    }
    expect(b.ctx.openOrders.has(777n)).toBe(true)
    await tick(b.ctx)
    expect(b.ctx.sweep).toBeUndefined()
    expect(keeperStatus().historyCheck).toBeNull()
    // Every id was read once by the check, and the late find is served like any other open order.
    expect([...b.ctx.openOrders].sort((x, y) => Number(x - y))).toEqual([100n, 777n])
    expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toContain('1 open orders or plans were missing')
    warn.mockRestore()
  })

  test('a complete copy ends the check with nothing missed', async () => {
    const a = history(300, [150])
    await tick(a.ctx)
    const store = new Store()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1)))
    const b = rig()
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, nextOrderId: a.chain.nextOrderId })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    await restoreState(b.ctx, store, 2, 50)
    await tick(b.ctx)
    expect(b.ctx.sweep).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  test('a plan the copy missed is found by the check too', async () => {
    const a = rig()
    a.chain.addDca(1n, {}, [false, 0, 0n, 0n])
    a.chain.addDca(2n, {}, [false, 0, 0n, 0n])
    a.chain.addDca(3n, { status: 2 }, [false, 0, 0n, 0n])
    // A paused plan is still a plan the keeper must watch.
    a.chain.addDca(4n, { status: 1 }, [false, 0, 0n, 0n])
    a.chain.addOrder(1n, { status: FILLED }, [false, 0, 0n, 0n])
    await tick(a.ctx)
    const store = new Store()
    const snap = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1))) as KeeperSnapshot
    snap.dcas = ['1']
    store.value = snap
    const b = rig()
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, dcas: a.chain.dcas, dcaChecks: a.chain.dcaChecks, nextOrderId: a.chain.nextOrderId, nextDcaId: a.chain.nextDcaId })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    await restoreState(b.ctx, store, 2, 1)
    await tick(b.ctx)
    expect([...b.ctx.openDcas].sort()).toEqual([1n, 2n, 4n])
    expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toContain('2 open orders or plans were missing')
    warn.mockRestore()
  })

  test('a saved cursor past the contract (another history) is dropped and everything is read again', async () => {
    const real = history(20, [3, 4])
    const store = new Store()
    store.value = {
      v: 1,
      chainId: 5042002,
      address: CONTRACT,
      shard: { index: 0, count: 1 },
      orderCursor: '500',
      dcaCursor: '1',
      orders: ['400', '401'],
      dcas: [],
      savedAt: 1,
    }
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    await restoreState(real.ctx, store, 2, 2)
    expect(real.ctx.orderCursor).toBe(500n)
    await tick(real.ctx)
    expect([...real.ctx.openOrders].sort()).toEqual([3n, 4n])
    expect(real.ctx.orderCursor).toBe(21n)
    expect(real.ctx.sweep).toBeUndefined()
    expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toContain('past the contract')
    warn.mockRestore()
  })

  test('a saved plan cursor past the contract is dropped on its own, and the orders keep their saved state', async () => {
    const a = history(30, [8])
    a.chain.addDca(1n, {}, [false, 0, 0n, 0n])
    await tick(a.ctx)
    const store = new Store()
    const snap = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1))) as KeeperSnapshot
    snap.dcaCursor = '90'
    snap.dcas = ['60']
    store.value = snap
    const b = rig()
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, dcas: a.chain.dcas, dcaChecks: a.chain.dcaChecks, nextOrderId: a.chain.nextOrderId, nextDcaId: a.chain.nextDcaId })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    await restoreState(b.ctx, store, 2, 0)
    await tick(b.ctx)
    warn.mockRestore()
    expect([...b.ctx.openDcas]).toEqual([1n])
    expect(b.ctx.dcaCursor).toBe(2n)
    expect([...b.ctx.openOrders]).toEqual([8n])
    // The order cursor was fine, so the orders were not read again.
    expect(reads(b.chain, 'getOrder')).toBe(1)
  })

  test('a node that fails during the history check does not stop the keeper from serving what it knows', async () => {
    const a = history(400, [10])
    a.chain.checks.set(10n, [true, 0, 2_000n * 10n ** 18n, 0n])
    await tick(a.ctx)
    const store = new Store()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1)))
    const b = rig({}, true)
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, nextOrderId: a.chain.nextOrderId })
    await restoreState(b.ctx, store, 2, 1)
    const working = b.chain.publicClient.multicall
    let broken = true
    // The history check's multicall is the one made only of getOrder calls.
    b.chain.publicClient.multicall = async (args: { contracts: { functionName: string }[] }) => {
      if (broken && args.contracts.length > 1 && args.contracts.every((c) => c.functionName === 'getOrder')) throw new Error('rate limited')
      return working(args)
    }
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    await tick(b.ctx)
    // The open order was still seen as ready and sent; the check stayed where it was.
    expect(b.chain.sent.length).toBeGreaterThan(0)
    expect(b.ctx.sweep?.order).toBe(1n)
    expect(warn.mock.calls.map((c) => String(c[0])).join(' ')).toContain('history check paused')
    broken = false
    await tick(b.ctx)
    expect(b.ctx.sweep?.order).toBe(101n)
    warn.mockRestore()
  })

  test('an id the check cannot read goes to the retry list instead of blocking it', async () => {
    const a = history(150, [])
    await tick(a.ctx)
    const store = new Store()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1)))
    const b = rig()
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, nextOrderId: a.chain.nextOrderId })
    b.chain.unreadable.add('getOrder:7')
    await restoreState(b.ctx, store, 2, 1)
    await tick(b.ctx)
    expect([...b.ctx.retryOrders]).toEqual([7n])
    expect(b.ctx.sweep?.order).toBe(101n)
  })

  test('with several keepers, a keeper restores and checks only the ids of its own shard', async () => {
    const a = history(60, [4, 5, 6])
    a.ctx.shard = { index: 1, count: 3 }
    await tick(a.ctx)
    expect([...a.ctx.openOrders].sort()).toEqual([4n])
    const store = new Store()
    store.value = JSON.parse(JSON.stringify(takeSnapshot(a.ctx, 1)))
    const b = rig({ shard: { index: 1, count: 3 } })
    Object.assign(b.chain, { orders: a.chain.orders, checks: a.chain.checks, nextOrderId: a.chain.nextOrderId })
    await restoreState(b.ctx, store, 2, 50)
    await tick(b.ctx)
    expect(reads(b.chain, 'getOrder')).toBe(1 + 20)
    // A keeper of another shard does not take this copy.
    const c = rig({ shard: { index: 2, count: 3 } })
    expect((await restoreState(c.ctx, store, 2, 2)).restored).toBe(false)
  })
})

describe('reading only the orders that are near their trigger (M2-3)', () => {
  const WAD = 10n ** 18n
  const STOP_LOSS = 1
  const TAKE_PROFIT = 2
  const OCO = 5
  const TRAILING = TRAILING_STOP
  const PRICE = 1000n * WAD
  const farCheck: Check = [false, 3, PRICE, 0n]
  const reads = (chain: FakeChain, kind: string) => new Set(chain.polled.filter((p) => p.startsWith(`${kind}:`)).map((p) => Number(p.split(':')[1])))
  const filtered = (over: Partial<Ctx> = {}) => rig({ batch: false, prefilterBandBps: 50, fullScanMs: 3_600_000, ...over })

  /** A keeper with the filter on: `far` open orders a long way from their trigger and three right next to it, after its first full pass. */
  async function afterFirstPass(far: number, over: Partial<Ctx> = {}) {
    const r = filtered(over)
    r.chain.prices.set(TOKEN.toLowerCase(), PRICE)
    for (let i = 1; i <= far; i++) r.chain.addOrder(BigInt(i), { orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD }, farCheck)
    for (let i = 1; i <= 3; i++) r.chain.addOrder(BigInt(far + i), { orderType: LIMIT, side: SELL, triggerPrice: 1003n * WAD }, farCheck)
    await tick(r.ctx)
    r.chain.polled.length = 0
    r.chain.multicallRequests = 0
    return r
  }

  test('requests per tick stay the same when the open orders grow tenfold, because far orders are not read', async () => {
    const small = await afterFirstPass(50)
    await tick(small.ctx)
    const big = await afterFirstPass(500)
    await tick(big.ctx)
    expect(big.chain.multicallRequests).toBe(small.chain.multicallRequests)
    // Only the three orders next to their trigger were read, by both.
    expect([...reads(big.chain, 'getOrder')].sort((a, b) => a - b)).toEqual([501, 502, 503])
    expect([...reads(small.chain, 'checkOrder')].sort((a, b) => a - b)).toEqual([51, 52, 53])
    // Without the filter the same 503 orders cost one request per 50 of them.
    const off = rig({ batch: false })
    off.chain.prices.set(TOKEN.toLowerCase(), PRICE)
    for (let i = 1; i <= 503; i++) off.chain.addOrder(BigInt(i), { orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD }, farCheck)
    await tick(off.ctx)
    off.chain.multicallRequests = 0
    await tick(off.ctx)
    expect(off.chain.multicallRequests).toBeGreaterThanOrEqual(11)
    expect(off.chain.multicallRequests).toBeGreaterThan(big.chain.multicallRequests * 3)
  })

  test('an order is read again, and executed, in the tick when the price reaches its trigger', async () => {
    const { chain, ctx } = await afterFirstPass(5)
    await tick(ctx)
    expect(chain.polled.filter((p) => p.startsWith('getOrder:1'))).toEqual([])
    chain.prices.set(TOKEN.toLowerCase(), 2000n * WAD)
    chain.checks.set(2n, [true, 0, 2000n * WAD, 0n])
    const before = snap()
    await tick(ctx)
    expect(reads(chain, 'getOrder').has(2)).toBe(true)
    expect(chain.sent.map((s) => [s.fn, s.args[0]])).toEqual([['execute', 2n]])
    expect(diff(before, 'executed')).toBe(1)
  })

  test('only orders the trigger rules can rule out are skipped: stop-limit, trailing stop and unknown types are always read', async () => {
    const { chain, ctx } = filtered()
    chain.prices.set(TOKEN.toLowerCase(), PRICE)
    chain.addOrder(1n, { orderType: LIMIT, side: BUY, triggerPrice: 500n * WAD }, farCheck) // buy limit far under
    chain.addOrder(2n, { orderType: STOP_LOSS, triggerPrice: 500n * WAD }, farCheck)
    chain.addOrder(3n, { orderType: TAKE_PROFIT, triggerPrice: 2000n * WAD }, farCheck)
    chain.addOrder(4n, { orderType: OCO, triggerPrice: 500n * WAD, limitPrice: 2000n * WAD }, farCheck)
    chain.addOrder(5n, { orderType: STOP_LIMIT, triggerPrice: 500n * WAD }, farCheck)
    chain.addOrder(6n, { orderType: TRAILING, triggerPrice: 0n, peakPrice: PRICE }, farCheck)
    chain.addOrder(7n, { orderType: 9, triggerPrice: 500n * WAD }, farCheck)
    chain.addOrder(8n, { orderType: LIMIT, side: SELL, triggerPrice: 998n * WAD }, farCheck) // already past its trigger
    chain.addOrder(9n, { orderType: STOP_LOSS, triggerPrice: 1002n * WAD }, farCheck) // price is under the stop
    chain.addOrder(10n, { orderType: TAKE_PROFIT, triggerPrice: 1001n * WAD }, farCheck) // inside the margin
    chain.addOrder(11n, { orderType: OCO, triggerPrice: 500n * WAD, limitPrice: 999n * WAD }, farCheck) // price is over the target
    await tick(ctx)
    chain.polled.length = 0
    await tick(ctx)
    expect([...reads(chain, 'getOrder')].sort((a, b) => a - b)).toEqual([5, 6, 7, 8, 9, 10, 11])
  })

  test('an order is read when its price cannot be read, and when its expiry has passed', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, ctx } = filtered()
    chain.prices.set(TOKEN.toLowerCase(), PRICE)
    chain.addOrder(1n, { orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD, expiry: nowSec() + 100 }, farCheck)
    await tick(ctx)
    chain.polled.length = 0
    setSystemTime(new Date('2026-12-19T10:00:10Z'))
    await tick(ctx)
    expect(chain.polled).toEqual([])
    // The price feed goes dead: nothing can be ruled out, so the order is read again.
    chain.prices.clear()
    setSystemTime(new Date('2026-12-19T10:00:20Z'))
    await tick(ctx)
    expect(reads(chain, 'getOrder')).toEqual(new Set([1]))
    // The expiry passes with the price known and far away: it is read and expired.
    chain.prices.set(TOKEN.toLowerCase(), PRICE)
    chain.polled.length = 0
    chain.orders.set(1n, order({ orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD, expiry: nowSec() + 100 }))
    setSystemTime(new Date('2026-12-19T10:00:30Z'))
    await tick(ctx)
    expect(chain.polled).toEqual([])
    setSystemTime(new Date('2026-12-19T10:03:00Z'))
    await tick(ctx)
    expect(reads(chain, 'getOrder')).toEqual(new Set([1]))
    expect(chain.sent.map((s) => s.fn)).toEqual(['expireOrder'])
  })

  test('a full pass reads everything once in a while, so closed orders leave the set', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, ctx } = filtered({ fullScanMs: 60_000 })
    chain.prices.set(TOKEN.toLowerCase(), PRICE)
    chain.addOrder(1n, { orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD }, farCheck)
    await tick(ctx)
    // Someone cancels it. The keeper does not look until the next full pass.
    chain.orders.set(1n, order({ status: 2, orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD }))
    setSystemTime(new Date('2026-12-19T10:00:30Z'))
    chain.polled.length = 0
    await tick(ctx)
    expect(chain.polled).toEqual([])
    expect([...ctx.openOrders]).toEqual([1n])
    setSystemTime(new Date('2026-12-19T10:01:05Z'))
    await tick(ctx)
    expect(reads(chain, 'getOrder')).toEqual(new Set([1]))
    expect([...ctx.openOrders]).toEqual([])
    expect(ctx.orderMeta?.has(1n)).toBe(false)
  })

  test('the price is read only for orders the filter could skip', async () => {
    const { chain, ctx } = filtered()
    chain.prices.set(TOKEN.toLowerCase(), PRICE)
    chain.addOrder(1n, { orderType: STOP_LIMIT, triggerPrice: 500n * WAD }, farCheck)
    chain.addOrder(2n, { orderType: TRAILING, peakPrice: PRICE }, farCheck)
    await tick(ctx)
    chain.multicalls.length = 0
    await tick(ctx)
    expect(chain.multicalls.filter((n) => n === 'currentPrice')).toEqual([])
    chain.addOrder(3n, { orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD }, farCheck)
    await tick(ctx)
    chain.multicalls.length = 0
    await tick(ctx)
    expect(chain.multicalls.filter((n) => n === 'currentPrice')).toHaveLength(1)
  })

  test('orders with nothing remembered yet (a restart, or just found) are read until they are known', async () => {
    const { chain, ctx } = filtered()
    chain.prices.set(TOKEN.toLowerCase(), PRICE)
    chain.addOrder(1n, { orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD }, farCheck)
    // The first tick finds the order (one read) and reads it to decide what to do (a second).
    await tick(ctx)
    await tick(ctx)
    expect(chain.polled.filter((p) => p === 'getOrder:1')).toHaveLength(2)
    ctx.orderMeta?.clear()
    await tick(ctx)
    expect(chain.polled.filter((p) => p === 'getOrder:1')).toHaveLength(3)
    await tick(ctx)
    expect(chain.polled.filter((p) => p === 'getOrder:1')).toHaveLength(3)
  })

  test('with the filter off every open order is read every tick, as before', async () => {
    const { chain, ctx } = rig({ batch: false })
    chain.prices.set(TOKEN.toLowerCase(), PRICE)
    chain.addOrder(1n, { orderType: LIMIT, side: SELL, triggerPrice: 2000n * WAD }, farCheck)
    await tick(ctx)
    await tick(ctx)
    await tick(ctx)
    // One read when it is found, then one in each tick.
    expect(chain.polled.filter((p) => p === 'getOrder:1')).toHaveLength(4)
    expect(chain.multicalls.includes('currentPrice')).toBe(false)
  })

  test('the skipped orders are counted, and one price is read per token however many orders it has', async () => {
    const { chain, ctx } = await afterFirstPass(20)
    const before = snap()
    chain.multicalls.length = 0
    await tick(ctx)
    expect(diff(before, 'prefilterSkipped')).toBe(20)
    expect(chain.multicalls.filter((n) => n === 'currentPrice')).toHaveLength(1)
  })

  test('an active plan is not read until it is due, and a paused plan is read every tick', async () => {
    setSystemTime(new Date('2026-12-19T10:00:00Z'))
    const { chain, ctx } = filtered()
    chain.addDca(1n, { status: 0, nextExecution: nowSec() + 3600 }, [true, 0, 0n, 0n])
    chain.addDca(2n, { status: 1, nextExecution: nowSec() + 3600 }, [false, 1, 0n, 0n])
    chain.addDca(3n, { status: 0, nextExecution: nowSec() + 864_000 }, [false, 2, 0n, 0n])
    await tick(ctx)
    // The first pass read both and found plan 1 not due: the fake chain does not know the time, so it says "executable" to prove it
    // is not asked.
    chain.polled.length = 0
    chain.sent.length = 0
    setSystemTime(new Date('2026-12-19T10:10:00Z'))
    const before = snap()
    await tick(ctx)
    expect(reads(chain, 'getDca')).toEqual(new Set([2]))
    expect(chain.sent).toEqual([])
    expect(diff(before, 'prefilterSkipped')).toBe(2)
    // Plan 1 is due and is read. Plan 3 is not due, but this tick is the full pass, which reads everything.
    setSystemTime(new Date('2026-12-19T11:00:05Z'))
    chain.polled.length = 0
    await tick(ctx)
    expect(reads(chain, 'getDca')).toEqual(new Set([1, 2, 3]))
    expect(chain.sent.map((s) => [s.fn, s.args[0]])).toEqual([['executeDca', 1n]])
  })
})

describe('starting the keeper', () => {
  const saved = { ...process.env }
  afterEach(() => {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
    Object.assign(process.env, saved)
  })

  test('off unless KEEPER_ENABLED is "true", and it says so', () => {
    process.env.KEEPER_ENABLED = 'false'
    expect(startKeeper()).toBeNull()
    expect(keeperStatus().enabled).toBe(false)
    expect(keeperStatus().notes.join(' ')).toContain('KEEPER_ENABLED')
  })

  test('on, but with no order contract address for the network, it does not start and names the variable', () => {
    process.env.KEEPER_ENABLED = 'true'
    process.env.KEEPER_NETWORK = 'arc'
    for (const k of Object.keys(process.env)) if (k.startsWith('VITE_ORDERS_ADDRESS')) delete process.env[k]
    expect(startKeeper()).toBeNull()
    expect(keeperStatus().running).toBe(false)
    expect(keeperStatus().lastError).toContain('VITE_ORDERS_ADDRESS_ARC_MAINNET')
  })

  test('on, with a contract but no key, it does not start and says the key is not set', () => {
    process.env.KEEPER_ENABLED = 'true'
    process.env.KEEPER_NETWORK = 'arc'
    process.env.VITE_ORDERS_ADDRESS_ARC_MAINNET = CONTRACT
    for (const k of Object.keys(process.env)) if (k.startsWith('KEEPER_PRIVATE_KEY')) delete process.env[k]
    expect(startKeeper()).toBeNull()
    expect(keeperStatus().lastError).toBe('Keeper private key is not set.')
  })
})
