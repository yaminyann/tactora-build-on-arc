/**
 * Circle CCTP V2: moving native USDC from another chain to Arc by burning it there and minting it here. No pool, no wrapped token, no
 * price: the amount that arrives is the amount sent minus the Fast Transfer fee, if Fast is chosen. A Standard Transfer is free.
 *
 * Two ways to arrive. Without a bridge receiver the burn names the trader as the mint recipient and anyone may submit the mint (below).
 * With one (src/trading/bridgeReceiverAbi.ts, contracts/ArcBridgeReceiver.sol) the burn names that contract as mint recipient and sole
 * caller and puts the trader and the fee they were shown in the hook data; the contract mints, takes the owner-set platform fee in
 * USDC and pays the rest to the trader in one transaction. The fee is read from the contract, shown before signing, and capped by
 * the figure the trader signed.
 *
 * The steps (all of them shown to the trader as they happen):
 *   1. approve USDC for TokenMessengerV2 on the source chain (only when the allowance is short),
 *   2. depositForBurn on the source chain: burns the USDC and asks Circle to attest it (the mint recipient is the trader's own address),
 *   3. Circle's attestation service (Iris) signs the burn once it is final enough (about 8 to 20 seconds for Fast on the chains that
 *      support it, about 15 to 20 minutes for Standard),
 *   4. MessageTransmitterV2.receiveMessage on Arc mints the USDC. Anyone may submit it (the burn leaves destinationCaller empty), so
 *      Tactora's relayer can do it and the trader needs no gas on Arc, which matters for someone arriving with no USDC there.
 *
 * Every address here is checked against the chains by scripts/verify-cctp-addresses.ts. The pure helpers (fees, byte layouts, the
 * message header) are shared by the web app and the server.
 */
import { encodeAbiParameters, pad, type Address, type Hex } from 'viem'
import { arbitrum, arbitrumSepolia, arc, arcTestnet, base, baseSepolia, mainnet, optimism, optimismSepolia, polygon, sepolia } from 'viem/chains'
import { getUsdc } from '../onchain-facts'
import type { Chain } from 'viem'

export type CctpEnv = 'testnet' | 'mainnet'

export interface CctpRoute {
  /** Stable id, used in saved transfers and URLs. */
  id: string
  env: CctpEnv
  label: string
  /** CCTP domain id of this chain. */
  domain: number
  chain: Chain
  usdc: Address
  tokenMessenger: Address
  messageTransmitter: Address
  /** Fast Transfer exists for this source chain (the chain table in Circle's docs). Without it Standard is the only speed. */
  fast: boolean
  /** A short wait expectation for Standard, in words. */
  standardTime: string
}

const TM_MAINNET = '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d' as const
const MT_MAINNET = '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64' as const
const TM_TESTNET = '0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA' as const
const MT_TESTNET = '0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275' as const

/** Arc is CCTP domain 26 on both networks. */
export const ARC_DOMAIN = 26

export const ARC_CCTP = {
  mainnet: { domain: ARC_DOMAIN, tokenMessenger: TM_MAINNET, messageTransmitter: MT_MAINNET },
  testnet: { domain: ARC_DOMAIN, tokenMessenger: TM_TESTNET, messageTransmitter: MT_TESTNET },
} as const satisfies Record<CctpEnv, { domain: number; tokenMessenger: Address; messageTransmitter: Address }>

/** Source chains a connected browser wallet can burn from. Solana and the other non-EVM chains need a different kind of wallet and are not offered. */
export const CCTP_ROUTES: readonly CctpRoute[] = [
  { id: 'ethereum-sepolia', env: 'testnet', label: 'Ethereum Sepolia', domain: 0, chain: sepolia, usdc: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238', tokenMessenger: TM_TESTNET, messageTransmitter: MT_TESTNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  { id: 'base-sepolia', env: 'testnet', label: 'Base Sepolia', domain: 6, chain: baseSepolia, usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e', tokenMessenger: TM_TESTNET, messageTransmitter: MT_TESTNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  { id: 'arbitrum-sepolia', env: 'testnet', label: 'Arbitrum Sepolia', domain: 3, chain: arbitrumSepolia, usdc: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d', tokenMessenger: TM_TESTNET, messageTransmitter: MT_TESTNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  { id: 'op-sepolia', env: 'testnet', label: 'OP Sepolia', domain: 2, chain: optimismSepolia, usdc: '0x5fd84259d66Cd46123540766Be93DFE6D43130D7', tokenMessenger: TM_TESTNET, messageTransmitter: MT_TESTNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  { id: 'ethereum', env: 'mainnet', label: 'Ethereum', domain: 0, chain: mainnet, usdc: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', tokenMessenger: TM_MAINNET, messageTransmitter: MT_MAINNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  { id: 'base', env: 'mainnet', label: 'Base', domain: 6, chain: base, usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', tokenMessenger: TM_MAINNET, messageTransmitter: MT_MAINNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  { id: 'arbitrum', env: 'mainnet', label: 'Arbitrum', domain: 3, chain: arbitrum, usdc: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', tokenMessenger: TM_MAINNET, messageTransmitter: MT_MAINNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  { id: 'optimism', env: 'mainnet', label: 'OP Mainnet', domain: 2, chain: optimism, usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', tokenMessenger: TM_MAINNET, messageTransmitter: MT_MAINNET, fast: true, standardTime: 'about 15 to 20 minutes' },
  // Polygon PoS has no Fast Transfer: its Standard attestation is the quick one.
  { id: 'polygon', env: 'mainnet', label: 'Polygon', domain: 7, chain: polygon, usdc: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359', tokenMessenger: TM_MAINNET, messageTransmitter: MT_MAINNET, fast: false, standardTime: 'a few minutes' },
]

/** The two ways across: `in` brings USDC to Arc from another chain, `out` sends it from Arc to another chain. */
export type Direction = 'in' | 'out'

/**
 * Arc as a route, for the side of a transfer that is Arc. It is not in CCTP_ROUTES on purpose: that list is "the other chains", used
 * for pickers and for what the server will talk to. A burn on Arc names the other chain as its destination.
 */
export function arcRoute(env: CctpEnv): CctpRoute {
  const chain = env === 'testnet' ? arcTestnet : arc
  const usdc = getUsdc(chain.id)?.address as Address | undefined
  if (!usdc) throw new Error(`USDC is missing from onchain facts for chain ${chain.id}`)
  return {
    id: env === 'testnet' ? 'arc-testnet' : 'arc',
    env,
    label: env === 'testnet' ? 'Arc Testnet' : 'Arc',
    domain: ARC_DOMAIN,
    chain,
    usdc,
    tokenMessenger: ARC_CCTP[env].tokenMessenger,
    messageTransmitter: ARC_CCTP[env].messageTransmitter,
    fast: true,
    standardTime: 'usually within minutes',
  }
}

/** The two ends of a transfer: where the USDC is burned and where it is minted. */
export function endsOf(env: CctpEnv, other: CctpRoute, dir: Direction): { from: CctpRoute; to: CctpRoute } {
  const arcSide = arcRoute(env)
  return dir === 'in' ? { from: other, to: arcSide } : { from: arcSide, to: other }
}

/** Whether a saved transfer belongs to this wallet: it sent it, or (for a deposit) it is the one that receives it. */
export const isMine = (t: SavedTransfer, address: string | undefined): boolean => !address || t.recipient.toLowerCase() === address.toLowerCase() || t.sender?.toLowerCase() === address.toLowerCase()

export const routesFor = (env: CctpEnv): CctpRoute[] => CCTP_ROUTES.filter((r) => r.env === env)
export const routeById = (id: string): CctpRoute | undefined => CCTP_ROUTES.find((r) => r.id === id)
export const envOf = (isTestnet: boolean): CctpEnv => (isTestnet ? 'testnet' : 'mainnet')

/** Circle's attestation service. The browser asks Tactora's backend, which asks Circle, so no browser has to reach Circle itself. */
export const IRIS_HOST: Record<CctpEnv, string> = { mainnet: 'https://iris-api.circle.com', testnet: 'https://iris-api-sandbox.circle.com' }

/** The two finality thresholds the burn can ask for. */
export const FINALITY = { fast: 1000, standard: 2000 } as const
export type Speed = keyof typeof FINALITY

// ---------------------------------------------------------------- fees

/** One row of Circle's fee answer for a route. `minimumFee` is in basis points (1 = 0.01%). */
export interface FeeRow {
  finalityThreshold: number
  minimumFee: number
}

/**
 * The Fast Transfer fee taken from `amount` (6-decimal USDC units), rounded up so the quote never promises more than arrives.
 * `bps` may be fractional (1.3 means 0.013%); it is turned into a ratio of integers with four decimals of precision.
 */
export function fastFee(amount: bigint, bps: number): bigint {
  if (!(bps > 0) || amount <= 0n) return 0n
  const scaled = BigInt(Math.round(bps * 10_000)) // bps in 1e-4 units
  const denominator = 10_000n * 10_000n
  return (amount * scaled + denominator - 1n) / denominator
}

/** maxFee for depositForBurn: the fee plus a 20% margin, so a small change in the fee between the quote and the burn does not make it revert. */
export function maxFeeFor(fee: bigint): bigint {
  return fee === 0n ? 0n : (fee * 12n + 9n) / 10n
}

export interface Quote {
  speed: Speed
  /** USDC units sent. */
  amount: bigint
  /** The fee Circle charges for this speed (zero for Standard). */
  fee: bigint
  /** Tactora's platform fee in USDC units (zero without a receiver or when its fee is zero), taken from what Circle minted. */
  platformFee: bigint
  /** The platform fee in basis points this quote was made with. It is also the most the depositor can be charged. */
  platformBps: number
  /** What arrives in the trader's wallet on Arc, after both fees and before any gas on Arc (which the relayer pays when it is on). */
  receive: bigint
  maxFee: bigint
  /** The expected wait, in words. */
  eta: string
}

/** The platform fee on what Circle minted, in the contract's own arithmetic (rounded down). */
export const platformFeeOf = (minted: bigint, bps: number): bigint => (bps > 0 && minted > 0n ? (minted * BigInt(bps)) / 10_000n : 0n)

export function quoteFor(route: CctpRoute, speed: Speed, amount: bigint, rows: readonly FeeRow[] | undefined, platformBps = 0): Quote | null {
  if (amount <= 0n) return null
  if (speed === 'fast' && !route.fast) return null
  let fee = 0n
  let maxFee = 0n
  if (speed === 'fast') {
    const row = rows?.find((r) => r.finalityThreshold === FINALITY.fast)
    if (!row) return null // never guess a fee: without Circle's number there is no Fast quote
    fee = fastFee(amount, row.minimumFee)
    if (fee >= amount) return null
    maxFee = maxFeeFor(fee)
  }
  const platformFee = platformFeeOf(amount - fee, platformBps)
  return { speed, amount, fee, platformFee, platformBps, receive: amount - fee - platformFee, maxFee, eta: speed === 'fast' ? 'about 8 to 20 seconds' : route.standardTime }
}

/** The hook data of a deposit through the receiver: who is paid, and the most the platform may charge (basis points). */
export const encodeHook = (to: Address, maxFeeBps: number): Hex => encodeAbiParameters([{ type: 'address' }, { type: 'uint16' }], [to, maxFeeBps])

// ---------------------------------------------------------------- byte layouts

/** The 32-byte form of an address that depositForBurn takes for the mint recipient. */
export const toBytes32 = (address: Address): Hex => pad(address, { size: 32 })
export const ZERO_BYTES32: Hex = `0x${'0'.repeat(64)}`

export interface MessageHeader {
  version: number
  sourceDomain: number
  destinationDomain: number
  /** The destination contract that handles the message (for a burn, TokenMessengerV2). */
  recipient: Address
  destinationCaller: Hex
  minFinalityThreshold: number
  finalityThresholdExecuted: number
  /** For a burn message: where the USDC is minted, and how much (before the fee). Null for another kind of message. */
  mintRecipient: Address | null
  amount: bigint | null
  /** For a deposit through a receiver: who is finally paid and the fee cap that was signed. Null when there is no such hook data. */
  hook: { to: Address; maxFeeBps: number } | null
}

const HEADER_BYTES = 148
const BURN_BODY_MIN = 228
const HOOK_BYTES = 64

const hexToBytes = (h: Hex): number[] => (h.slice(2).match(/../g) ?? []).map((x) => parseInt(x, 16))
const word = (b: number[], at: number, len: number) => b.slice(at, at + len)
const uint = (b: number[]) => b.reduce((n, x) => (n << 8n) | BigInt(x), 0n)
const addr = (b: number[]): Address => `0x${b.slice(12, 32).map((x) => x.toString(16).padStart(2, '0')).join('')}`

/**
 * Reads the fixed header of a CCTP V2 message (the one Circle returns for a burn) and, when it is a burn message, who gets the mint
 * and how much. Used to refuse a message that is not meant for Arc before spending gas on it. Returns null for anything too short.
 */
export function decodeMessage(message: Hex): MessageHeader | null {
  if (!/^0x([0-9a-fA-F]{2})*$/.test(message)) return null
  const b = hexToBytes(message)
  if (b.length < HEADER_BYTES) return null
  const body = b.slice(HEADER_BYTES)
  const burn = body.length >= BURN_BODY_MIN
  return {
    version: Number(uint(word(b, 0, 4))),
    sourceDomain: Number(uint(word(b, 4, 4))),
    destinationDomain: Number(uint(word(b, 8, 4))),
    recipient: addr(word(b, 76, 32)),
    destinationCaller: `0x${word(b, 108, 32).map((x) => x.toString(16).padStart(2, '0')).join('')}`,
    minFinalityThreshold: Number(uint(word(b, 140, 4))),
    finalityThresholdExecuted: Number(uint(word(b, 144, 4))),
    mintRecipient: burn ? addr(word(body, 36, 32)) : null,
    amount: burn ? uint(word(body, 68, 32)) : null,
    hook: burn && body.length === BURN_BODY_MIN + HOOK_BYTES && word(body, BURN_BODY_MIN, 12).every((x) => x === 0) && word(body, BURN_BODY_MIN + 32, 30).every((x) => x === 0) ? { to: addr(word(body, BURN_BODY_MIN, 32)), maxFeeBps: Number(uint(word(body, BURN_BODY_MIN + 62, 2))) } : null,
  }
}

// ---------------------------------------------------------------- the abis the transfer uses

export const tokenMessengerAbi = [
  {
    type: 'function',
    name: 'depositForBurn',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amount', type: 'uint256' },
      { name: 'destinationDomain', type: 'uint32' },
      { name: 'mintRecipient', type: 'bytes32' },
      { name: 'burnToken', type: 'address' },
      { name: 'destinationCaller', type: 'bytes32' },
      { name: 'maxFee', type: 'uint256' },
      { name: 'minFinalityThreshold', type: 'uint32' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'depositForBurnWithHook',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'amount', type: 'uint256' },
      { name: 'destinationDomain', type: 'uint32' },
      { name: 'mintRecipient', type: 'bytes32' },
      { name: 'burnToken', type: 'address' },
      { name: 'destinationCaller', type: 'bytes32' },
      { name: 'maxFee', type: 'uint256' },
      { name: 'minFinalityThreshold', type: 'uint32' },
      { name: 'hookData', type: 'bytes' },
    ],
    outputs: [],
  },
] as const

export const messageTransmitterAbi = [
  {
    type: 'function',
    name: 'receiveMessage',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'message', type: 'bytes' },
      { name: 'attestation', type: 'bytes' },
    ],
    outputs: [{ name: 'success', type: 'bool' }],
  },
] as const

// ---------------------------------------------------------------- saved transfers

export type TransferState = 'burning' | 'attesting' | 'ready' | 'minting' | 'done' | 'failed'

/** A transfer in flight, kept in this browser so a reload or a closed tab never loses track of USDC that is already burned. */
export interface SavedTransfer {
  id: string
  env: CctpEnv
  sourceId: string
  speed: Speed
  amount: string
  receive: string
  recipient: Address
  /** `in` (the default, and what every older saved transfer is) or `out`. For `out`, `sourceId` names the chain the USDC goes TO. */
  dir?: Direction
  /** The wallet that burned the USDC. For a deposit it is the recipient; for a transfer out the recipient may be another address. */
  sender?: Address
  /** The bridge receiver this deposit goes through (the platform fee is taken there). Absent for a direct deposit. */
  via?: Address
  burnTx: Hex
  startedAt: number
  mintTx?: Hex
  state: TransferState
  note?: string
}

const KEY = 'tactora-cctp-transfers-v1'

export function loadTransfers(storage: Pick<Storage, 'getItem'> = localStorage): SavedTransfer[] {
  try {
    const raw = JSON.parse(storage.getItem(KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter(isSaved).slice(0, 30)
  } catch {
    return []
  }
}

export function saveTransfers(list: SavedTransfer[], storage: Pick<Storage, 'setItem'> = localStorage): void {
  try {
    storage.setItem(KEY, JSON.stringify(list.slice(0, 30)))
  } catch {
    /* a full or blocked store only costs the resume feature */
  }
}

const STATES: readonly string[] = ['burning', 'attesting', 'ready', 'minting', 'done', 'failed']
export function isSaved(v: unknown): v is SavedTransfer {
  if (typeof v !== 'object' || v === null) return false
  const t = v as Record<string, unknown>
  return (
    typeof t.id === 'string' &&
    (t.env === 'testnet' || t.env === 'mainnet') &&
    typeof t.sourceId === 'string' &&
    routeById(t.sourceId) !== undefined &&
    (t.speed === 'fast' || t.speed === 'standard') &&
    typeof t.amount === 'string' &&
    /^\d{1,30}$/.test(t.amount) &&
    typeof t.receive === 'string' &&
    /^\d{1,30}$/.test(t.receive) &&
    (t.dir === undefined || t.dir === 'in' || t.dir === 'out') &&
    (t.sender === undefined || (typeof t.sender === 'string' && /^0x[0-9a-fA-F]{40}$/.test(t.sender))) &&
    typeof t.recipient === 'string' &&
    /^0x[0-9a-fA-F]{40}$/.test(t.recipient) &&
    (t.via === undefined || (typeof t.via === 'string' && /^0x[0-9a-fA-F]{40}$/.test(t.via))) &&
    typeof t.burnTx === 'string' &&
    /^0x[0-9a-fA-F]{64}$/.test(t.burnTx) &&
    typeof t.startedAt === 'number' &&
    typeof t.state === 'string' &&
    STATES.includes(t.state)
  )
}

// ---------------------------------------------------------------- the attestation answer

export interface Attestation {
  status: 'pending' | 'complete'
  message?: Hex
  attestation?: Hex
  destinationMintTxHash?: Hex
}

/** Reads Iris' answer for one burn transaction. Anything unexpected counts as "not ready yet", never as a result. */
export function parseIris(body: unknown): Attestation {
  // Circle's own answer has a list of messages. Tactora's backend passes on the first one already read (the same fields, no list), and
  // the browser reads that again: both shapes must give the same result, or a finished burn would look pending for ever.
  const asObject = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : undefined
  const first = (Array.isArray(asObject?.messages) ? asObject.messages[0] : asObject && typeof asObject.status === 'string' ? asObject : undefined) as Record<string, unknown> | undefined
  if (!first) return { status: 'pending' }
  const message = typeof first.message === 'string' && /^0x([0-9a-fA-F]{2})+$/.test(first.message) ? (first.message as Hex) : undefined
  const attestation = typeof first.attestation === 'string' && /^0x([0-9a-fA-F]{2})+$/.test(first.attestation) ? (first.attestation as Hex) : undefined
  const mint = typeof first.destinationMintTxHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(first.destinationMintTxHash) ? (first.destinationMintTxHash as Hex) : undefined
  if (first.status === 'complete' && message && attestation) return { status: 'complete', message, attestation, destinationMintTxHash: mint }
  return { status: 'pending' }
}
