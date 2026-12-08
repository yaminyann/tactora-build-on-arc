/**
 * The bridge's numbers for the admin panel: every deposit the bridge receiver contract has finished, the fee it took, who deposited, and
 * the contract's own settings, read from the chain.
 *
 * The receiver emits one `Delivered(recipient, caller, minted, fee, net, feeBps)` event per finished deposit and holds nothing between
 * transactions, so its event log is the complete, tamper-proof ledger: nothing here is estimated. The log is read in chunks from the
 * contract's deployment block and kept in a small file in the data directory, so a restart continues instead of starting over.
 *
 * Settings per network (see server/networks.ts):
 *   VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET | _ARC_MAINNET           the receiver (without it the bridge has no platform fee and no ledger)
 *   VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_TESTNET | _ARC_MAINNET         its deployment transaction: where the scan starts
 *   BRIDGE_STATS_FROM_BLOCK_ARC_TESTNET | BRIDGE_STATS_FROM_BLOCK_ARC  or the block itself
 */
import fs from 'node:fs'
import path from 'node:path'
import { parseAbiItem, type Address, type Hex, type PublicClient } from 'viem'
import { bridgeReceiverAbi } from '../src/trading/bridgeReceiverAbi'
import { CCTP_ROUTES, IRIS_HOST, ARC_DOMAIN, type CctpEnv } from '../src/trading/cctp'
import { bridgeReceiverFor } from './relay'
import { envNamesFor, NETS, type NetKey } from './networks'
import { publicClientFor } from './rpc'

type Env = Record<string, string | undefined>

export interface Deposit {
  tx: Hex
  block: number
  time: number
  recipient: Address
  caller: Address
  /** USDC units the receiver was minted (after Circle's own fee). */
  minted: string
  fee: string
  net: string
  feeBps: number
}

export interface BridgeSummary {
  deposits: number
  users: number
  mintedUnits: string
  feeUnits: string
  netUnits: string
  averageUnits: string
  largestUnits: string
  /** Deposits and volume in the last 24 hours and 7 days. */
  last24h: { deposits: number; mintedUnits: string; feeUnits: string }
  last7d: { deposits: number; mintedUnits: string; feeUnits: string }
  days: { date: string; deposits: number; mintedUnits: string; feeUnits: string }[]
  top: { address: Address; deposits: number; mintedUnits: string; feeUnits: string; lastAt: number }[]
  /** Deposits per fee level, so a change of the fee shows in the history. */
  byFee: { feeBps: number; deposits: number; feeUnits: string }[]
  recent: Deposit[]
}

const dayKey = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10)

/** Pure: the numbers from a list of deposits. `days` is the length of the daily series, ending today (UTC). */
export function summarize(deposits: Deposit[], nowSec: number, days = 30, topN = 10, recentN = 20): BridgeSummary {
  let minted = 0n
  let fee = 0n
  let net = 0n
  let largest = 0n
  const users = new Map<string, { deposits: number; minted: bigint; fee: bigint; lastAt: number }>()
  const perDay = new Map<string, { deposits: number; minted: bigint; fee: bigint }>()
  const perFee = new Map<number, { deposits: number; fee: bigint }>()
  const win = (sec: number) => deposits.filter((d) => d.time >= nowSec - sec)
  for (const d of deposits) {
    const m = BigInt(d.minted)
    const f = BigInt(d.fee)
    minted += m
    fee += f
    net += BigInt(d.net)
    if (m > largest) largest = m
    const u = users.get(d.recipient.toLowerCase()) ?? { deposits: 0, minted: 0n, fee: 0n, lastAt: 0 }
    u.deposits += 1
    u.minted += m
    u.fee += f
    u.lastAt = Math.max(u.lastAt, d.time)
    users.set(d.recipient.toLowerCase(), u)
    const k = dayKey(d.time)
    const p = perDay.get(k) ?? { deposits: 0, minted: 0n, fee: 0n }
    p.deposits += 1
    p.minted += m
    p.fee += f
    perDay.set(k, p)
    const pf = perFee.get(d.feeBps) ?? { deposits: 0, fee: 0n }
    pf.deposits += 1
    pf.fee += f
    perFee.set(d.feeBps, pf)
  }
  const sum = (list: Deposit[]) => ({ deposits: list.length, mintedUnits: list.reduce((n, d) => n + BigInt(d.minted), 0n).toString(), feeUnits: list.reduce((n, d) => n + BigInt(d.fee), 0n).toString() })
  const series: BridgeSummary['days'] = []
  for (let i = days - 1; i >= 0; i--) {
    const k = dayKey(nowSec - i * 86_400)
    const p = perDay.get(k)
    series.push({ date: k, deposits: p?.deposits ?? 0, mintedUnits: (p?.minted ?? 0n).toString(), feeUnits: (p?.fee ?? 0n).toString() })
  }
  return {
    deposits: deposits.length,
    users: users.size,
    mintedUnits: minted.toString(),
    feeUnits: fee.toString(),
    netUnits: net.toString(),
    averageUnits: (deposits.length ? minted / BigInt(deposits.length) : 0n).toString(),
    largestUnits: largest.toString(),
    last24h: sum(win(86_400)),
    last7d: sum(win(7 * 86_400)),
    days: series,
    top: [...users.entries()]
      .sort((a, b) => (b[1].minted > a[1].minted ? 1 : b[1].minted < a[1].minted ? -1 : 0))
      .slice(0, topN)
      .map(([address, u]) => ({ address: address as Address, deposits: u.deposits, mintedUnits: u.minted.toString(), feeUnits: u.fee.toString(), lastAt: u.lastAt })),
    byFee: [...perFee.entries()].sort((a, b) => a[0] - b[0]).map(([feeBps, v]) => ({ feeBps, deposits: v.deposits, feeUnits: v.fee.toString() })),
    recent: [...deposits].sort((a, b) => b.time - a.time || b.block - a.block).slice(0, recentN),
  }
}

const deliveredEvent = parseAbiItem('event Delivered(address indexed recipient, address indexed caller, uint256 minted, uint256 fee, uint256 net, uint16 feeBps)')

interface Ledger {
  receiver: Address
  /** The next block to scan from. */
  next: number
  deposits: Deposit[]
  times: Record<string, number>
}

interface Deps {
  client?: Pick<PublicClient, 'getLogs' | 'getBlock' | 'getBlockNumber' | 'getTransactionReceipt' | 'readContract' | 'getBalance'>
  file?: string | null
  now?: () => number
  fetchFn?: typeof fetch
  env?: Env
}

export interface BridgeRate {
  chain: string
  domain: number
  /** Circle's Fast Transfer fee in basis points toward Arc, or null when Circle did not answer or has no Fast for this route. */
  fastBps: number | null
}

export interface BridgeView {
  configured: boolean
  network: NetKey
  chainId: number
  receiver: Address | null
  reason: string | null
  config: { feeBps: number; maxFeeBps: number; treasury: Address; owner: Address; pendingOwner: Address | null; receiverUsdc: string; treasuryUsdc: string } | null
  scan: { from: number | null; next: number; head: number | null; lagBlocks: number | null; error: string | null }
  summary: BridgeSummary | null
  rates: BridgeRate[]
  generatedAt: number
}

const USDC = '0x3600000000000000000000000000000000000000' as Address
const erc20Balance = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] }] as const

export class BridgeStats {
  private ledger: Ledger | null = null
  private busy: Promise<void> | null = null
  private lastError: string | null = null
  private from: number | null = null
  private rates: { at: number; value: BridgeRate[] } | null = null

  constructor(
    readonly net: NetKey,
    private readonly deps: Deps = {},
  ) {}

  private get env(): Env {
    return this.deps.env ?? process.env
  }
  private get client() {
    return this.deps.client ?? publicClientFor(NETS[this.net].chainId)
  }
  private now() {
    return (this.deps.now ?? Date.now)()
  }
  private file(): string | null {
    if (this.deps.file !== undefined) return this.deps.file
    return path.join(this.env.DATA_DIR ?? './data', `bridge-ledger-${NETS[this.net].chainId}.json`)
  }

  receiver(): Address | undefined {
    return bridgeReceiverFor(this.net, this.env)
  }

  private load(receiver: Address): Ledger {
    if (this.ledger && this.ledger.receiver.toLowerCase() === receiver.toLowerCase()) return this.ledger
    const f = this.file()
    if (f) {
      try {
        const raw = JSON.parse(fs.readFileSync(f, 'utf8')) as Ledger
        if (raw && raw.receiver?.toLowerCase() === receiver.toLowerCase() && Array.isArray(raw.deposits) && Number.isFinite(raw.next)) {
          this.ledger = { receiver, next: raw.next, deposits: raw.deposits, times: raw.times ?? {} }
          return this.ledger
        }
      } catch {
        /* no file yet, or an old one for another contract: start fresh */
      }
    }
    this.ledger = { receiver, next: -1, deposits: [], times: {} }
    return this.ledger
  }

  private save(l: Ledger) {
    const f = this.file()
    if (!f) return
    try {
      fs.mkdirSync(path.dirname(f), { recursive: true })
      const tmp = `${f}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(l))
      fs.renameSync(tmp, f)
    } catch {
      /* a read-only data directory only costs the restart shortcut */
    }
  }

  /** Where the scan starts: the deployment block of the receiver. */
  private async startBlock(receiver: Address, head: number): Promise<number> {
    for (const name of envNamesFor('BRIDGE_STATS_FROM_BLOCK', this.net)) {
      const v = Number(this.env[name])
      if (Number.isInteger(v) && v >= 0) return v
    }
    for (const name of envNamesFor('VITE_BRIDGE_RECEIVER_DEPLOY_TX', this.net)) {
      const tx = this.env[name]?.trim()
      if (tx && /^0x[0-9a-fA-F]{64}$/.test(tx)) {
        try {
          const r = await this.client.getTransactionReceipt({ hash: tx as Hex })
          return Number(r.blockNumber)
        } catch {
          /* fall through to the default */
        }
      }
    }
    void receiver
    return Math.max(0, head - 200_000)
  }

  /** Reads new `Delivered` events and their block times, in ranges that shrink when a node refuses a wide one. */
  async refresh(): Promise<void> {
    if (this.busy) return this.busy
    this.busy = this.scan().finally(() => {
      this.busy = null
    })
    return this.busy
  }

  private async scan(): Promise<void> {
    const receiver = this.receiver()
    if (!receiver) return
    try {
      const l = this.load(receiver)
      const head = Number(await this.client.getBlockNumber())
      if (l.next < 0) {
        l.next = await this.startBlock(receiver, head)
      }
      this.from = this.from ?? l.next
      let span = 50_000
      while (l.next <= head) {
        const to = Math.min(head, l.next + span - 1)
        let logs
        try {
          logs = await this.client.getLogs({ address: receiver, event: deliveredEvent, fromBlock: BigInt(l.next), toBlock: BigInt(to) })
        } catch (e) {
          if (span <= 1_000) throw e
          span = Math.max(1_000, Math.floor(span / 4))
          continue
        }
        for (const lg of logs) {
          const a = lg.args as { recipient?: Address; caller?: Address; minted?: bigint; fee?: bigint; net?: bigint; feeBps?: number }
          if (!lg.transactionHash || lg.blockNumber == null || !a.recipient || !a.caller || a.minted == null || a.fee == null || a.net == null) continue
          const block = Number(lg.blockNumber)
          if (l.times[block] === undefined) {
            const b = await this.client.getBlock({ blockNumber: lg.blockNumber })
            l.times[block] = Number(b.timestamp)
          }
          l.deposits.push({ tx: lg.transactionHash, block, time: l.times[block], recipient: a.recipient, caller: a.caller, minted: a.minted.toString(), fee: a.fee.toString(), net: a.net.toString(), feeBps: Number(a.feeBps ?? 0) })
        }
        l.next = to + 1
        this.save(l)
      }
      this.lastError = null
    } catch (e) {
      this.lastError = e instanceof Error ? e.message.slice(0, 200) : 'The chain did not answer.'
    }
  }

  /** Circle's current Fast Transfer fee toward Arc from every source chain the app offers, cached for five minutes. */
  private async circleRates(): Promise<BridgeRate[]> {
    if (this.rates && this.now() - this.rates.at < 300_000) return this.rates.value
    const env: CctpEnv = this.net === 'arc' ? 'mainnet' : 'testnet'
    const f = this.deps.fetchFn ?? fetch
    const out = await Promise.all(
      CCTP_ROUTES.filter((r) => r.env === env).map(async (r): Promise<BridgeRate> => {
        if (!r.fast) return { chain: r.label, domain: r.domain, fastBps: null }
        try {
          const res = await f(`${IRIS_HOST[env]}/v2/burn/USDC/fees/${r.domain}/${ARC_DOMAIN}`, { signal: AbortSignal.timeout(8_000), headers: { accept: 'application/json' } })
          if (!res.ok) return { chain: r.label, domain: r.domain, fastBps: null }
          const rows = (await res.json()) as { finalityThreshold?: number; minimumFee?: number }[]
          const row = Array.isArray(rows) ? rows.find((x) => x.finalityThreshold === 1000) : undefined
          return { chain: r.label, domain: r.domain, fastBps: typeof row?.minimumFee === 'number' ? row.minimumFee : null }
        } catch {
          return { chain: r.label, domain: r.domain, fastBps: null }
        }
      }),
    )
    this.rates = { at: this.now(), value: out }
    return out
  }

  /** Everything the admin Bridge screen shows. Scans first (a no-op when nothing new), then summarises. */
  async view(days = 30): Promise<BridgeView> {
    const chainId = NETS[this.net].chainId
    const receiver = this.receiver()
    const base = { network: this.net, chainId, generatedAt: Math.floor(this.now() / 1000) }
    if (!receiver) {
      return { ...base, configured: false, receiver: null, reason: `No bridge receiver is set for ${NETS[this.net].label} (${envNamesFor('VITE_BRIDGE_RECEIVER_ADDRESS', this.net)[0]}), so deposits go straight to the trader and no platform fee is taken.`, config: null, scan: { from: null, next: 0, head: null, lagBlocks: null, error: null }, summary: null, rates: await this.circleRates() }
    }
    await this.refresh()
    const l = this.load(receiver)
    let head: number | null = null
    try {
      head = Number(await this.client.getBlockNumber())
    } catch {
      head = null
    }
    let config: BridgeView['config'] = null
    try {
      const read = (functionName: string) => this.client.readContract({ address: receiver, abi: bridgeReceiverAbi, functionName } as never) as Promise<unknown>
      const [feeBps, max, treasury, owner, pending] = await Promise.all([read('feeBps'), read('MAX_FEE_BPS'), read('treasury'), read('owner'), read('pendingOwner')])
      const bal = (a: Address) => this.client.readContract({ address: USDC, abi: erc20Balance, functionName: 'balanceOf', args: [a] }) as Promise<bigint>
      const [recv, tre] = await Promise.all([bal(receiver), bal(treasury as Address)])
      const zero = '0x0000000000000000000000000000000000000000'
      config = { feeBps: Number(feeBps), maxFeeBps: Number(max), treasury: treasury as Address, owner: owner as Address, pendingOwner: pending && String(pending).toLowerCase() !== zero ? (pending as Address) : null, receiverUsdc: recv.toString(), treasuryUsdc: tre.toString() }
    } catch (e) {
      this.lastError = this.lastError ?? (e instanceof Error ? e.message.slice(0, 200) : 'The chain did not answer.')
    }
    return {
      ...base,
      configured: true,
      receiver,
      reason: null,
      config,
      scan: { from: this.from, next: l.next, head, lagBlocks: head === null ? null : Math.max(0, head - l.next + 1), error: this.lastError },
      summary: summarize(l.deposits, base.generatedAt, days),
      rates: await this.circleRates(),
    }
  }
}

const stores = new Map<NetKey, BridgeStats>()
export function bridgeStatsFor(net: NetKey): BridgeStats {
  let s = stores.get(net)
  if (!s) {
    s = new BridgeStats(net)
    stores.set(net, s)
  }
  return s
}
