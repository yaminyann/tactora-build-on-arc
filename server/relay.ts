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
 *   - Spending is bounded: a per-trader rate limit and a daily cap on transactions.
 *
 * Settings per network (see server/networks.ts):
 *   VITE_FORWARDER_ADDRESS_ARC_TESTNET | _ARC_MAINNET   the ArcForwarder the orders contract trusts (public, the web app reads it too)
 *   VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET | _ARC_MAINNET   the ArcBridgeReceiver (optional): deposits that go through it carry the platform fee
 *   RELAYER_PRIVATE_KEY_ARC_TESTNET | RELAYER_PRIVATE_KEY_ARC   the relayer wallet (or RELAYER_PRIVATE_KEY_FILE_<suffix>)
 *   RELAY_ENABLED=false     turns it off everywhere
 *   RELAY_DAILY_TX          most relayed transactions per network per UTC day (default 500)
 *   RELAY_PER_WALLET_HOURLY most requests per trader per hour (default 30)
 *   RELAY_MIN_GAS_PRICE_GWEI  Arc drops transactions priced below its base-fee floor (default 20)
 */
import fs from 'node:fs'
import { BaseError, createWalletClient, decodeErrorResult, isAddress, isHex, keccak256, toBytes, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { forwarderAbi } from '../src/trading/forwarderAbi'
import { ordersAbi } from '../src/trading/ordersAbi'
import { bridgeReceiverAbi } from '../src/trading/bridgeReceiverAbi'
import { CHAIN_NAMES, publicClientFor, resolveRpcUrls, transportFor } from './rpc'
import { getChain } from '../src/onchain-facts'
import { applyGasFloor, normalizePrivateKey } from './keeper-core'
import { redactSecrets } from './security'
import { envNamesFor, NETS, ordersAddressFor, type NetKey } from './networks'
import { RateLimiter } from './scale'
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

const MAX_DATA_BYTES = 1024
const MAX_SIGNATURE_BYTES = 4096
const MAX_DEADLINE_AHEAD_SECONDS = 24 * 3600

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
 * Reads the JSON body of POST /relay/submit and refuses anything that is not exactly a forwardable request for this network's orders
 * contract. Numbers arrive as decimal strings, because a nonce and an amount do not fit a JSON number.
 */
export function checkRelayBody(body: unknown, orders: Address, nowSec: number): Checked {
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
    permit = { token: p.token as Address, value, deadline: pdeadline, v, r: p.r as Hex, s: p.s as Hex }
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

interface RelayerDeps {
  publicClient?: PublicClient
  now?: () => number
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
      }
      return map[d.errorName] ?? `The contract refused it (${d.errorName}).`
    } catch {
      /* fall through to a generic line */
    }
  }
  if (/allowance|transfer amount exceeds|insufficient/i.test(text)) return 'The approval or the balance is not enough for this.'
  return 'The chain would refuse this request, so nothing was sent.'
}

/** One relayer per network. Sends are queued one at a time so two requests can never share a nonce. */
export class Relayer {
  private queue: Promise<unknown> = Promise.resolve()
  private perWallet: RateLimiter
  private day = ''
  private used = 0
  private readonly dailyCap: number
  private readonly gasFloorWei: bigint
  readonly net: NetKey

  constructor(
    net: NetKey,
    private env: Env = process.env,
    private deps: RelayerDeps = {},
  ) {
    this.net = net
    this.dailyCap = envInt(env, 'RELAY_DAILY_TX', 500, 1, 1_000_000)
    this.perWallet = new RateLimiter(envInt(env, 'RELAY_PER_WALLET_HOURLY', 30, 1, 10_000), 3_600_000)
    this.gasFloorWei = BigInt(envInt(env, 'RELAY_MIN_GAS_PRICE_GWEI', 20, 0, 10_000)) * 1_000_000_000n
  }

  private client(): PublicClient {
    return this.deps.publicClient ?? publicClientFor(NETS[this.net].chainId)
  }

  private account(): { ok: true; account: ReturnType<typeof privateKeyToAccount> } | { ok: false; reason: string } {
    if (this.env.RELAY_ENABLED === 'false') return { ok: false, reason: 'Gasless is switched off on this server (RELAY_ENABLED=false).' }
    const k = relayerKeyFor(this.net, this.env)
    if (!k.key) return { ok: false, reason: k.error ?? 'No relayer key.' }
    return { ok: true, account: privateKeyToAccount(k.key) }
  }

  private config(): { ok: true; forwarder: Address; orders: Address; account: ReturnType<typeof privateKeyToAccount> } | { ok: false; reason: string } {
    if (this.env.RELAY_ENABLED === 'false') return { ok: false, reason: 'Gasless is switched off on this server (RELAY_ENABLED=false).' }
    const orders = ordersAddressFor(this.net, this.env)
    if (!orders) return { ok: false, reason: 'There is no order contract for this network.' }
    const forwarder = forwarderAddressFor(this.net, this.env)
    if (!forwarder) return { ok: false, reason: `No forwarder is set (${envNamesFor('VITE_FORWARDER_ADDRESS', this.net)[0]}).` }
    const k = relayerKeyFor(this.net, this.env)
    if (!k.key) return { ok: false, reason: k.error ?? 'No relayer key.' }
    return { ok: true, forwarder, orders, account: privateKeyToAccount(k.key) }
  }

  private today(): string {
    const d = new Date((this.deps.now ?? Date.now)()).toISOString().slice(0, 10)
    if (d !== this.day) {
      this.day = d
      this.used = 0
    }
    return d
  }

  async status(): Promise<RelayStatus> {
    this.today()
    const c = this.config()
    const acct = this.account()
    const mintOff = (reason: string) => ({ enabled: false, reason })
    let mint: RelayStatus['mint'] = acct.ok ? { enabled: true, reason: null } : mintOff(acct.reason)
    if (acct.ok && this.used >= this.dailyCap) mint = mintOff('The daily limit of relayed transactions is used up.')
    const base = { usedToday: this.used, dailyCap: this.dailyCap, mint }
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
    if (this.used >= this.dailyCap) return { enabled: false, reason: 'The daily limit of gasless transactions is used up. Transactions you send yourself still work.', forwarder: c.forwarder, orders: c.orders, relayer: c.account.address, balanceUsdc, ...base }
    return { enabled: true, reason: null, forwarder: c.forwarder, orders: c.orders, relayer: c.account.address, balanceUsdc, ...base }
  }

  /** Checks, simulates, sends and waits. Returns the transaction hash, or a status and a sentence for the trader. */
  async submit(body: unknown): Promise<{ ok: true; hash: Hex; action: string } | { ok: false; status: number; message: string }> {
    const c = this.config()
    if (!c.ok) return { ok: false, status: 503, message: c.reason }
    this.today()
    if (this.used >= this.dailyCap) return { ok: false, status: 503, message: 'The daily limit of gasless transactions is used up. Send it yourself instead.' }
    const nowSec = Math.floor((this.deps.now ?? Date.now)() / 1000)
    const checked = checkRelayBody(body, c.orders, nowSec)
    if (!checked.ok) return { ok: false, status: checked.status, message: checked.message }
    if (!this.perWallet.allow(checked.request.from.toLowerCase())) return { ok: false, status: 429, message: 'Too many gasless requests from this wallet. Try again later, or send it yourself.' }

    const args = [checked.request, checked.signature, checked.permit] as const
    const publicClient = this.client()
    // Simulate first: a request that would revert costs nothing and the trader is told why.
    let gas: bigint
    try {
      gas = await publicClient.estimateContractGas({ address: c.forwarder, abi: forwarderAbi, functionName: 'execute', args: args as never, account: c.account } as never)
    } catch (e) {
      return { ok: false, status: 422, message: friendlyRevert(e) }
    }
    return this.send(async () => {
      const hash = await this.broadcast(c.account, publicClient, { address: c.forwarder, abi: forwarderAbi, functionName: 'execute', args, gas })
      const reverted = await this.revertedAfter(publicClient, hash)
      if (reverted) return { ok: false as const, status: 502, message: 'The transaction was sent but reverted on chain. Nothing changed.' }
      return { ok: true as const, hash, action: checked.action }
    })
  }

  /**
   * Submits a Circle attestation on Arc, minting the bridged USDC to the address the burn named. The message must be a burn for this
   * network's own token messenger, addressed to Arc, with no destination caller; the chain checks Circle's signature. Gas is the relayer's.
   */
  async mint(body: unknown): Promise<{ ok: true; hash: Hex; recipient: Address; amount: bigint } | { ok: false; status: number; message: string }> {
    const a = this.account()
    if (!a.ok) return { ok: false, status: 503, message: a.reason }
    this.today()
    if (this.used >= this.dailyCap) return { ok: false, status: 503, message: 'The daily limit of relayed transactions is used up. Mint it from your own wallet instead.' }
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
    if (!this.perWallet.allow(`mint:${payee.toLowerCase()}`)) return { ok: false, status: 429, message: 'Too many mints for this wallet. Try again later, or mint it from your own wallet.' }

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
    const recipient = payee
    const amount = d.amount
    return this.send(async () => {
      const hash = await this.broadcast(a.account, publicClient, { ...target, args: [message, attestation], gas })
      const reverted = await this.revertedAfter(publicClient, hash)
      if (reverted) return { ok: false as const, status: 502, message: 'The mint was sent but reverted on chain. Nothing changed.' }
      return { ok: true as const, hash, recipient, amount }
    })
  }

  private nextNonce: number | null = null

  /**
   * Sends one transaction from the relayer wallet. The nonce is the larger of what this process has already used and what the chain
   * reports as pending: a shared or cached RPC answer can lag behind a transaction that was just sent, and a nonce that is too low is
   * retried once with the next one instead of failing a request that is otherwise fine.
   */
  private async broadcast(account: ReturnType<typeof privateKeyToAccount>, publicClient: PublicClient, tx: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[]; gas: bigint }): Promise<Hex> {
    const chainEntry = CHAIN_NAMES[NETS[this.net].chainId]
    const wallet = createWalletClient({ account, chain: chainEntry.chain, transport: transportFor(resolveRpcUrls(chainEntry.rpcName, getChain(NETS[this.net].chainId)?.rpcUrls ?? []), `relay:${chainEntry.rpcName}`) })
    const fees = applyGasFloor(await publicClient.estimateFeesPerGas().catch(() => undefined), this.gasFloorWei)
    for (let attempt = 0; attempt < 3; attempt++) {
      const onChain = await publicClient.getTransactionCount({ address: account.address, blockTag: 'pending' })
      const nonce = Math.max(this.nextNonce ?? 0, onChain)
      try {
        const hash = await wallet.writeContract({ address: tx.address, abi: tx.abi, functionName: tx.functionName, args: tx.args, account, chain: chainEntry.chain, nonce, gas: (tx.gas * 13n) / 10n, ...fees } as never)
        this.nextNonce = nonce + 1
        this.used += 1
        return hash
      } catch (e) {
        const text = e instanceof Error ? e.message : String(e)
        if (attempt < 2 && /nonce/i.test(text) && /(lower|too low|already)/i.test(text)) {
          this.nextNonce = nonce + 1
          continue
        }
        throw e
      }
    }
    throw new Error('the relayer could not send')
  }

  /** True only when the chain confirms the transaction and it reverted. A slow confirmation is not a failure: the caller waits for the receipt itself. */
  private async revertedAfter(publicClient: PublicClient, hash: Hex): Promise<boolean> {
    try {
      return (await publicClient.waitForTransactionReceipt({ hash, timeout: 25_000 })).status !== 'success'
    } catch {
      return false
    }
  }

  /** One send at a time. The nonce is read, used and confirmed inside the same turn. */
  private send<T>(job: () => Promise<T>): Promise<T | { ok: false; status: number; message: string }> {
    const run = this.queue.then(job, job)
    this.queue = run.catch(() => undefined)
    return run.catch((e: unknown) => {
      // The operator sees why; the trader gets a plain sentence.
      console.warn(`[relay@${this.net}] send failed: ${e instanceof Error ? redactSecrets(e.message).split('\n')[0].slice(0, 200) : 'unknown error'}`)
      return this.failure(e)
    })
  }

  private failure(e: unknown): { ok: false; status: number; message: string } {
    return { ok: false as const, status: 502, message: e instanceof Error && /timed out|timeout/i.test(e.message) ? 'The network was slow to confirm. Check your orders in a moment before trying again.' : 'The relayer could not send this. Nothing was changed.' }
  }
}
