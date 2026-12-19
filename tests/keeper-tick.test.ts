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
  peakPrice: bigint
}
interface Dca {
  status: number
  base: Address
  maxSlippageBps: number
  amountPerBuy: bigint
  budgetRemaining: bigint
}
type Check = readonly [boolean, number, bigint, bigint]

const nowSec = () => Math.floor(Date.now() / 1000)
const order = (over: Partial<Order> = {}): Order => ({ status: OPEN, orderType: LIMIT, side: SELL, expiry: nowSec() + 86_400, stopActivated: false, base: TOKEN, maxSlippageBps: 50, amountIn: 10n ** 18n, triggerPrice: 0n, peakPrice: 0n, ...over })

interface Sent {
  fn: string
  args: readonly unknown[]
  nonce: number
  gas: bigint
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
    switch (c.functionName) {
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
    multicall: async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) => contracts.map((c) => this.answer(c)),
    getGasPrice: async () => 20n * 10n ** 9n,
    estimateContractGas: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => this.estimate(functionName, args),
    estimateFeesPerGas: async () => ({ maxFeePerGas: 30n * 10n ** 9n, maxPriorityFeePerGas: 10n ** 9n }),
    getTransactionCount: async () => this.pendingNonce,
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: this.receipts.get(hash)?.ok ? 'success' : 'reverted' }),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: 'success', logs: this.receipts.get(hash)?.logs ?? [] }),
  }

  wallet = {
    account: { address: KEEPER },
    chain: undefined,
    writeContract: async (req: { functionName: string; args: readonly unknown[]; nonce: number; gas: bigint }) => {
      if (this.failSend) throw new Error('nonce too low')
      this.sent.push({ fn: req.functionName, args: req.args, nonce: req.nonce, gas: req.gas })
      const hash = `0x${(++this.hashes).toString(16).padStart(64, '0')}` as Hex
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
    expect(chain.sent).toEqual([{ fn: 'execute', args: [1n, ROUTER, '0xdeadbeef'], nonce: 10, gas: 240_000n }])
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
