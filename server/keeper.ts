/**
 * Built-in keeper. Optional: orders are escrowed on-chain and can be executed by anyone.
 *
 * Env (backend only):
 *   KEEPER_ENABLED=true               start the loop
 *   KEEPER_PRIVATE_KEY=0x...          the operator's own funded key (pays gas, earns the keeper fee)
 *   KEEPER_NETWORK=arc-testnet|arc    which network to watch (default arc-testnet)
 *   KEEPER_INTERVAL_MS=15000          poll interval
 *   KEEPER_SHARD_INDEX / KEEPER_SHARD_COUNT   split work across several keeper instances (default 0 / 1)
 *   KEEPER_MAX_ACTIONS_PER_TICK=25    cap on transactions sent per tick
 *   KEEPER_QUOTE_CONCURRENCY=4        parallel 0x quote requests
 *   KEEPER_STATE_SNAPSHOT=false       do not save or restore the open set (default: on when REDIS_URL is set)
 *   KEEPER_STATE_SAVE_MS=30000        how often the saved copy is written
 *   KEEPER_HISTORY_CHECK_PER_TICK=2   after a restore, multicalls per tick that re-read the whole history (0 = off)
 *
 * Scaling model: the keeper keeps an in-memory set of open orders and DCA plans. Each tick it
 * (1) reads only ids it has not seen yet, (2) refreshes the open set with batched Multicall3
 * reads (one eth_call per ~50 orders instead of two per order), (3) acts on at most
 * KEEPER_MAX_ACTIONS_PER_TICK items, and (4) puts failing items on exponential backoff so a
 * stuck order never consumes the budget. State is read directly from the contract (no log
 * scanning), so there is no block-0 backfill. A keeper that starts with nothing reads every id
 * from 1; with Redis the leader saves its cursors and open ids (keeper-state.ts), so a restart or
 * a takeover reads only what is new and re-checks the old ids in the background.
 */
import { createPublicClient, createWalletClient, erc20Abi, parseEventLogs, webSocket, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arc, arcTestnet } from 'viem/chains'
import { ordersAbi } from '../src/trading/ordersAbi'
import { getChain } from '../src/onchain-facts'
import { gateway } from './gateway/instance'
import { resolveRpcUrls, transportFor } from './rpc'
import { alerter } from './alerts'
import { applyGasFloor, expectedFeeUsdc6, isProfitable, loadKeeperKey, NonceTracker, StandbyGate, swapAmountAfterPlatformFee, type ProfitPolicy } from './keeper-core'
import { Backoff, chunk, inShard, mapLimit, metrics } from './scale'
import { redisSnapshotStore, restoreState, SnapshotSaver, sweepDone, takeSweepSpan, type SnapshotStore, type Sweep } from './keeper-state'
import { redisConfigured } from './redis'
import { redactSecrets } from './security'
import { confirmOrReplace, replaceBumpPercent } from './keeper-send'
import { dcaNotDue, farFromTrigger, skippableType, type OrderMeta } from './keeper-prefilter'
import harness from '../src/trading/testnet-harness.json'
import { NETS, ordersAddressFor, parseNetKey, wsUrlFor, type NetKey } from './networks'

const OPEN = 0
const ACTIVE_DCA = 0
const PAUSED_DCA = 1
const STOP_LIMIT = 3
const TRAILING_STOP = 4
const SELL = 1
const ORDER_BATCH = 50
const MULTICALL_BYTES = 16_384

interface Status {
  enabled: boolean
  running: boolean
  network: string
  keeperAddress: string | null
  role: 'primary' | 'standby'
  lastTick: number | null
  lastError: string | null
  executed: number
  shard: { index: number; count: number }
  openOrders: number
  openDcas: number
  backedOff: number
  /** Items that keep failing (an order or DCA plan and how many times): skipped for a while while the rest are served. */
  attention: { item: string; fails: number; retryInSec: number }[]
  /** When the tick in progress began (null between ticks). A tick that never ends is a stalled keeper. */
  tickStartedAt: number | null
  /** When this run of the keeper started (a standby that was just elected, a resume or a restart). The stall check counts from here, not from an old tick. */
  startedAt: number | null
  /** How many times the loop had to be restarted after an unexpected error. */
  loopRestarts: number
  /** After a restore from the saved copy: how far the re-read of the old ids is. Null when none is running. */
  historyCheck: { read: number; missed: number; orders: string; dcas: string } | null
  notes: string[]
}

const status: Status = {
  enabled: false,
  running: false,
  network: 'arc-testnet',
  keeperAddress: null,
  role: 'primary',
  lastTick: null,
  lastError: null,
  executed: 0,
  shard: { index: 0, count: 1 },
  openOrders: 0,
  openDcas: 0,
  backedOff: 0,
  attention: [],
  tickStartedAt: null,
  startedAt: null,
  loopRestarts: 0,
  historyCheck: null,
  notes: [],
}

export function keeperStatus(): Status & { balanceUsdc: number } {
  return { ...status, notes: [...status.notes], attention: [...status.attention], historyCheck: status.historyCheck ? { ...status.historyCheck } : null, balanceUsdc: metrics.keeper.balanceUsdc }
}

/** What a caller can do with a running keeper. */
export interface KeeperHandle {
  stop: () => void
}

export interface KeeperOptions {
  /** Tries to claim an item (an order or plan id) for this keeper. False means another keeper holds it right now. */
  lockItem?: (key: string) => Promise<boolean>
  unlockItem?: (key: string) => Promise<void>
  /** Where the saved copy of the open set lives. Default: Redis when it is configured, else none. */
  snapshots?: SnapshotStore | null
  /**
   * True under server/worker.ts: the replicas of a network share one leader lock, so exactly one keeper works and it must serve every id.
   * A shard setting (KEEPER_SHARD_COUNT above 1) would leave the other shards' orders unserved, so the keeper refuses to start (M1-4).
   */
  singleLeader?: boolean
}

function envInt(name: string, fallback: number, min: number, max: number): number {
  const n = Number(process.env[name])
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms))
}

interface OrderLite {
  status: number
  orderType: number
  side: number
  expiry: number
  stopActivated: boolean
  base: Address
  maxSlippageBps: number
  amountIn: bigint
  triggerPrice: bigint
  /** Upper target of an OCO order, the limit of a stop-limit. */
  limitPrice?: bigint
  peakPrice: bigint
}

interface DcaLite {
  status: number
  base: Address
  maxSlippageBps: number
  amountPerBuy: bigint
  budgetRemaining: bigint
  /** When the next run is due (unix seconds). */
  nextExecution?: number
}

type Check = readonly [boolean, number, bigint, bigint]
type Wallet = ReturnType<typeof createWalletClient>

/** What the keeper needs from the quote gateway. Tests pass a fake; the running keeper uses the process-wide one. */
export type QuoteSource = Pick<typeof gateway, 'supportsChain' | 'rank'>

export interface Ctx {
  publicClient: PublicClient
  wallet: Wallet
  address: Address
  chainId: number
  shard: { index: number; count: number }
  maxActions: number
  quoteConcurrency: number
  quoteToken?: Address
  orderCursor: bigint
  dcaCursor: bigint
  openOrders: Set<bigint>
  openDcas: Set<bigint>
  /** Ids whose first read failed and must be read again. */
  retryOrders: Set<bigint>
  retryDcas: Set<bigint>
  backoff: Backoff
  lockItem?: (key: string) => Promise<boolean>
  unlockItem?: (key: string) => Promise<void>
  role: 'primary' | 'standby'
  standby: StandbyGate
  profit: ProfitPolicy
  gasFloorWei: bigint
  usdc: Address
  feeBps: number
  /** Protocol fee in bps (contract v3), taken in USDC from the spend of a buy or DCA purchase. 0 on older contracts. */
  platformBps: number
  /** When the contract parameters and the wallet balance were last read. They change rarely, so they are not read every tick. */
  paramsAt: number
  balanceAt: number
  /** Flat keeper fee in USDC units (contract v3.1), paid in USDC. 0 on older contracts. */
  keeperFlatFee: bigint
  /** True when the contract has executeMany (v2) and batching is not disabled. Unknown until the first check. */
  batch: boolean | undefined
  batchMax: number
  /** How long to wait for a sent transaction to be mined before looking at it again (ms). */
  confirmMs: number
  /**
   * Skip reading open orders whose token price is more than this many bps from their trigger, and plans that are not due yet
   * (keeper-prefilter.ts, M2-3). Undefined reads every open order every tick.
   */
  prefilterBandBps?: number
  /** With the filter on, every this many ms everything is read once, which also drops closed orders from the set. */
  fullScanMs?: number
  lastFullScanAt?: number
  /** What is known of each open order that cannot change, and when each active plan is next due. Filled as they are read. */
  orderMeta?: Map<bigint, OrderMeta>
  dcaNext?: Map<bigint, number>
  /** A transaction still out of a block after that wait is sent again with fees raised by this percent. 0 never replaces. */
  replaceBumpPercent: number
  /** Quote source. Default: the process-wide gateway. */
  quotes?: QuoteSource
  /** False once this keeper must send nothing more (stopped, paused, or no longer the leader). Checked before the claims and before every send. */
  alive?: () => boolean
  /** The re-read of the old ids after a restore from the saved copy (keeper-state.ts). */
  sweep?: Sweep
}

/**
 * Batched reads that tolerate individual failures: a call that reverts yields `undefined` for that
 * slot instead of failing the whole batch, so one bad item cannot stall every other order.
 */
async function multi<T>(ctx: Ctx, calls: { functionName: string; args: readonly unknown[] }[]): Promise<(T | undefined)[]> {
  metrics.keeper.rpcMulticalls += 1
  const res = (await ctx.publicClient.multicall({
    contracts: calls.map((c) => ({ address: ctx.address, abi: ordersAbi, functionName: c.functionName, args: c.args })) as never,
    allowFailure: true,
    batchSize: MULTICALL_BYTES,
  })) as unknown as { status: 'success' | 'failure'; result?: unknown }[]
  return res.map((r) => (r.status === 'success' ? (r.result as T) : undefined))
}

/** How long the contract parameters and the keeper balance are reused between ticks (KEEPER_PARAMS_TTL_MS, KEEPER_BALANCE_TTL_MS). */
const PARAMS_TTL_MS = Math.max(0, Number(process.env.KEEPER_PARAMS_TTL_MS ?? 30_000) || 0)
const BALANCE_TTL_MS = Math.max(0, Number(process.env.KEEPER_BALANCE_TTL_MS ?? 30_000) || 0)

/** The network this process keeps, for log lines. */
const keeperNetKey = () => parseNetKey(process.env.KEEPER_NETWORK)

export function startKeeper(opts: KeeperOptions = {}): KeeperHandle | null {
  status.enabled = process.env.KEEPER_ENABLED === 'true'
  status.notes = []
  status.lastError = null
  if (!status.enabled) {
    status.notes.push('Keeper disabled (KEEPER_ENABLED is not "true").')
    return null
  }
  const net = parseNetKey(process.env.KEEPER_NETWORK)
  const mainnet = net === 'arc'
  const chain = mainnet ? arc : arcTestnet
  const compassChain = mainnet ? 'Arc' : 'Arc_Testnet'
  const ordersAddress = ordersAddressFor(net)
  const facts = getChain(chain.id)
  if (!ordersAddress || !facts) {
    status.lastError = `Orders contract address is not configured for ${mainnet ? 'Arc mainnet (VITE_ORDERS_ADDRESS_ARC_MAINNET)' : 'Arc Testnet (VITE_ORDERS_ADDRESS_ARC_TESTNET)'}.`
    return null
  }
  const loaded = loadKeeperKey(process.env, undefined, net)
  if (!loaded.key) {
    status.lastError = loaded.error ?? 'Keeper private key is missing or malformed.'
    return null
  }
  const pk = loaded.key
  const role = process.env.KEEPER_ROLE === 'standby' ? 'standby' : 'primary'
  // A standby watches every item; sharding only applies to primaries.
  const shardCount = role === 'standby' ? 1 : envInt('KEEPER_SHARD_COUNT', 1, 1, 256)
  const shardIndex = role === 'standby' ? 0 : envInt('KEEPER_SHARD_INDEX', 0, 0, shardCount - 1)
  if (opts.singleLeader && shardCount > 1) {
    status.lastError = `KEEPER_SHARD_COUNT=${shardCount} cannot be used by a keeper worker: the replicas of a network share one leader lock, so only one of them works and the orders of the other ${shardCount - 1} shard(s) would never be executed. Remove KEEPER_SHARD_COUNT (a second replica is a standby, see KEEPER_REPLICAS), or run each shard as its own process with its own key.`
    return null
  }
  const transport = transportFor(resolveRpcUrls(compassChain, facts.rpcUrls), `keeper:${compassChain}`)
  const account = privateKeyToAccount(pk as Hex)
  const ctx: Ctx = {
    publicClient: createPublicClient({ chain, transport }) as PublicClient,
    wallet: createWalletClient({ account, chain, transport }),
    address: ordersAddress,
    chainId: chain.id,
    shard: { index: shardIndex, count: shardCount },
    maxActions: envInt('KEEPER_MAX_ACTIONS_PER_TICK', 25, 1, 500),
    quoteConcurrency: envInt('KEEPER_QUOTE_CONCURRENCY', 4, 1, 32),
    orderCursor: 1n,
    dcaCursor: 1n,
    openOrders: new Set(),
    openDcas: new Set(),
    lockItem: opts.lockItem,
    unlockItem: opts.unlockItem,
    retryOrders: new Set(),
    retryDcas: new Set(),
    // Short, capped backoff: a stop-loss that could not fill a moment ago may be fillable seconds later,
    // so an item should never sit out minutes. Raise these only to protect a tight RPC budget.
    backoff: new Backoff(envInt('KEEPER_BACKOFF_BASE_MS', 5_000, 500, 600_000), envInt('KEEPER_BACKOFF_MAX_MS', 60_000, 1_000, 3_600_000)),
    role,
    standby: new StandbyGate(envInt('KEEPER_STANDBY_GRACE_MS', 90_000, 1000, 3_600_000)),
    // Testnet fees are worth nothing, so profitability only gates mainnet unless set explicitly.
    profit: {
      // An empty value (a compose variable with no default) counts as not set.
      require: (process.env.KEEPER_REQUIRE_PROFIT?.trim() || (mainnet ? 'true' : 'false')) !== 'false',
      marginBps: envInt('KEEPER_PROFIT_MARGIN_BPS', 0, 0, 100_000),
      minFeeUsdc6: BigInt(envInt('KEEPER_MIN_FEE_USDC_MICRO', 0, 0, 1_000_000_000)),
    },
    gasFloorWei: BigInt(envInt('KEEPER_MIN_GAS_PRICE_GWEI', 20, 0, 10_000)) * 1_000_000_000n,
    usdc: (facts.usdc?.address ?? '0x3600000000000000000000000000000000000000') as Address,
    feeBps: 10,
    platformBps: 0,
    paramsAt: 0,
    balanceAt: 0,
    keeperFlatFee: 0n,
    batch: process.env.KEEPER_USE_BATCH === 'false' ? false : undefined,
    batchMax: envInt('KEEPER_BATCH_MAX', 10, 2, 50),
    confirmMs: envInt('KEEPER_CONFIRM_TIMEOUT_MS', 60_000, 1_000, 600_000),
    prefilterBandBps: process.env.KEEPER_PREFILTER === 'false' ? undefined : envInt('KEEPER_PREFILTER_BAND_BPS', 50, 0, 5_000),
    fullScanMs: envInt('KEEPER_FULL_SCAN_MS', 300_000, 10_000, 3_600_000),
    orderMeta: new Map(),
    dcaNext: new Map(),
    replaceBumpPercent: replaceBumpPercent(process.env.KEEPER_REPLACE_BUMP_PERCENT),
  }
  status.network = mainnet ? 'arc' : 'arc-testnet'
  status.keeperAddress = account.address
  status.role = role
  status.shard = ctx.shard
  status.running = true
  status.startedAt = Date.now()
  if (role === 'standby') status.notes.push(`Standby: acts on an item only after it stayed actionable for ${envInt('KEEPER_STANDBY_GRACE_MS', 90_000, 1000, 3_600_000)} ms.`)
  if (!gateway.supportsChain(chain.id)) {
    status.notes.push('No swap provider supports this chain: only maintenance calls (expire, activate, trail) run, swaps cannot.')
  } else if (!mainnet) {
    status.notes.push(`Testnet: swaps are filled through the test routers (${gateway.providers.filter((p) => p.supports(chain.id)).map((p) => p.id).join(', ')}) at the public test-feed price.`)
  }

  const interval = envInt('KEEPER_INTERVAL_MS', 15_000, 500, 3_600_000)
  const minTickGap = envInt('KEEPER_MIN_TICK_MS', 1000, 250, 60_000)

  // Event wake: a new order or DCA plan ends the idle sleep early instead of waiting out the interval.
  // Polling stays as the fallback, so a dropped socket only costs latency, never correctness.
  const wsUrl = wsUrlFor(net)
  if (wsUrl) status.notes.push('Event wake enabled (WebSocket). Polling remains the fallback.')
  // Testnet only: the test price feeds go stale after a few hours, and a stale feed makes the contract refuse
  // every new order. Re-stamping them (price unchanged) is free for users and keeps the testnet usable.
  const keepFeedsFresh = !mainnet && process.env.KEEPER_REFRESH_TEST_FEEDS !== 'false'
  const snapshots = opts.snapshots !== undefined ? opts.snapshots : redisConfigured() && process.env.KEEPER_STATE_SNAPSHOT !== 'false' ? redisSnapshotStore(net, ctx.shard) : null
  const state = snapshots ? stateHooks(snapshots, envInt('KEEPER_STATE_SAVE_MS', 30_000, 5_000, 3_600_000), envInt('KEEPER_HISTORY_CHECK_PER_TICK', 2, 0, 50), net) : {}
  return runKeeperLoop(ctx, {
    ...state,
    net,
    keeperAddress: account.address,
    interval,
    minTickGap,
    keepFeedsFresh,
    tick,
    refreshFeeds: refreshStaleTestFeeds,
    watch: wsUrl
      ? (wake) =>
          startEventWake(ctx, chain, wsUrl, () => {
            metrics.keeper.wakeups += 1
            wake()
          })
      : undefined,
    crashPause: crashPauseMs,
  })
}

/** The restore and persist steps of the loop for one saved-state store. */
function stateHooks(store: SnapshotStore, saveEveryMs: number, sweepPerTick: number, net: NetKey): Pick<LoopDeps, 'restore' | 'persist'> {
  const saver = new SnapshotSaver(store, saveEveryMs)
  return {
    restore: async (ctx) => {
      const t0 = Date.now()
      const r = await restoreState(ctx, store, t0, sweepPerTick)
      if (!r.restored) {
        console.log(`[keeper@${net}] no saved state used (${r.why}): reading every order from id 1`)
        return
      }
      const note = `Restored ${r.orders} open orders and ${r.dcas} DCA plans saved ${Math.round(r.ageMs / 1000)} s ago; reading only ids from ${r.orderCursor} (orders) and ${r.dcaCursor} (plans).`
      status.notes = status.notes.filter((n) => !n.startsWith('Restored '))
      status.notes.push(note)
      console.log(`[keeper@${net}] ${note} The old ids are re-read in the background${ctx.sweep ? '' : ' (off)'}.`)
    },
    persist: async (ctx, force) => {
      await saver.save(ctx, Date.now(), force)
    },
  }
}

/** How long the supervisor waits after a pass of the loop crashed: 2 s, doubling to a minute, plus up to a second of jitter. */
export function crashPauseMs(crashes: number, rand: () => number = Math.random): number {
  return Math.min(60_000, 1_000 * 2 ** Math.min(crashes, 6)) + Math.floor(rand() * 1_000)
}

export interface LoopDeps {
  net: NetKey
  /** The keeper wallet, for the low-balance alert. */
  keeperAddress: Address
  interval: number
  minTickGap: number
  keepFeedsFresh: boolean
  tick: (ctx: Ctx) => Promise<unknown>
  refreshFeeds: (ctx: Ctx) => Promise<void>
  /** Starts the event wake. Calling `wake` ends the idle sleep early. Returns what stops it. */
  watch?: (wake: () => void) => (() => void) | null
  /** Pause after a pass of the loop crashed (milliseconds). */
  crashPause: (crashes: number) => number
  /** Runs once before the first tick: loads the saved copy of the open set. A failure is logged and the keeper reads the whole history. */
  restore?: (ctx: Ctx) => Promise<void>
  /** Runs after each tick and (forced) when the loop stops: writes the saved copy. Throttled by the caller. */
  persist?: (ctx: Ctx, force: boolean) => Promise<void>
  /** Where the failing-ticks and low-balance alerts go. Default: the process-wide alerter. */
  alerts?: Pick<typeof alerter, 'set'>
}

/**
 * The keeper's loop and its supervisor, apart from how the context is built, so tests can run it with a fake tick.
 * Each pass runs `tick`, publishes the status, then sleeps until the interval ends or a wake call. A tick that throws is
 * counted and the loop goes on. A pass that throws outside a tick (a bug) is counted in `loopRestarts` and restarted after a
 * growing pause, so a bug in one pass cannot leave a keeper that looks alive and does nothing.
 */
export function runKeeperLoop(ctx: Ctx, d: LoopDeps): KeeperHandle {
  const { net, interval, minTickGap } = d
  const alerts = d.alerts ?? alerter
  let wakeIdle: (() => void) | null = null
  const idle = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        wakeIdle = null
        resolve()
      }
      const timer = setTimeout(done, ms)
      wakeIdle = done
    })
  let stopped = false
  // The tick checks this before it claims and before each send, so a stopped keeper does not finish a round it began as leader.
  ctx.alive = () => !stopped
  const unwatch = d.watch ? d.watch(() => wakeIdle?.()) : null
  let lastFeedCheck = 0
  let lastIdleLog = 0
  let restored = false
  const loop = async () => {
    if (!restored) {
      restored = true
      await d.restore?.(ctx).catch((e: unknown) => console.warn(`[keeper@${net}] could not load the saved state, reading every order: ${e instanceof Error ? redactSecrets(e.message).slice(0, 160) : 'unknown error'}`))
    }
    while (!stopped) {
      const started = Date.now()
      try {
        status.tickStartedAt = started
        await d.tick(ctx)
        if (d.keepFeedsFresh && started - lastFeedCheck > 10 * 60_000) {
          lastFeedCheck = started
          await d.refreshFeeds(ctx).catch((e: unknown) => {
            status.notes = status.notes.filter((n) => !n.startsWith('Test feed refresh'))
            status.notes.push(`Test feed refresh failed: ${e instanceof Error ? redactSecrets(e.message).slice(0, 120) : 'unknown error'}`)
          })
        }
        status.lastError = null
        metrics.keeper.consecutiveTickErrors = 0
        metrics.keeper.lastOkTickAt = Date.now()
      } catch (e) {
        status.lastError = e instanceof Error ? redactSecrets(e.message).slice(0, 300) : 'unknown error'
        metrics.keeper.consecutiveTickErrors += 1
      }
      status.tickStartedAt = null
      void alerts.set('keeper:ticks', metrics.keeper.consecutiveTickErrors >= 3, `${NETS[net].label} keeper ticks are failing (${metrics.keeper.consecutiveTickErrors} in a row): ${status.lastError ?? ''}`)
      const minBalance = Number(process.env.KEEPER_MIN_BALANCE_USDC ?? 1)
      void alerts.set('keeper:balance', metrics.keeper.balanceUsdc >= 0 && metrics.keeper.balanceUsdc < minBalance, `${NETS[net].label} keeper wallet is low: ${metrics.keeper.balanceUsdc} USDC (minimum ${minBalance}). Fund ${d.keeperAddress}.`)
      metrics.keeper.ticks += 1
      metrics.keeper.lastTickMs = Date.now() - started
      status.lastTick = Date.now()
      status.openOrders = ctx.openOrders.size
      status.openDcas = ctx.openDcas.size
      void d.persist?.(ctx, false).catch(() => undefined)
      // A quiet keeper is not a broken one: say so now and then, so logs show it is alive and what it is waiting for.
      if (Date.now() - lastIdleLog > 600_000) {
        lastIdleLog = Date.now()
        console.log(`[keeper@${net}] alive: ${ctx.openOrders.size} open orders, ${ctx.openDcas.size} DCA plans, ${metrics.keeper.executed} executed so far, balance ${metrics.keeper.balanceUsdc} USDC`)
      }
      status.backedOff = ctx.backoff.size
      status.attention = ctx.backoff.stuck(3).map((x) => ({ item: x.key.startsWith('o') ? `order #${x.key.slice(1)}` : x.key.startsWith('d') ? `DCA plan #${x.key.slice(1)}` : x.key, fails: x.fails, retryInSec: Math.ceil(x.retryInMs / 1000) }))
      metrics.keeper.openOrders = ctx.openOrders.size
      metrics.keeper.openDcas = ctx.openDcas.size
      // Sleep the remainder so a slow tick never stacks on the next one.
      const elapsed = Date.now() - started
      if (elapsed < minTickGap) await sleep(minTickGap - elapsed)
      if (stopped) break
      await idle(Math.max(0, interval - (Date.now() - started)))
    }
  }
  const supervise = async () => {
    let crashes = 0
    while (!stopped) {
      const began = Date.now()
      try {
        await loop()
        return
      } catch (e) {
        status.tickStartedAt = null
        status.loopRestarts += 1
        status.lastError = e instanceof Error ? redactSecrets(e.message).slice(0, 300) : 'the keeper loop failed'
        console.error(`[keeper@${net}] loop crashed, restarting: ${status.lastError}`)
      }
      // A pass that ran for a minute before failing is not a crash loop: reset the pause.
      crashes = Date.now() - began > 60_000 ? 1 : crashes + 1
      await sleep(d.crashPause(crashes))
    }
  }
  void supervise()
  return {
    stop: () => {
      stopped = true
      status.running = false
      try {
        unwatch?.()
      } catch {
        /* the socket is already gone */
      }
      wakeIdle?.()
      // The next leader starts from the freshest copy. If the store is down this simply fails.
      void d.persist?.(ctx, true).catch(() => undefined)
    },
  }
}

const feedAbi = [
  { type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] },
  { type: 'function', name: 'refresh', stateMutability: 'nonpayable', inputs: [], outputs: [] },
] as const

/** Test feeds older than this get re-stamped. The contract's own limit is up to 48 hours. */
const TEST_FEED_MAX_AGE_S = 6 * 3600

/** Re-stamps the harness test feeds (USDC and every test asset) that are close to going stale. */
async function refreshStaleTestFeeds(ctx: Ctx): Promise<void> {
  const h = harness as { usdcFeed?: string; assets?: { feed: string }[] }
  const feeds = [h.usdcFeed, ...(h.assets ?? []).map((a) => a.feed)].filter((a): a is string => Boolean(a)) as Address[]
  if (feeds.length === 0) return
  const reads = await ctx.publicClient.multicall({
    contracts: feeds.map((f) => ({ address: f, abi: feedAbi, functionName: 'latestRoundData' as const })),
    allowFailure: true,
  })
  const now = Math.floor(Date.now() / 1000)
  for (let i = 0; i < feeds.length; i++) {
    const r = reads[i]
    if (r.status !== 'success') continue
    if (now - Number(r.result[3]) < TEST_FEED_MAX_AGE_S) continue
    await ctx.wallet.writeContract({ address: feeds[i], abi: feedAbi, functionName: 'refresh', account: ctx.wallet.account, chain: ctx.wallet.chain } as never)
    metrics.keeper.maintenanceCalls += 1
  }
}

/** Starts over for one kind of item: the saved cursor was past the contract's own counter. */
function forgetOrders(ctx: Ctx, kind: 'orders' | 'plans', next: bigint): void {
  console.warn(`[keeper] the saved cursor for ${kind} is past the contract (next id ${next}): ignoring the saved state and reading from id 1`)
  if (kind === 'orders') {
    ctx.orderCursor = 1n
    ctx.openOrders.clear()
    ctx.retryOrders.clear()
    ctx.orderMeta?.clear()
  } else {
    ctx.dcaCursor = 1n
    ctx.openDcas.clear()
    ctx.retryDcas.clear()
    ctx.dcaNext?.clear()
  }
  ctx.sweep = undefined
  status.historyCheck = null
}

/**
 * The background re-read after a restore: a few multicalls per tick over ids 1 up to the cursor the saved copy
 * started from, adding any open order or plan the copy did not have. It runs behind the normal work and never
 * throws, so a slow or failing node cannot stop the keeper from serving what it already knows.
 */
async function sweepHistory(ctx: Ctx): Promise<void> {
  const s = ctx.sweep
  if (!s) return
  try {
    for (let n = 0; n < s.perTick && s.order < s.orderEnd; n++) {
      const { ids, next } = takeSweepSpan(s.order, s.orderEnd, ctx.shard, ORDER_BATCH * 2)
      const orders = ids.length > 0 ? await multi<OrderLite>(ctx, ids.map((id) => ({ functionName: 'getOrder', args: [id] }))) : []
      ids.forEach((id, i) => {
        const o = orders[i]
        if (!o) ctx.retryOrders.add(id)
        else if (o.status === OPEN && !ctx.openOrders.has(id)) {
          ctx.openOrders.add(id)
          s.missed += 1
        }
      })
      s.read += ids.length
      s.order = next
    }
    for (let n = 0; n < s.perTick && s.dca < s.dcaEnd; n++) {
      const { ids, next } = takeSweepSpan(s.dca, s.dcaEnd, ctx.shard, ORDER_BATCH * 2)
      const dcas = ids.length > 0 ? await multi<DcaLite>(ctx, ids.map((id) => ({ functionName: 'getDca', args: [id] }))) : []
      ids.forEach((id, i) => {
        const d = dcas[i]
        if (!d) ctx.retryDcas.add(id)
        else if (d.status <= PAUSED_DCA && !ctx.openDcas.has(id)) {
          ctx.openDcas.add(id)
          s.missed += 1
        }
      })
      s.read += ids.length
      s.dca = next
    }
  } catch (e) {
    // The same ids are tried again next tick, because the sweep only moves after a read that worked.
    console.warn(`[keeper] history check paused: ${e instanceof Error ? redactSecrets(e.message).slice(0, 160) : 'unknown error'}`)
  }
  if (sweepDone(s)) {
    if (s.missed > 0) console.warn(`[keeper] history check done: ${s.missed} open orders or plans were missing from the saved state and are now being served`)
    else console.log(`[keeper] history check done: ${s.read} ids re-read, the saved state was complete`)
    status.historyCheck = null
    ctx.sweep = undefined
  } else {
    status.historyCheck = { read: s.read, missed: s.missed, orders: `${s.order - 1n}/${s.orderEnd - 1n}`, dcas: `${s.dca - 1n}/${s.dcaEnd - 1n}` }
  }
}

interface Candidate {
  fn: 'execute' | 'executeDca'
  id: bigint
  sellToken: Address
  buyToken: Address
  sellAmount: bigint
  slippageBps: number
}

/**
 * The oracle price of each token that has an open order the filter could skip: one call per token, however many orders it has.
 * A price that cannot be read is left out, and the orders of that token are read as usual.
 */
async function readPrices(ctx: Ctx): Promise<Map<string, bigint>> {
  const out = new Map<string, bigint>()
  const bases = new Set<string>()
  for (const id of ctx.openOrders) {
    const m = ctx.orderMeta?.get(id)
    if (m && skippableType(m.orderType)) bases.add(m.base.toLowerCase())
  }
  for (const part of chunk([...bases], ORDER_BATCH * 2)) {
    try {
      const res = await multi<readonly [bigint, bigint]>(ctx, part.map((b) => ({ functionName: 'currentPrice', args: [b] })))
      part.forEach((b, i) => {
        const r = res[i]
        if (r && r[0] > 0n) out.set(b, r[0])
      })
    } catch {
      // The reads below will go on as if there were no filter.
    }
  }
  return out
}

/** One pass: read what changed, decide what is actionable, send the transactions. Exported so tests can drive it with a fake chain. */
export async function tick(ctx: Ctx) {
  const { publicClient, address } = ctx
  const quotes: QuoteSource = ctx.quotes ?? gateway
  const [nextOrderId, nextDcaId] = await Promise.all([
    publicClient.readContract({ address, abi: ordersAbi, functionName: 'nextOrderId' }),
    publicClient.readContract({ address, abi: ordersAbi, functionName: 'nextDcaId' }),
  ])
  ctx.quoteToken ??= await publicClient.readContract({ address, abi: ordersAbi, functionName: 'quote' })
  const quoteToken = ctx.quoteToken
  // Fees and limits change only when the owner changes them (and a raise waits out the config delay), and the balance only
  // moves when this wallet sends. Reading them every tick was most of a quiet keeper's RPC traffic, so they are read now and then.
  const sinceParams = Date.now() - ctx.paramsAt
  if (sinceParams > PARAMS_TTL_MS || ctx.paramsAt === 0) {
    ctx.feeBps = Number(await publicClient.readContract({ address, abi: ordersAbi, functionName: 'keeperFeeBps' }))
    // v3 only: an older contract has no protocolConfig and charges no protocol fee.
    const protocol = await publicClient.readContract({ address, abi: ordersAbi, functionName: 'protocolConfig' }).catch(() => null)
    ctx.platformBps = protocol ? Number(protocol.platformFeeBps) : 0
    ctx.keeperFlatFee = protocol ? protocol.keeperFlatFee : 0n
    ctx.paramsAt = Date.now()
  }
  if (Date.now() - ctx.balanceAt > BALANCE_TTL_MS || ctx.balanceAt === 0) {
    const balance = await publicClient.readContract({ address: ctx.usdc, abi: erc20Abi, functionName: 'balanceOf', args: [ctx.wallet.account!.address] }).catch(() => null)
    if (balance !== null) metrics.keeper.balanceUsdc = Number(balance) / 1e6
    ctx.balanceAt = Date.now()
  }
  const now = BigInt(Math.floor(Date.now() / 1000))
  const nowKey = Date.now()

  // A cursor ahead of the contract means the saved state is from another history (a redeploy, a chain reset): read it all again.
  if (ctx.orderCursor > nextOrderId) forgetOrders(ctx, 'orders', nextOrderId)
  if (ctx.dcaCursor > nextDcaId) forgetOrders(ctx, 'plans', nextDcaId)

  // 1. Discover new ids (only ones in this shard) and keep the still-open ones.
  // A read that failed (RPC hiccup) is retried next tick instead of being skipped for good.
  const newOrderIds: bigint[] = [...ctx.retryOrders]
  ctx.retryOrders.clear()
  for (let id = ctx.orderCursor; id < nextOrderId; id++) if (inShard(id, ctx.shard.index, ctx.shard.count)) newOrderIds.push(id)
  for (const ids of chunk(newOrderIds, ORDER_BATCH * 2)) {
    const orders = await multi<OrderLite>(ctx, ids.map((id) => ({ functionName: 'getOrder', args: [id] })))
    ids.forEach((id, i) => {
      const o = orders[i]
      if (!o) ctx.retryOrders.add(id)
      else if (o.status === OPEN) ctx.openOrders.add(id)
    })
  }
  ctx.orderCursor = nextOrderId

  const newDcaIds: bigint[] = [...ctx.retryDcas]
  ctx.retryDcas.clear()
  for (let id = ctx.dcaCursor; id < nextDcaId; id++) if (inShard(id, ctx.shard.index, ctx.shard.count)) newDcaIds.push(id)
  for (const ids of chunk(newDcaIds, ORDER_BATCH * 2)) {
    const dcas = await multi<DcaLite>(ctx, ids.map((id) => ({ functionName: 'getDca', args: [id] })))
    ids.forEach((id, i) => {
      const d = dcas[i]
      if (!d) ctx.retryDcas.add(id)
      else if (d.status <= PAUSED_DCA) ctx.openDcas.add(id)
    })
  }
  ctx.dcaCursor = nextDcaId
  await sweepHistory(ctx)

  const maintenance: { fn: 'expireOrder' | 'activateStop' | 'pokeTrailing'; id: bigint }[] = []
  const candidates: Candidate[] = []

  // 2. Refresh open orders in batches: [getOrder, checkOrder] per id. With the filter on, an order whose token price is far from its
  // trigger is not read (see keeper-prefilter.ts); one pass in every fullScanMs reads them all.
  const band = ctx.prefilterBandBps
  const filterOn = band !== undefined
  const fullPass = !filterOn || nowKey - (ctx.lastFullScanAt ?? 0) >= (ctx.fullScanMs ?? 300_000)
  if (filterOn && fullPass) ctx.lastFullScanAt = nowKey
  if (filterOn) {
    ctx.orderMeta ??= new Map()
    ctx.dcaNext ??= new Map()
  }
  const prices = filterOn && !fullPass ? await readPrices(ctx) : null
  const nowSecNum = Number(now)
  const dueOrders = [...ctx.openOrders].filter((id) => {
    const ready = ctx.backoff.ready(`o${id}`, nowKey)
    if (!ready) {
      metrics.keeper.skippedBackoff += 1
      return false
    }
    if (prices && band !== undefined) {
      const m = ctx.orderMeta?.get(id)
      const price = m ? prices.get(m.base.toLowerCase()) : undefined
      if (m && price !== undefined && farFromTrigger(m, price, band, nowSecNum)) {
        metrics.keeper.prefilterSkipped += 1
        return false
      }
    }
    return true
  })
  for (const ids of chunk(dueOrders, ORDER_BATCH)) {
    const res = await multi<OrderLite | Check>(ctx, ids.flatMap((id) => [{ functionName: 'getOrder', args: [id] }, { functionName: 'checkOrder', args: [id] }]))
    ids.forEach((id, i) => {
      const o = res[i * 2] as OrderLite | undefined
      const checked = res[i * 2 + 1] as Check | undefined
      if (!o || !checked) {
        // Unreadable right now: back off this item only and carry on with the rest.
        ctx.backoff.fail(`o${id}`)
        return
      }
      const [executable, , price18] = checked
      if (o.status !== OPEN) {
        ctx.openOrders.delete(id)
        ctx.orderMeta?.delete(id)
        ctx.backoff.clear(`o${id}`)
        return
      }
      ctx.orderMeta?.set(id, { orderType: o.orderType, side: o.side, expiry: o.expiry, triggerPrice: o.triggerPrice, limitPrice: o.limitPrice ?? 0n, base: o.base })
      if (now >= BigInt(o.expiry)) {
        maintenance.push({ fn: 'expireOrder', id })
        return
      }
      if (o.orderType === TRAILING_STOP && price18 > o.peakPrice) maintenance.push({ fn: 'pokeTrailing', id })
      if (o.orderType === STOP_LIMIT && !o.stopActivated && price18 > 0n && price18 <= o.triggerPrice) maintenance.push({ fn: 'activateStop', id })
      if (executable) {
        const sell = o.side === SELL
        candidates.push({ fn: 'execute', id, sellToken: sell ? o.base : quoteToken, buyToken: sell ? quoteToken : o.base, sellAmount: o.amountIn, slippageBps: o.maxSlippageBps })
      }
    })
  }

  // 3. Refresh open DCA plans.
  const dueDcas = [...ctx.openDcas].filter((id) => {
    const ready = ctx.backoff.ready(`d${id}`, nowKey)
    if (!ready) {
      metrics.keeper.skippedBackoff += 1
      return false
    }
    const next = filterOn && !fullPass ? ctx.dcaNext?.get(id) : undefined
    if (next !== undefined && dcaNotDue(next, nowSecNum)) {
      metrics.keeper.prefilterSkipped += 1
      return false
    }
    return true
  })
  for (const ids of chunk(dueDcas, ORDER_BATCH)) {
    const res = await multi<DcaLite | Check>(ctx, ids.flatMap((id) => [{ functionName: 'getDca', args: [id] }, { functionName: 'checkDca', args: [id] }]))
    ids.forEach((id, i) => {
      const d = res[i * 2] as DcaLite | undefined
      const checked = res[i * 2 + 1] as Check | undefined
      if (!d || !checked) {
        ctx.backoff.fail(`d${id}`)
        return
      }
      const [executable] = checked
      if (d.status > PAUSED_DCA) {
        ctx.openDcas.delete(id)
        ctx.dcaNext?.delete(id)
        ctx.backoff.clear(`d${id}`)
        return
      }
      // Only an active plan is skipped until it is due; a paused one is read as before.
      if (d.status === ACTIVE_DCA && typeof d.nextExecution === 'number') ctx.dcaNext?.set(id, d.nextExecution)
      else ctx.dcaNext?.delete(id)
      if (d.status !== ACTIVE_DCA || !executable) return
      const amountIn = d.amountPerBuy < d.budgetRemaining ? d.amountPerBuy : d.budgetRemaining
      candidates.push({ fn: 'executeDca', id, sellToken: quoteToken, buyToken: d.base, sellAmount: amountIn, slippageBps: d.maxSlippageBps })
    })
  }

  // With the contract's keeper allowlist on, a wallet that is not on it would only burn gas on reverted calls.
  // Maintenance (expire, activate, trail) stays open to everyone, so only fills are held back.
  const gate = await publicClient
    .multicall({
      allowFailure: true,
      contracts: [
        { address, abi: ordersAbi, functionName: 'keeperAllowlistEnabled' },
        { address, abi: ordersAbi, functionName: 'authorizedKeepers', args: [ctx.wallet.account!.address] },
      ],
    })
    .catch(() => null)
  const blocked = gate !== null && gate[0].status === 'success' && gate[0].result === true && !(gate[1].status === 'success' && gate[1].result === true)
  const blockedNote = 'The contract keeper allowlist is on and this wallet is not authorized: fills are paused until the owner authorizes it.'
  status.notes = status.notes.filter((n) => n !== blockedNote)
  if (blocked) {
    status.notes.push(blockedNote)
    candidates.length = 0
  }

  // 4. Act, bounded per tick. Maintenance is cheap and unblocks orders, so it goes first.
  // A standby keeper only acts on items that stayed actionable past its grace period.
  const keyOf = (c: Candidate) => `${c.fn === 'execute' ? 'o' : 'd'}${c.id}`
  const mKey = (m: { fn: string; id: bigint }) => `m:${m.fn}:${m.id}`
  let acting = { maintenance, candidates }
  if (ctx.role === 'standby') {
    const ready = ctx.standby.observe([...maintenance.map(mKey), ...candidates.map(keyOf)], nowKey)
    acting = { maintenance: maintenance.filter((m) => ready.has(mKey(m))), candidates: candidates.filter((c) => ready.has(keyOf(c))) }
    metrics.keeper.standbyWaiting = ctx.standby.waiting - ready.size
  }

  const jobs: Job[] = acting.maintenance.slice(0, ctx.maxActions).map((m) => ({ fn: m.fn, args: [m.id], key: mKey(m), maintenance: true }))

  const swapsPossible = quotes.supportsChain(ctx.chainId)
  if (swapsPossible && acting.candidates.length > 0) {
    const batch = acting.candidates.slice(0, Math.max(0, ctx.maxActions - jobs.length))
    const allowed = new Map<string, boolean>()
    const isAllowed = async (to: string) => {
      if (!allowed.has(to)) allowed.set(to, await publicClient.readContract({ address, abi: ordersAbi, functionName: 'swapTargets', args: [to as Address] }))
      return allowed.get(to) === true
    }
    const built = await mapLimit(batch, ctx.quoteConcurrency, async (c): Promise<Job | null> => {
      const key = keyOf(c)
      try {
        const { ranked } = await quotes.rank('quote', { chainId: ctx.chainId, sellToken: c.sellToken, buyToken: c.buyToken, sellAmount: swapAmountAfterPlatformFee(c.sellAmount, ctx.platformBps, c.sellToken.toLowerCase() === quoteToken.toLowerCase(), ctx.keeperFlatFee).toString(), taker: address, slippageBps: Math.min(c.slippageBps, 100) }, { simulate: false })
        // Every quote whose target the contract owner has allowlisted, best first. The first that simulates
        // successfully is used, so a provider that is out of liquidity or failing does not block the order.
        const options: JobOption[] = []
        for (const q of ranked) {
          if (!q.transaction) continue
          if (!(await isAllowed(q.transaction.to))) {
            status.lastError = `${q.provider} target ${q.transaction.to} is not allowlisted on the orders contract.`
            continue
          }
          const feeUsdc6 = expectedFeeUsdc6({ outputIsQuoteToken: c.buyToken.toLowerCase() === quoteToken.toLowerCase(), buyAmount: q.buyAmount, sellAmount: c.sellAmount, feeBps: ctx.feeBps, flatFee: ctx.keeperFlatFee })
          options.push({ args: [c.id, q.transaction.to as Address, q.transaction.data as Hex], feeUsdc6, provider: q.provider })
        }
        if (options.length > 0) return { fn: c.fn, args: options[0].args, key, maintenance: false, feeUsdc6: options[0].feeUsdc6, options }
      } catch {
        // fall through to backoff
      }
      ctx.backoff.fail(key)
      return null
    })
    for (const j of built) if (j) jobs.push(j)
  }
  if (jobs.length === 0) return

  // Estimate gas (this also simulates: a revert means "not executable right now", which is normal),
  // then drop executions whose fee would not cover gas.
  const gasPrice = (await publicClient.getGasPrice().catch(() => ctx.gasFloorWei)) || ctx.gasFloorWei
  const effectiveGasPrice = gasPrice > ctx.gasFloorWei ? gasPrice : ctx.gasFloorWei
  const prepared = (
    await mapLimit(jobs, 8, async (job): Promise<Prepared | null> => {
      let gas: bigint | undefined
      const tries: JobOption[] = job.options?.length ? job.options : [{ args: job.args, feeUsdc6: job.feeUsdc6 ?? 0n, provider: 'direct' }]
      for (const opt of tries) {
        try {
          gas = await publicClient.estimateContractGas({ address, abi: ordersAbi, functionName: job.fn, args: opt.args as never, account: ctx.wallet.account } as never)
          if (opt !== tries[0]) metrics.keeper.providerFallbacks += 1
          job.args = opt.args
          job.feeUsdc6 = opt.feeUsdc6
          break
        } catch {
          /* try the next provider's quote */
        }
      }
      if (gas === undefined) {
        if (!job.maintenance) {
          metrics.keeper.failedExecutions += 1
          ctx.backoff.fail(job.key)
        }
        return null
      }
      if (!job.maintenance && !isProfitable(ctx.profit, job.feeUsdc6 ?? 0n, gas, effectiveGasPrice)) {
        metrics.keeper.skippedUnprofitable += 1
        ctx.backoff.fail(job.key)
        return null
      }
      return { job, gas }
    })
  ).filter((p): p is Prepared => p !== null)
  if (prepared.length === 0) return

  // Several ready executions go in one executeMany transaction (v2 contracts), which saves the
  // per-transaction overhead and one nonce each. Items were already simulated individually above.
  if (ctx.batch === undefined) {
    ctx.batch = await publicClient.readContract({ address, abi: ordersAbi, functionName: 'minOrderQuote' }).then(() => true).catch(() => false)
    status.notes.push(ctx.batch ? 'Contract supports executeMany: ready executions are batched.' : 'Contract has no executeMany (v1): executions are sent one by one.')
  }
  const singles = prepared.filter((p) => p.job.fn === 'execute')
  if (ctx.batch && singles.length >= 2) {
    const rest = prepared.filter((p) => p.job.fn !== 'execute')
    const groups: Prepared[][] = []
    for (let i = 0; i < singles.length; i += ctx.batchMax) groups.push(singles.slice(i, i + ctx.batchMax))
    prepared.length = 0
    prepared.push(...rest)
    for (const group of groups) {
      if (group.length < 2) {
        prepared.push(...group)
        continue
      }
      const args = [group.map((g) => g.job.args[0] as bigint), group.map((g) => g.job.args[1] as Address), group.map((g) => g.job.args[2] as Hex)] as const
      try {
        const gas = await publicClient.estimateContractGas({ address, abi: ordersAbi, functionName: 'executeMany', args: args as never, account: ctx.wallet.account } as never)
        metrics.keeper.batches += 1
        prepared.push({ job: { fn: 'executeMany', args, key: `batch:${group.map((g) => g.job.key).join(',')}`, maintenance: false, members: group.map((g) => g.job) }, gas })
      } catch {
        prepared.push(...group) // fall back to individual sends
      }
    }
  }

  // A keeper that was stopped while it quoted (it lost the leader lock, was paused or restarted) must not start sending now.
  const alive = () => ctx.alive?.() ?? true
  if (!alive()) return

  // Claim every order or plan this transaction touches, so a second keeper (a standby that took over, or another
  // instance) never sends the same fill. A claim that cannot be had means someone else is on it: skip, do not penalize.
  const claimed: string[] = []
  if (ctx.lockItem) {
    const kept: Prepared[] = []
    for (const p of prepared) {
      if (p.job.maintenance) {
        kept.push(p)
        continue
      }
      const keys = p.job.members ? p.job.members.map((m) => m.key) : [p.job.key]
      const got: string[] = []
      for (const k of keys) {
        if (await ctx.lockItem(k)) got.push(k)
        else break
      }
      if (got.length === keys.length) {
        claimed.push(...got)
        kept.push(p)
      } else {
        for (const k of got) await ctx.unlockItem?.(k)
      }
    }
    prepared.length = 0
    prepared.push(...kept)
    if (prepared.length === 0) return
  }

  // Broadcast back to back with explicit nonces (no waiting between sends), then confirm in parallel.
  const fees = applyGasFloor(await publicClient.estimateFeesPerGas().catch(() => undefined), ctx.gasFloorWei)
  const nonce = new NonceTracker(await publicClient.getTransactionCount({ address: ctx.wallet.account!.address, blockTag: 'pending' }))
  const sent: { p: Prepared; hash: Hex; nonce: number }[] = []
  const send = (p: Prepared, n: number, f: typeof fees) =>
    ctx.wallet.writeContract({
      address,
      abi: ordersAbi,
      functionName: p.job.fn,
      args: p.job.args,
      account: ctx.wallet.account,
      chain: ctx.wallet.chain,
      nonce: n,
      gas: (p.gas * 12n) / 10n,
      ...f,
    } as never)
  for (const p of prepared) {
    if (!alive()) break
    try {
      const n = nonce.next()
      const hash = await send(p, n, fees)
      metrics.keeper.txSent += 1
      sent.push({ p, hash, nonce: n })
    } catch (e) {
      // A failed send can leave a nonce gap. Stop here; the next tick re-reads the pending count.
      metrics.keeper.txFailed += 1
      console.log(`[keeper@${keeperNetKey()}] ${p.job.fn} could not be sent: ${e instanceof Error ? redactSecrets(e.message).split(/\r?\n/)[0].slice(0, 160) : 'unknown error'}`)
      break
    }
  }
  await Promise.all(
    sent.map(async ({ p, hash: first, nonce: n }) => {
      // A transaction that nobody mines holds its nonce and everything behind it: after the wait it is sent again with a higher fee (M1-10).
      const done = await confirmOrReplace(publicClient as never, first, {
        fees,
        timeoutMs: ctx.confirmMs,
        bumpPercent: ctx.replaceBumpPercent,
        stillWorks: () =>
          publicClient.estimateContractGas({ address, abi: ordersAbi, functionName: p.job.fn, args: p.job.args as never, account: ctx.wallet.account } as never).then(
            () => true,
            () => false,
          ),
        resend: (f) => send(p, n, f),
      })
      const ok = done.ok
      const hash = done.hash
      if (done.replaced) {
        metrics.keeper.txReplaced += 1
        console.log(`[keeper@${keeperNetKey()}] ${p.job.fn} ${first} was not mined in ${Math.round(ctx.confirmMs / 1000)} s, sent again with a higher fee`)
      }
      const { job } = p
      // One line per transaction so the operator can see what the keeper did without a debugger.
      console.log(`[keeper@${keeperNetKey()}] ${job.fn} ${job.members ? `x${job.members.length}` : String(job.args[0] ?? '')} ${ok ? 'confirmed' : 'FAILED'} ${hash}`)
      if (job.members) {
        // executeMany skips items that cannot execute: count what actually ran from the receipt events.
        let done = new Set<string>()
        if (ok) {
          const receipt = await publicClient.getTransactionReceipt({ hash }).catch(() => null)
          if (receipt) {
            const events = parseEventLogs({ abi: ordersAbi, logs: receipt.logs, eventName: 'OrderExecuted' })
            done = new Set(events.map((e) => `o${e.args.id}`))
          }
        }
        for (const m of job.members) {
          if (done.has(m.key)) {
            status.executed += 1
            metrics.keeper.executed += 1
            ctx.backoff.clear(m.key)
          } else {
            metrics.keeper.failedExecutions += 1
            ctx.backoff.fail(m.key)
          }
        }
        if (!ok) metrics.keeper.txFailed += 1
        return
      }
      if (job.maintenance) {
        metrics.keeper.maintenanceCalls += 1
        if (!ok) metrics.keeper.txFailed += 1
        else if (job.fn === 'expireOrder') ctx.openOrders.delete(job.args[0] as bigint)
        return
      }
      if (ok) {
        status.executed += 1
        metrics.keeper.executed += 1
        ctx.backoff.clear(job.key)
      } else {
        metrics.keeper.failedExecutions += 1
        metrics.keeper.txFailed += 1
        ctx.backoff.fail(job.key)
      }
    }),
  )
  for (const k of claimed) await ctx.unlockItem?.(k)
}

type JobFn = 'execute' | 'executeMany' | 'executeDca' | 'expireOrder' | 'activateStop' | 'pokeTrailing'

interface Job {
  fn: JobFn
  args: readonly unknown[]
  key: string
  maintenance: boolean
  /** Expected keeper fee in 6-decimal USDC units (executions only). */
  feeUsdc6?: bigint
  /** For executeMany: the individual executions it carries. */
  members?: Job[]
  /** Alternative quotes (best first) tried in order until one simulates successfully. */
  options?: JobOption[]
}

interface JobOption {
  args: readonly unknown[]
  feeUsdc6: bigint
  provider: string
}

interface Prepared {
  job: Job
  gas: bigint
}

/**
 * Subscribes to order and DCA lifecycle events over WebSocket and calls `onEvent` for each batch.
 * viem reconnects the socket by itself; errors are logged and never stop the polling loop.
 */
function startEventWake(ctx: Ctx, chain: typeof arc | typeof arcTestnet, wsUrl: string, onEvent: () => void): (() => void) | null {
  try {
    const client = createPublicClient({ chain, transport: webSocket(wsUrl, { reconnect: true, retryCount: 5 }) })
    const events = ordersAbi.filter((x) => x.type === 'event' && ['OrderCreated', 'DcaCreated', 'DcaResumed'].includes(x.name))
    return client.watchEvent({
      address: ctx.address,
      events: events as never,
      onLogs: () => onEvent(),
      onError: (e) => {
        status.notes = status.notes.filter((n) => !n.startsWith('Event wake error'))
        status.notes.push(`Event wake error (polling continues): ${redactSecrets(e.message).slice(0, 120)}`)
      },
    })
  } catch (e) {
    status.notes.push(`Event wake could not start (polling continues): ${e instanceof Error ? redactSecrets(e.message).slice(0, 120) : 'unknown error'}`)
    return null
  }
}
