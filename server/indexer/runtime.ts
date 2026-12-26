/**
 * Starts the indexer from environment and exposes its status. Off unless INDEXER_ENABLED=true.
 *
 *   INDEXER_ENABLED=true
 *   INDEXER_NETWORK=arc-testnet|arc     which chain this process indexes (default arc-testnet). One worker per chain; the
 *                                       API process reads every configured chain from the same database.
 *   INDEXER_INTERVAL_MS=5000            poll interval
 *   INDEXER_START_BLOCK=<n>             first block when there is no cursor (default: the deployment block)
 *   INDEXER_RESCAN_BLOCKS=120           blocks before the cursor every pass reads again (0 = off). Covers an RPC node that was
 *                                       behind when it answered for the newest blocks (about a minute on Arc)
 *   DATABASE_URL=sqlite://./data/indexer.db | postgres://...
 */
import { parseEventLogs, type Hex, type PublicClient } from 'viem'
import { arc, arcTestnet } from 'viem/chains'
import { deployTxFor, envNamesFor, NETS, ordersAddressFor, parseNetKey, type NetKey } from '../networks'
import { publicClientFor } from '../rpc'
import { redactSecrets } from '../security'
import { alerter } from '../alerts'
import { openDb, type Db } from './db'
import { getCursor, indexOnce, type ChainReader, type IndexerConfig, type RawLog } from './indexer'
import type { TxReader } from './swaps'
import { ordersAbi } from '../../src/trading/ordersAbi'

export interface IndexerStatus {
  enabled: boolean
  running: boolean
  chainId: number | null
  contract: string | null
  cursor: string | null
  head: string | null
  lagBlocks: number | null
  indexedEvents: number
  lastRunAt: number | null
  lastError: string | null
  /** When the loop started. */
  startedAt: number | null
  /** When a pass last ended, with or without an error. */
  lastPassAt: number | null
  /** When the indexer last made progress inside a pass (read the head, stored a batch). A stuck pass stops moving this. */
  progressAt: number | null
  /** Blocks every pass reads again before the cursor (INDEXER_RESCAN_BLOCKS). */
  rescanBlocks: number
  /** Events the re-read found that an earlier pass had missed, since this process started. Not zero means an RPC node answered from behind. */
  lateEvents: number
}

const status: IndexerStatus = { enabled: false, running: false, chainId: null, contract: null, cursor: null, head: null, lagBlocks: null, indexedEvents: 0, lastRunAt: null, lastError: null, startedAt: null, lastPassAt: null, progressAt: null, rescanBlocks: 0, lateEvents: 0 }

export function indexerStatus(): IndexerStatus {
  return { ...status }
}

/** What the stall check needs: the indexer is stuck when nothing has moved, in a pass or between passes, for too long. */
export function indexerStallView(): { running: boolean; lastTick: number | null; startedAt: number | null } {
  const last = Math.max(status.lastPassAt ?? 0, status.progressAt ?? 0)
  return { running: status.running, lastTick: last > 0 ? last : null, startedAt: status.startedAt }
}

interface Open {
  db: Db
  chainId: number
  /** Lower-case address of the order contract this network reads. History is limited to it. */
  contract: string
  reader: TxReader
}
/** Every chain this process can read history for, keyed by chain id. */
const opened = new Map<number, Open>()
let defaultChainId: number | null = null
let sharedDb: Db | null = null
/** Why a network could not be opened, for the admin page. */
const problems = new Map<NetKey, string>()

/** The history database for one chain (the first one opened when no chain is given). */
export function indexerDb(chainId?: number): Open | null {
  if (chainId !== undefined) return opened.get(chainId) ?? null
  return (defaultChainId !== null ? opened.get(defaultChainId) : null) ?? opened.values().next().value ?? null
}

export function indexedChainIds(): number[] {
  return [...opened.keys()]
}

export function indexerProblem(net: NetKey): string | null {
  return problems.get(net) ?? null
}

/** Forgets every opened database and recorded problem. For tests, which start the runtime several times in one process. */
export function resetIndexerRuntime(): void {
  opened.clear()
  problems.clear()
  defaultChainId = null
  sharedDb = null
  Object.assign(status, { enabled: false, running: false, chainId: null, contract: null, cursor: null, head: null, lagBlocks: null, indexedEvents: 0, lastRunAt: null, lastError: null, startedAt: null, lastPassAt: null, progressAt: null, rescanBlocks: 0, lateEvents: 0 })
}

/** INDEXER_RESCAN_BLOCKS: a whole number from 0 (off) to 10,000; anything else means the default. */
export function rescanBlocksFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.INDEXER_RESCAN_BLOCKS
  if (raw === undefined || raw.trim() === '') return DEFAULT_RESCAN_BLOCKS
  const n = Number(raw)
  return Number.isInteger(n) && n >= 0 && n <= 10_000 ? n : DEFAULT_RESCAN_BLOCKS
}
/** About a minute on Arc, where a block takes about half a second: a lagging node is usually a few blocks behind, and a failover heals within seconds. */
export const DEFAULT_RESCAN_BLOCKS = 120

export function viemReaders(client: PublicClient): { chain: ChainReader; tx: TxReader } {
  const times = new Map<bigint, number>()
  const blockTime = async (n: bigint) => {
    const hit = times.get(n)
    if (hit !== undefined) return hit
    const b = await client.getBlock({ blockNumber: n })
    const t = Number(b.timestamp)
    times.set(n, t)
    if (times.size > 5000) times.delete(times.keys().next().value as bigint)
    return t
  }
  return {
    chain: {
      getBlockNumber: () => client.getBlockNumber(),
      getBlockTime: blockTime,
      getLogs: async ({ address, fromBlock, toBlock }) => {
        // No topic filter: the contract emits only its own events, and a filter listing every event
        // topic exceeds some RPCs' request limits. Logs are decoded locally instead.
        const raw = await client.getLogs({ address, fromBlock, toBlock })
        const logs = parseEventLogs({ abi: ordersAbi, logs: raw, strict: false })
        return (logs as unknown as { eventName: string; args: Record<string, unknown>; blockNumber: bigint; logIndex: number; transactionHash: Hex }[]).map(
          (l): RawLog => ({ eventName: l.eventName, args: l.args ?? {}, blockNumber: l.blockNumber, logIndex: l.logIndex, transactionHash: l.transactionHash }),
        )
      },
    },
    tx: {
      getBlockTime: blockTime,
      getTransactionInput: async (hash) => {
        try {
          return (await client.getTransaction({ hash })).input
        } catch {
          return null
        }
      },
      getTransactionReceipt: async (hash) => {
        try {
          const r = await client.getTransactionReceipt({ hash })
          return { status: r.status, blockNumber: r.blockNumber, from: r.from, to: r.to, logs: r.logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data })) }
        } catch {
          return null
        }
      },
    },
  }
}

export interface IndexerHandle {
  stop: () => void
}

interface Prepared {
  cfg: IndexerConfig
  interval: number
}

/**
 * Opens the database and works out where indexing starts. Used by the indexer worker and, read-only, by an API
 * process that serves /history while a separate worker does the indexing. Returns null when the indexer is off or
 * cannot be set up (the reason is in the status).
 */
async function prepare(net: NetKey, own = true, clientOverride?: PublicClient): Promise<Prepared | null> {
  const enabled = process.env.INDEXER_ENABLED === 'true'
  if (own) {
    status.enabled = enabled
    status.lastError = null
  }
  if (!enabled) return null
  const mainnet = net === 'arc'
  const chain = mainnet ? arc : arcTestnet
  const contract = ordersAddressFor(net)
  const fail = (message: string) => {
    problems.set(net, message)
    if (own) status.lastError = message
    return null
  }
  if (!contract) {
    return fail(`Orders contract address is not configured for ${NETS[net].label} (${envNamesFor('VITE_ORDERS_ADDRESS', net)[0]}).`)
  }
  try {
    const client = clientOverride ?? publicClientFor(chain.id)
    const readers = viemReaders(client)
    // One database connection serves every network: rows carry their chain id.
    const db = sharedDb ?? (await openDb())
    sharedDb = db
    opened.set(chain.id, { db, chainId: chain.id, contract: contract.toLowerCase(), reader: readers.tx })
    defaultChainId ??= chain.id
    problems.delete(net)
    if (own) {
      status.chainId = chain.id
      status.contract = contract
    }

    let startBlock = process.env.INDEXER_START_BLOCK ? BigInt(process.env.INDEXER_START_BLOCK) : null
    if (startBlock === null) {
      const deployTx = deployTxFor(net)
      if (deployTx) startBlock = (await client.getTransactionReceipt({ hash: deployTx }).catch(() => null))?.blockNumber ?? null
    }
    // Without a deployment block, start from a bounded recent window rather than block 0.
    const startFrom = startBlock ?? (await client.getBlockNumber()) - 50_000n
    const rescanBlocks = rescanBlocksFromEnv()
    if (own) status.rescanBlocks = rescanBlocks
    return {
      cfg: { db, reader: readers.chain, chainId: chain.id, contract, startBlock: startFrom < 0n ? 0n : startFrom, rescanBlocks },
      interval: Math.max(500, Number(process.env.INDEXER_INTERVAL_MS ?? 5000) || 5000),
    }
  } catch (e) {
    return fail(e instanceof Error ? redactSecrets(e.message).slice(0, 300) : 'unknown error')
  }
}

/**
 * For an API process that only reads: opens the database so /history and the statistics work for every network that has
 * a contract configured. Does not index. Returns the networks that opened.
 */
export async function initIndexerReadonly(nets: readonly NetKey[]): Promise<NetKey[]> {
  const ok: NetKey[] = []
  for (const n of nets) if ((await prepare(n, false)) !== null) ok.push(n)
  return ok
}

/**
 * Starts the indexing loop. The returned handle stops it; start again for a restart. `client` replaces the network's RPC client
 * (tests pass a fake one).
 */
export async function startIndexer(opts: { client?: PublicClient } = {}): Promise<IndexerHandle | null> {
  const net = parseNetKey(process.env.INDEXER_NETWORK)
  const prepared = await prepare(net, true, opts.client)
  if (!prepared) return null
  return runIndexerLoop(prepared.cfg, { net, interval: prepared.interval })
}

export interface IndexerLoopDeps {
  net: NetKey
  interval: number
  index?: typeof indexOnce
  cursorOf?: typeof getCursor
  /** Where the failing-indexer alert goes. Default: the process-wide alerter. */
  alerts?: Pick<typeof alerter, 'raise' | 'resolve'>
}

/**
 * One pass after another: index up to the chain head, publish the status, sleep. A pass that throws is recorded (and alerted,
 * with the message stripped of urls and keys) and the next one runs after the same interval, so a node outage heals itself.
 */
export function runIndexerLoop(cfg: IndexerConfig, d: IndexerLoopDeps): IndexerHandle {
  const { net, interval } = d
  const index = d.index ?? indexOnce
  const cursorOf = d.cursorOf ?? getCursor
  const alerts = d.alerts ?? alerter
  let stopped = false
  let wake: (() => void) | null = null
  status.running = true
  status.startedAt = Date.now()
  status.progressAt = status.startedAt
  const watched: IndexerConfig = { ...cfg, onProgress: () => void (status.progressAt = Date.now()) }
  const loop = async () => {
    while (!stopped) {
      try {
        const r = await index(watched)
        status.indexedEvents += r.inserted
        if (r.late) {
          status.lateEvents += r.late
          console.warn(`[indexer@${net}] the re-read of blocks ${r.rescanFrom}..${r.from - 1n} found ${r.late} event(s) that an earlier pass had missed: an RPC node answered from behind the head`)
        }
        status.head = r.head.toString()
        status.cursor = (await cursorOf(cfg))?.toString() ?? null
        status.lagBlocks = status.cursor === null ? null : Number(r.head - BigInt(status.cursor))
        status.lastError = null
        status.lastRunAt = Date.now()
        void alerts.resolve(`indexer:${net}`)
      } catch (e) {
        status.lastError = e instanceof Error ? redactSecrets(e.message).slice(0, 300) : 'unknown error'
        void alerts.raise(`indexer:${net}`, `${NETS[net].label} indexer is failing: ${status.lastError}`)
      }
      status.lastPassAt = Date.now()
      if (stopped) break
      await new Promise<void>((res) => {
        const t = setTimeout(res, interval)
        wake = () => {
          clearTimeout(t)
          res()
        }
      })
    }
    status.running = false
  }
  void loop()
  return {
    stop: () => {
      stopped = true
      status.running = false
      wake?.()
    },
  }
}
