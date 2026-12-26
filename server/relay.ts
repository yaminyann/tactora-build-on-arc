/**
 * The gasless relayer: takes a request the trader signed and submits it to ArcForwarder, paying the gas, so the trader never needs a
 * transaction of their own to create, cancel or manage an order or DCA plan.
 *
 * What it will and will not do:
 *   - It only forwards to the configured ArcTradeOrders contract, and only the six user calls (create order, create DCA, cancel order,
 *     cancel DCA, pause, resume). The forwarder enforces the same list on chain; this check just saves the gas of a refused request.
 *   - Every request is simulated against the chain first. One that would revert is refused with the reason, before any gas is spent.
 *   - It never holds, moves or approves anyone's tokens. The trader's signature is what moves their funds, and only as signed.
 *   - It also mints bridged USDC on Arc: a CCTP burn on another chain leaves "anyone may submit" open, and Circle's signed attestation is the
 *     only authority, so submitting it for the trader (who may arrive with no USDC for gas) needs no trust. Only messages for Arc's own
 *     token messenger are accepted. See mint() below.
 *   - Its own wallet is separate from the keeper's (so their nonces never collide) and holds only gas money.
 *   - Spending is bounded: a per-trader rate limit, a daily cap on transactions, and a daily share per client network, so the cap cannot be
 *     used up from one place.
 *   - Several API replicas may run it on one key: the counters, the send turn and the nonce are shared through Redis (server/relay-state.ts).
 *     Without REDIS_URL they live in this process, which is right for one process only.
 *
 * Settings per network (see server/networks.ts):
 *   VITE_FORWARDER_ADDRESS_ARC_TESTNET | _ARC_MAINNET   the ArcForwarder the orders contract trusts (public, the web app reads it too)
 *   VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET | _ARC_MAINNET   the ArcBridgeReceiver (optional): deposits that go through it carry the platform fee
 *   RELAYER_PRIVATE_KEY_ARC_TESTNET | RELAYER_PRIVATE_KEY_ARC   the relayer wallet (or RELAYER_PRIVATE_KEY_FILE_<suffix>)
 *   RELAY_ENABLED=false     turns it off everywhere
 *   RELAY_DAILY_TX          most relayed transactions per network per UTC day (default 500)
 *   RELAY_PER_WALLET_HOURLY most requests per trader per hour (default 30)
 *   RELAY_PER_IP_DAILY      most relayed transactions per client network (one IPv4 address, or one IPv6 /64) per UTC day
 *                           (default a tenth of RELAY_DAILY_TX, at least 5)
 *   RELAY_MIN_GAS_PRICE_GWEI  Arc drops transactions priced below its base-fee floor (default 20)
 *   RELAY_MAX_GAS           most gas one relayed transaction may need (default 1500000)
 */
import fs from 'node:fs'
import { BaseError, createWalletClient, decodeErrorResult, decodeFunctionData, isAddress, isHex, keccak256, toBytes, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { forwarderAbi } from '../src/trading/forwarderAbi'
import { ordersAbi } from '../src/trading/ordersAbi'
import { bridgeReceiverAbi } from '../src/trading/bridgeReceiverAbi'
import { CHAIN_NAMES, publicClientFor, resolveRpcUrls, transportFor } from './rpc'
import { getChain } from '../src/onchain-facts'
import { applyGasFloor, normalizePrivateKey } from './keeper-core'
import { clientNetwork, redactSecrets } from './security'
import { envNamesFor, NETS, ordersAddressFor, type NetKey } from './networks'
import { RelayBusyError, relayStateFor, type NonceBook, type RelayState, type Reservation } from './relay-state'
import { ARC_CCTP, ARC_DOMAIN, decodeMessage, messageTransmitterAbi, ZERO_BYTES32, type CctpEnv } from '../src/trading/cctp'

type Env = Record<string, string | undefined>

export function forwarderAddressFor(net: NetKey, env: Env = process.env): Address | undefined {
  for (const name of envNamesFor('VITE_FORWARDER_ADDRESS', net)) {
    const v = env[name]?.trim()
    if (v && /^0x[0-9a-fA-F]{40}$/.test(v)) return v as Address
  }
  return undefined
}

/** The ArcBridgeReceiver for one network (the contract that takes the owner-set platform fee on a CCTP deposit), if one is set. */
export function bridgeReceiverFor(net: NetKey, env: Env = process.env): Address | undefined {
  for (const name of envNamesFor('VITE_BRIDGE_RECEIVER_ADDRESS', net)) {
    const v = env[name]?.trim()
    if (v && /^0x[0-9a-fA-F]{40}$/.test(v)) return v as Address
  }
  return undefined
}

/** The relayer key for one network, from its own variable or a file. Never shared with the keeper. */
export function relayerKeyFor(net: NetKey, env: Env = process.env, read: (p: string) => string = (p) => fs.readFileSync(p, 'utf8')): { key?: Hex; error?: string } {
  const suffix = NETS[net].suffix
  const file = env[`RELAYER_PRIVATE_KEY_FILE_${suffix}`]
  let raw = env[`RELAYER_PRIVATE_KEY_${suffix}`]
  if (file) {
    try {
      raw = read(file)
    } catch {
      return { error: `RELAYER_PRIVATE_KEY_FILE_${suffix} could not be read.` }
    }
  }
  if (!raw?.trim()) return { error: `RELAYER_PRIVATE_KEY_${suffix} is not set.` }
  const key = normalizePrivateKey(raw)
  if (!key) return { error: `RELAYER_PRIVATE_KEY_${suffix} is malformed: it must be 64 hex characters (with or without 0x).` }
  return { key: key as Hex }
}

// ---------------------------------------------------------------- the request, checked

export interface ForwardRequest {
  from: Address
  to: Address
  nonce: bigint
  deadline: bigint
  data: Hex
}
export interface PermitData {
  token: Address
  value: bigint
  deadline: bigint
  v: number
  r: Hex
  s: Hex
}

const ZERO = '0x0000000000000000000000000000000000000000' as Address
const ZERO32 = `0x${'0'.repeat(64)}` as Hex
export const NO_PERMIT: PermitData = { token: ZERO, value: 0n, deadline: 0n, v: 0, r: ZERO32, s: ZERO32 }

/** The six calls a signature may authorise. The same list is enforced on chain. */
export const FORWARDABLE: Record<string, string> = {
  createOrder: 'create an order',
  createDca: 'start a DCA plan',
  cancelOrder: 'cancel an order',
  cancelDca: 'cancel a DCA plan',
  pauseDca: 'pause a DCA plan',
  resumeDca: 'resume a DCA plan',
}

const SELECTORS: Map<string, string> = (() => {
  const m = new Map<string, string>()
  // The first four bytes of each function, from the ABI the app already ships.
  for (const item of ordersAbi) {
    if (item.type !== 'function' || !(item.name in FORWARDABLE)) continue
    const sig = `${item.name}(${item.inputs.map(typeOf).join(',')})`
    m.set(selectorOf(sig), item.name)
  }
  return m
})()

function typeOf(i: { type: string; components?: readonly { type: string; components?: readonly unknown[] }[] }): string {
  if (i.type === 'tuple') return `(${(i.components ?? []).map((c) => typeOf(c as never)).join(',')})`
  return i.type
}

function selectorOf(sig: string): string {
  return keccak256(toBytes(sig)).slice(0, 10)
}

/** USDC at its fixed address on Arc, testnet and mainnet: the order contract's quote token. */
const ARC_USDC: Address = '0x3600000000000000000000000000000000000000'
const MAX_DATA_BYTES = 1024
const MAX_SIGNATURE_BYTES = 4096
const MAX_DEADLINE_AHEAD_SECONDS = 24 * 3600
/**
 * The most gas one relayed transaction may need. Creating an order with a permit takes well under half of this; the ceiling stops a
 * signature check written by the sender (a smart-contract wallet, ERC-1271) from spending the relayer's money on work of its own.
 */
const DEFAULT_MAX_GAS = 1_500_000

export type Checked = { ok: true; request: ForwardRequest; signature: Hex; permit: PermitData; action: string } | { ok: false; message: string; status: number }

const bad = (message: string, status = 400): Checked => ({ ok: false, message, status })

const uint = (v: unknown, max = 2n ** 256n - 1n): bigint | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null
  const s = String(v)
  if (!/^\d{1,78}$/.test(s)) return null
  const n = BigInt(s)
  return n <= max ? n : null
}

/**
 * The token a call takes into escrow, which is the only token a permit may be for: the quote token for a buy or a DCA plan, the sold
 * token for a sell. Null for calls that take nothing.
 */
function escrowToken(data: Hex, quote: Address): Address | null {
  try {
    const call = decodeFunctionData({ abi: ordersAbi, data })
    if (call.functionName === 'createDca') return quote
    if (call.functionName !== 'createOrder') return null
    const p = call.args[0] as { base: Address; side: number }
    return p.side === 0 ? quote : p.base
  } catch {
    return null
  }
}

/**
 * Reads the JSON body of POST /relay/submit and refuses anything that is not exactly a forwardable request for this network's orders
 * contract. Numbers arrive as decimal strings, because a nonce and an amount do not fit a JSON number.
 */
export function checkRelayBody(body: unknown, orders: Address, nowSec: number, quote: Address = ARC_USDC): Checked {
  if (typeof body !== 'object' || body === null) return bad('The body must be a JSON object.')
  const b = body as { request?: Record<string, unknown>; signature?: unknown; permit?: Record<string, unknown> | null }
  const r = b.request
  if (!r || typeof r !== 'object') return bad('request is missing.')
  if (typeof r.from !== 'string' || !isAddress(r.from)) return bad('request.from must be an address.')
  if (typeof r.to !== 'string' || !isAddress(r.to)) return bad('request.to must be an address.')
  if (r.to.toLowerCase() !== orders.toLowerCase()) return bad('This relayer only forwards to the Tactora order contract.', 403)
  const nonce = uint(r.nonce)
  const deadline = uint(r.deadline, 2n ** 64n)
  if (nonce === null) return bad('request.nonce must be a decimal number.')
  if (deadline === null) return bad('request.deadline must be a decimal number.')
  if (deadline < BigInt(nowSec)) return bad('This request has expired. Sign a new one.', 410)
  if (deadline > BigInt(nowSec + MAX_DEADLINE_AHEAD_SECONDS)) return bad('The deadline is more than a day away.')
  if (typeof r.data !== 'string' || !isHex(r.data) || (r.data.length - 2) % 2 !== 0) return bad('request.data must be hex.')
  if ((r.data.length - 2) / 2 > MAX_DATA_BYTES) return bad('request.data is too long.')
  const fn = SELECTORS.get(r.data.slice(0, 10).toLowerCase())
  if (!fn) return bad('Only creating, cancelling, pausing or resuming an order or DCA plan can be relayed.', 403)
  if (typeof b.signature !== 'string' || !isHex(b.signature) || b.signature.length < 132 || (b.signature.length - 2) / 2 > MAX_SIGNATURE_BYTES) return bad('signature must be hex (65 bytes, or a contract wallet signature).')

  let permit = NO_PERMIT
  if (b.permit) {
    const p = b.permit
    const value = uint(p.value)
    const pdeadline = uint(p.deadline, 2n ** 64n)
    if (typeof p.token !== 'string' || !isAddress(p.token) || value === null || pdeadline === null) return bad('permit is malformed.')
    if (typeof p.r !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(p.r) || typeof p.s !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(p.s)) return bad('permit.r and permit.s must be 32-byte hex.')
    const v = Number(p.v)
    if (!Number.isInteger(v) || v < 0 || v > 255) return bad('permit.v is malformed.')
    // The forwarder calls permit() on whatever token is named, at the relayer's expense, so only the token this call escrows is taken.
    if (escrowToken(r.data as Hex, quote)?.toLowerCase() !== p.token.toLowerCase()) return bad('The permit must be for the token this order or plan escrows.', 403)
    permit ={ token: p.token as Address, value, deadline: pdeadline, v, r: p.r as Hex, s: p.s as Hex }
  }
  return { ok: true, request: { from: r.from as Address, to: r.to as Address, nonce, deadline, data: r.data as Hex }, signature: b.signature as Hex, permit, action: FORWARDABLE[fn] }
}

// ---------------------------------------------------------------- the relayer

export interface RelayStatus {
  enabled: boolean
  /** Why it is off, in words an operator can act on. Null when on. */
  reason: string | null
  forwarder: Address | null
  orders: Address | null
  relayer: Address | null
  /** Native (gas) balance of the relayer wallet in USDC, as a number, or null when it could not be read. */
  balanceUsdc: number | null
  usedToday: number
  dailyCap: number
  /** Minting bridged USDC needs only the relayer wallet, not the forwarder, so it can be on while order relaying is off. */
  mint: { enabled: boolean; reason: string | null }
}

/** One transaction ready to sign and send: the nonce and the fees are already decided. */
export interface WriteRequest {
  account: ReturnType<typeof privateKeyToAccount>
  address: Address
  abi: readonly unknown[]
  functionName: string
  args: readonly unknown[]
  nonce: number
  gas: bigint
  fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }
}

interface RelayerDeps {
  publicClient?: PublicClient
  now?: () => number
  /** Where the counters, the send turn and the nonce live. Default: Redis when REDIS_URL is set, this process's memory otherwise. */
  state?: RelayState
  /** Signs and sends one transaction. Default: a wallet client on the network's RPC pool. Tests pass their own chain. */
  write?: (r: WriteRequest) => Promise<Hex>
}

const envInt = (env: Env, name: string, fallback: number, min: number, max: number) => {
  const n = Number(env[name])
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback
}

function friendlyRevert(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e)
  // The revert data sits somewhere down viem's chain of causes.
  const holder = e instanceof BaseError ? e.walk((x) => typeof (x as { data?: unknown }).data === 'string' && /^0x[0-9a-fA-F]{8,}$/.test((x as { data: string }).data)) : null
  const raw = (holder as { data?: string } | null)?.data ?? (e as { data?: string })?.data ?? (e as { cause?: { data?: string } })?.cause?.data ?? ''
  const data = /(0x[0-9a-fA-F]{8,})/.exec(raw)?.[1]
  const abi = [...forwarderAbi, ...ordersAbi.filter((x) => x.type === 'error')] as never
  if (data) {
    try {
      const d = decodeErrorResult({ abi, data: data as Hex })
      const map: Record<string, string> = {
        RequestExpired: 'The signed request expired. Sign a new one.',
        NonceUsed: 'This signed request was already used.',
        BadSignature: 'The signature does not match the request.',
        NotForwardable: 'That action cannot be sent without a transaction.',
        OrderTooSmall: 'The order is smaller than the contract minimum.',
        InvalidParameters: 'The contract rejected these parameters (check trigger prices against the current price).',
        NotOrderOwner: 'That order belongs to another wallet.',
        NotDcaOwner: 'That plan belongs to another wallet.',
        OrderNotOpen: 'That order is not open any more.',
        EnforcedPause: 'The order contract is paused.',
        ERC20InsufficientAllowance: 'The approval is missing or too small. Sign the permit again.',
        ERC20InsufficientBalance: 'The wallet does not hold enough for this.',
        SafeERC20FailedOperation: 'The token transfer failed: check the balance and the approval.',
        TokenNotSupported: 'This token has no price feed on the contract yet.',
        StalePrice: 'The price feed is out of date, so the contract refused the order.',
        InvalidPrice: 'The contract rejected these prices (check them against the current price).',
        SwapTargetNotAllowed: 'That swap route is not allowed on the contract.',
        EscrowCapExceeded: 'The order contract has reached its current limit for this token. Try a smaller amount, or try again later.',
      }
      return map[d.errorName] ?? `The contract refused it (${d.errorName}).`
    } catch {
      /* fall through to a generic line */
    }
  }
  if (/allowance|transfer amount exceeds|insufficient/i.test(text)) return 'The approval or the balance is not enough for this.'
  return 'The chain would refuse this request, so nothing was sent.'
}

/** What the caller knows about a request besides its body. */
export interface RelayContext {
  /** The client's address, as the server resolved it (trusted-proxy rules applied). Absent for the server's own calls (the bridge watcher). */
  ip?: string
}

type Failure = { ok: false; status: number; message: string }
type Signer = ReturnType<typeof privateKeyToAccount>
interface SendTx {
  address: Address
  abi: readonly unknown[]
  functionName: string
  args: readonly unknown[]
  gas: bigint
}

const TOO_MUCH_GAS = 'This request needs more network fee than the relayer pays for. Send it from your own wallet instead.'

const DAY_WINDOW_MS = 36 * 3_600_000
const HOUR_MS = 3_600_000
/** A deposit being minted is held for this long, so the browser and the server-side watcher (or two replicas) never submit it twice. */
const MINT_CLAIM_MS = 120_000

/**
 * One relayer per network. Its counters, its send turn and its nonce are shared between API replicas through Redis when REDIS_URL is set
 * (server/relay-state.ts), so several replicas on one relayer key behave like one: no two sends share a nonce, the daily cap is the cap and
 * not a multiple of it, and one client cannot use up the cap.
 */
export class Relayer {
  private readonly perWalletHourly: number
  private readonly perIpDaily: number
  private readonly dailyCap: number
  private readonly gasFloorWei: bigint
  private readonly maxGas: bigint
  private readonly state: RelayState
  readonly net: NetKey

  constructor(
    net: NetKey,
    private env: Env = process.env,
    private deps: RelayerDeps = {},
  ) {
    this.net = net
    this.dailyCap = envInt(env, 'RELAY_DAILY_TX', 500, 1, 1_000_000)
    this.perWalletHourly = envInt(env, 'RELAY_PER_WALLET_HOURLY', 30, 1, 10_000)
    // A tenth of the day by default: one network can never use more than that, so the cap cannot be drained from one place.
    this.perIpDaily = envInt(env, 'RELAY_PER_IP_DAILY', Math.max(5, Math.ceil(this.dailyCap / 10)), 1, 1_000_000)
    this.gasFloorWei = BigInt(envInt(env, 'RELAY_MIN_GAS_PRICE_GWEI', 20, 0, 10_000)) * 1_000_000_000n
    this.maxGas = BigInt(envInt(env, 'RELAY_MAX_GAS', DEFAULT_MAX_GAS, 200_000, 10_000_000))
    this.state =deps.state ?? relayStateFor(net, deps.now)
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /** The UTC day, which names the daily counters. */
  private day(): string {
    return new Date(this.now()).toISOString().slice(0, 10)
  }

  private client(): PublicClient {
    return this.deps.publicClient ?? publicClientFor(NETS[this.net].chainId)
  }

  private account(): { ok: true; account: Signer } | { ok: false; reason: string } {
    if (this.env.RELAY_ENABLED === 'false') return { ok: false, reason: 'Gasless is switched off on this server (RELAY_ENABLED=false).' }
    const k = relayerKeyFor(this.net, this.env)
    if (!k.key) return { ok: false, reason: k.error ?? 'No relayer key.' }
    return { ok: true, account: privateKeyToAccount(k.key) }
  }

  private config(): { ok: true; forwarder: Address; orders: Address; account: Signer } | { ok: false; reason: string } {
    if (this.env.RELAY_ENABLED === 'false') return { ok: false, reason: 'Gasless is switched off on this server (RELAY_ENABLED=false).' }
    const orders = ordersAddressFor(this.net, this.env)
    if (!orders) return { ok: false, reason: 'There is no order contract for this network.' }
    const forwarder = forwarderAddressFor(this.net, this.env)
    if (!forwarder) return { ok: false, reason: `No forwarder is set (${envNamesFor('VITE_FORWARDER_ADDRESS', this.net)[0]}).` }
    const k = relayerKeyFor(this.net, this.env)
    if (!k.key) return { ok: false, reason: k.error ?? 'No relayer key.' }
    return { ok: true, forwarder, orders, account: privateKeyToAccount(k.key) }
  }

  async status(): Promise<RelayStatus> {
    const used = await this.state.count('day', this.day())
    const c = this.config()
    const acct = this.account()
    const mintOff = (reason: string) => ({ enabled: false, reason })
    let mint: RelayStatus['mint'] = acct.ok ? { enabled: true, reason: null } : mintOff(acct.reason)
    if (acct.ok && used >= this.dailyCap) mint = mintOff('The daily limit of relayed transactions is used up.')
    const base = { usedToday: used, dailyCap: this.dailyCap, mint }
    if (!c.ok) {
      let bal: number | null = null
      if (acct.ok) bal = await this.client().getBalance({ address: acct.account.address }).then((v) => Number(v) / 1e18).catch(() => null)
      if (acct.ok && bal !== null && bal < 0.05) base.mint = mintOff('The relayer wallet is out of gas money.')
      return { enabled: false, reason: c.reason, forwarder: forwarderAddressFor(this.net, this.env) ?? null, orders: ordersAddressFor(this.net, this.env) ?? null, relayer: acct.ok ? acct.account.address : null, balanceUsdc: bal, ...base }
    }
    let balanceUsdc: number | null = null
    try {
      balanceUsdc = Number(await this.client().getBalance({ address: c.account.address })) / 1e18
    } catch {
      balanceUsdc = null
    }
    // Without gas money the relayer cannot send: say so instead of letting every request fail.
    if (balanceUsdc !== null && balanceUsdc < 0.05) return { enabled: false, reason: 'The relayer wallet is out of gas money.', forwarder: c.forwarder, orders: c.orders, relayer: c.account.address, balanceUsdc, ...base, mint: mintOff('The relayer wallet is out of gas money.') }
    if (used >= this.dailyCap) return { enabled: false, reason: 'The daily limit of gasless transactions is used up. Transactions you send yourself still work.', forwarder: c.forwarder, orders: c.orders, relayer: c.account.address, balanceUsdc, ...base }
    return { enabled: true, reason: null, forwarder: c.forwarder, orders: c.orders, relayer: c.account.address, balanceUsdc, ...base }
  }

  /** Checks, simulates, sends and waits. Returns the transaction hash, or a status and a sentence for the trader. */
  async submit(body: unknown, ctx: RelayContext = {}): Promise<{ ok: true; hash: Hex; action: string } | Failure> {
    const c = this.config()
    if (!c.ok) return { ok: false, status: 503, message: c.reason }
    const capMessage = 'The daily limit of gasless transactions is used up. Send it yourself instead.'
    if ((await this.state.count('day', this.day())) >= this.dailyCap) return { ok: false, status: 503, message: capMessage }
    const nowSec = Math.floor(this.now() / 1000)
    const checked = checkRelayBody(body, c.orders, nowSec)
    if (!checked.ok) return { ok: false, status: checked.status, message: checked.message }
    if (!(await this.state.reserve('wallet', checked.request.from.toLowerCase(), this.perWalletHourly, HOUR_MS)).ok) return { ok: false, status: 429, message: 'Too many gasless requests from this wallet. Try again later, or send it yourself.' }

    const args = [checked.request, checked.signature, checked.permit] as const
    const publicClient = this.client()
    // Simulate first: a request that would revert costs nothing and the trader is told why.
    let gas: bigint
    try {
      gas = await publicClient.estimateContractGas({ address: c.forwarder, abi: forwarderAbi, functionName: 'execute', args: args as never, account: c.account } as never)
    } catch (e) {
      return { ok: false, status: 422, message: friendlyRevert(e) }
    }
    if (gas > this.maxGas) return { ok: false, status: 422, message: TOO_MUCH_GAS }
    const sent =await this.dispatch(c.account, publicClient, { address: c.forwarder, abi: forwarderAbi, functionName: 'execute', args, gas }, ctx, capMessage)
    if (!sent.ok) return sent
    if (await this.revertedAfter(publicClient, sent.hash)) return { ok: false, status: 502, message: 'The transaction was sent but reverted on chain. Nothing changed.' }
    return { ok: true, hash: sent.hash, action: checked.action }
  }

  /**
   * Submits a Circle attestation on Arc, minting the bridged USDC to the address the burn named. The message must be a burn for this
   * network's own token messenger, addressed to Arc, with no destination caller; the chain checks Circle's signature. Gas is the relayer's.
   */
  async mint(body: unknown, ctx: RelayContext = {}): Promise<{ ok: true; hash: Hex; recipient: Address; amount: bigint } | Failure> {
    const a = this.account()
    if (!a.ok) return { ok: false, status: 503, message: a.reason }
    const capMessage = 'The daily limit of relayed transactions is used up. Mint it from your own wallet instead.'
    if ((await this.state.count('day', this.day())) >= this.dailyCap) return { ok: false, status: 503, message: capMessage }
    const b = (body ?? {}) as { message?: unknown; attestation?: unknown }
    const hex = (v: unknown, max: number): Hex | null => (typeof v === 'string' && /^0x([0-9a-fA-F]{2})+$/.test(v) && (v.length - 2) / 2 <= max ? (v as Hex) : null)
    const message = hex(b.message, 2048)
    const attestation = hex(b.attestation, 2048)
    if (!message || !attestation) return { ok: false, status: 400, message: 'message and attestation must be hex.' }
    const env: CctpEnv = this.net === 'arc' ? 'mainnet' : 'testnet'
    const arc = ARC_CCTP[env]
    const d = decodeMessage(message)
    if (!d) return { ok: false, status: 400, message: 'That is not a CCTP message.' }
    if (d.version !== 1) return { ok: false, status: 400, message: 'Unsupported CCTP message version.' }
    if (d.destinationDomain !== ARC_DOMAIN) return { ok: false, status: 403, message: 'This message is not for Arc.' }
    if (d.recipient.toLowerCase() !== arc.tokenMessenger.toLowerCase()) return { ok: false, status: 403, message: 'This message is not a USDC transfer for this network.' }
    // Two kinds of deposit. Direct: nobody is named to finish it, the USDC goes to the depositor's own address. Through the receiver:
    // only that contract may finish it, and it pays the depositor named in the hook data, minus the owner-set platform fee.
    const receiver = bridgeReceiverFor(this.net, this.env)
    const viaReceiver = receiver !== undefined && d.destinationCaller.toLowerCase() === `0x${receiver.slice(2).toLowerCase().padStart(64, '0')}`
    if (!viaReceiver && d.destinationCaller.toLowerCase() !== ZERO_BYTES32) return { ok: false, status: 403, message: 'This transfer can only be minted by the address that was named when it was sent.' }
    if (d.mintRecipient === null || d.amount === null || d.amount === 0n) return { ok: false, status: 400, message: 'This message carries no USDC.' }
    if (viaReceiver && (d.mintRecipient.toLowerCase() !== receiver.toLowerCase() || d.hook === null)) return { ok: false, status: 403, message: 'This deposit does not name the Tactora bridge receiver and a recipient.' }
    const payee = viaReceiver && d.hook ? d.hook.to : d.mintRecipient
    const recipient = payee
    const amount = d.amount

    // One submission of a given burn at a time, across replicas and between the browser and the watcher: the second would only
    // simulate fine, send, and revert on chain, spending gas for nothing. Taken before the trader's share so a clash costs no quota.
    const claim = await this.state.claim(`mint:${keccak256(message)}`, MINT_CLAIM_MS)
    if (!claim) return { ok: false, status: 429, message: 'This transfer is being minted right now. Check again in a moment.' }
    try {
      if (!(await this.state.reserve('wallet', `mint:${payee.toLowerCase()}`, this.perWalletHourly, HOUR_MS)).ok) return { ok: false, status: 429, message: 'Too many mints for this wallet. Try again later, or mint it from your own wallet.' }

      const publicClient = this.client()
      const target = viaReceiver && receiver ? { address: receiver, abi: bridgeReceiverAbi, functionName: 'finish' } : { address: arc.messageTransmitter, abi: messageTransmitterAbi, functionName: 'receiveMessage' }
      let gas: bigint
      try {
        gas = await publicClient.estimateContractGas({ ...target, args: [message, attestation], account: a.account } as never)
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e)
        if (/nonce already used/i.test(text)) return { ok: false, status: 409, message: 'This transfer was already minted.' }
        return { ok: false, status: 422, message: 'Circle\'s attestation was not accepted by the chain, so nothing was sent.' }
      }
      if (gas > this.maxGas) return { ok: false, status: 422, message: TOO_MUCH_GAS }
      const sent =await this.dispatch(a.account, publicClient, { ...target, args: [message, attestation], gas }, ctx, capMessage)
      if (!sent.ok) return sent
      if (await this.revertedAfter(publicClient, sent.hash)) return { ok: false, status: 502, message: 'The mint was sent but reverted on chain. Nothing changed.' }
      return { ok: true, hash: sent.hash, recipient, amount }
    } finally {
      await claim()
    }
  }

  /**
   * Takes this transaction's share of the daily limits, then sends it as the only sender. A transaction that could not be sent gives its
   * share back, so the counters follow what was spent on chain, not what was asked for.
   */
  private async dispatch(account: Signer, publicClient: PublicClient, tx: SendTx, ctx: RelayContext, capMessage: string): Promise<{ ok: true; hash: Hex } | Failure> {
    const slot = await this.takeSlot(ctx.ip, capMessage)
    if (!slot.ok) return slot
    try {
      const fees = await this.fees(publicClient)
      const hash = await this.state.exclusive((nonces) => this.broadcast(account, publicClient, tx, fees, nonces))
      return { ok: true, hash }
    } catch (e) {
      await slot.release()
      if (e instanceof RelayBusyError) return { ok: false, status: 503, message: 'The relayer is busy with other requests. Try again in a moment, or send it from your own wallet.' }
      // The operator sees why; the trader gets a plain sentence.
      console.warn(`[relay@${this.net}] send failed: ${e instanceof Error ? redactSecrets(e.message).split('\n')[0].slice(0, 200) : 'unknown error'}`)
      return this.failure(e)
    }
  }

  /** One use of the day's transactions, and one of the client network's share of it. The share is taken first, so a network at its limit takes nothing from the day. */
  private async takeSlot(ip: string | undefined, capMessage: string): Promise<{ ok: true; release(): Promise<void> } | Failure> {
    const day = this.day()
    const held: Reservation[] = []
    const giveBack = async () => {
      for (const h of held) await h.release()
    }
    if (ip) {
      const share = await this.state.reserve('ip-day', `${day}:${clientNetwork(ip)}`, this.perIpDaily, DAY_WINDOW_MS)
      if (!share.ok) return { ok: false, status: 429, message: 'This network has used its share of gasless transactions today. Send it yourself, or try again tomorrow.' }
      held.push(share)
    }
    const total = await this.state.reserve('day', day, this.dailyCap, DAY_WINDOW_MS)
    if (!total.ok) {
      await giveBack()
      return { ok: false, status: 503, message: capMessage }
    }
    held.push(total)
    return { ok: true, release: giveBack }
  }

  private async fees(publicClient: PublicClient) {
    try {
      return applyGasFloor(await publicClient.estimateFeesPerGas(), this.gasFloorWei)
    } catch {
      return applyGasFloor(undefined, this.gasFloorWei)
    }
  }

  /**
   * Sends one transaction from the relayer wallet; only ever called while holding the send turn. The nonce is the larger of what the
   * senders have already used (this process and every other replica, through the shared state) and what the chain reports as pending: a
   * shared or cached RPC answer can lag behind a transaction that was just sent, and a nonce that is too low is retried with the next one
   * instead of failing a request that is otherwise fine.
   */
  private async broadcast(account: Signer, publicClient: PublicClient, tx: SendTx, fees: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }, nonces: NonceBook): Promise<Hex> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const onChain = await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' })
      const nonce = Math.max((await nonces.peek()) ?? 0, onChain)
      try {
        const hash = await this.write({ ...tx, gas: (tx.gas * 13n) / 10n, account, nonce, fees })
        await nonces.used(nonce)
        return hash
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e)
        if (attempt < 2 && /nonce/i.test(text) && /(lower|too low|already)/i.test(text)) {
          // Worth seeing: with the turn and the nonce shared this should not happen, so a repeat points at another sender on this key.
          console.warn(`[relay@${this.net}] nonce ${nonce} was already taken, retrying with the next one`)
          await nonces.used(nonce)
          continue
        }
        throw e
      }
    }
    throw new Error('the relayer could not send')
  }

  private write(r: WriteRequest): Promise<Hex> {
    if (this.deps.write) return this.deps.write(r)
    const chainEntry = CHAIN_NAMES[NETS[this.net].chainId]
    const wallet = createWalletClient({ account: r.account, chain: chainEntry.chain, transport: transportFor(resolveRpcUrls(chainEntry.rpcName, getChain(NETS[this.net].chainId)?.rpcUrls ?? []), `relay:${chainEntry.rpcName}`) })
    return wallet.writeContract({ address: r.address, abi: r.abi, functionName: r.functionName, args: r.args, account: r.account, chain: chainEntry.chain, nonce: r.nonce, gas: r.gas, ...r.fees } as never)
  }

  /** True only when the chain confirms the transaction and it reverted. A slow confirmation is not a failure: the caller waits for the receipt itself. */
  private async revertedAfter(publicClient: PublicClient, hash: Hex): Promise<boolean> {
    try {
      return (await publicClient.waitForTransactionReceipt({ hash, timeout: 25_000 })).status !== 'success'
    } catch {
      return false
    }
  }

  private failure(e: unknown): Failure {
    return { ok: false as const, status: 502, message: e instanceof Error && /timed out|timeout/i.test(e.message) ? 'The network was slow to confirm. Check your orders in a moment before trying again.' : 'The relayer could not send this. Nothing was changed.' }
  }
}
