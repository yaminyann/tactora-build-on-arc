/**
 * The values a mainnet deployment needs, read from deploy/mainnet-config.json and checked against the same ceilings the contracts
 * enforce, so a typo is caught on your machine and not by a reverted transaction. Pure: no network, no keys.
 */
import { encodeFunctionData, isAddress, parseUnits, type Abi, type Address, type Hex } from 'viem'
import { ordersAbi } from '../../src/trading/ordersAbi'

export interface FeedEntry {
  symbol: string
  address: Address
  feed: Address
  maxStalenessSeconds: number
  /** Most of this token the order contract may hold, in whole tokens ("0": no limit). */
  escrowCap: string
}

export interface MainnetConfig {
  /** The final owner of the order contract and of the bridge receiver. A multisig is recommended. */
  owner: Address
  /** Receives the protocol fee (orders) and the bridge fee. */
  treasury: Address
  configDelaySeconds: number
  protocolFeeBps: number
  keeperFeeBps: number
  /** USDC units (6 decimals). 20000 = 0.02 USDC. */
  keeperFlatFeeUnits: number
  minOrderUsdc: string
  bridgeFeeBps: number
  /** The Chainlink USDC/USD feed on Arc mainnet. */
  usdcFeed: Address
  usdcMaxStalenessSeconds: number
  /** Most USDC the order contract may hold, in whole USDC ("0": no limit). */
  usdcEscrowCap: string
  tokens: FeedEntry[]
  swapTargets: Address[]
}

/** Ceilings that are compiled into the contracts. */
export const LIMITS = { protocolFeeBps: 300, keeperFeeBps: 100, keeperFlatFeeUnits: 1_000_000, bridgeFeeBps: 100, minDelay: 3600, maxDelay: 14 * 86_400, minStaleness: 60, maxStaleness: 172_800 } as const

const PLACEHOLDER = /^(FILL|CHANGE|0x\.\.\.|<)/i

/** The Arc feeds beat once a day at least, so an hour of grace is enough; a longer window lets an old price trigger orders. */
export const DEFAULT_STALENESS = 90_000
/** 0.02 USDC: more than the gas of a KyberSwap fill on Arc (about 0.011 to 0.018 USDC at 25 to 29 gwei). */
export const DEFAULT_KEEPER_FLAT_FEE_UNITS = 20_000
/** The smallest stop or take-profit that can fill at the default 0.5% slippage with that fee, before any swap cost. */
export const DEFAULT_MIN_ORDER_USDC = '5'

export function parseConfig(raw: unknown): { config: MainnetConfig | null; errors: string[]; warnings: string[] } {
  const errors: string[] = []
  const warnings: string[] = []
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  const addr = (name: string, v: unknown, required = true): Address => {
    const s = typeof v === 'string' ? v.trim() : ''
    if (!s || PLACEHOLDER.test(s)) {
      if (required) errors.push(`${name} is not filled in`)
      return '0x0000000000000000000000000000000000000000'
    }
    if (!isAddress(s, { strict: false }) || /^0x0{40}$/.test(s)) errors.push(`${name} is not a valid address (${s})`)
    return s as Address
  }
  const int = (name: string, v: unknown, lo: number, hi: number, fallback: number): number => {
    const n = v === undefined ? fallback : Number(v)
    if (!Number.isInteger(n) || n < lo || n > hi) {
      errors.push(`${name} must be a whole number from ${lo} to ${hi} (got ${String(v)})`)
      return fallback
    }
    return n
  }
  const owner = addr('owner', o.owner)
  const treasury = addr('treasury', o.treasury)
  const configDelaySeconds = int('configDelaySeconds', o.configDelaySeconds, LIMITS.minDelay, LIMITS.maxDelay, 172_800)
  if (configDelaySeconds < 48 * 3600 && !errors.some((e) => e.startsWith('configDelaySeconds'))) warnings.push('configDelaySeconds is under 48 hours: the runbook recommends 172800 (48 h) or more on mainnet')
  const protocolFeeBps = int('protocolFeeBps', o.protocolFeeBps, 0, LIMITS.protocolFeeBps, 10)
  const keeperFeeBps = int('keeperFeeBps', o.keeperFeeBps, 0, LIMITS.keeperFeeBps, 0)
  const keeperFlatFeeUnits = int('keeperFlatFeeUnits', o.keeperFlatFeeUnits, 0, LIMITS.keeperFlatFeeUnits, DEFAULT_KEEPER_FLAT_FEE_UNITS)
  const bridgeFeeBps = int('bridgeFeeBps', o.bridgeFeeBps, 0, LIMITS.bridgeFeeBps, 0)
  const minOrderUsdc = typeof o.minOrderUsdc === 'string' || typeof o.minOrderUsdc === 'number' ? String(o.minOrderUsdc) : DEFAULT_MIN_ORDER_USDC
  if (!/^[0-9]+(\.[0-9]{1,6})?$/.test(minOrderUsdc)) errors.push(`minOrderUsdc must be a USDC amount such as 1 or 0.5 (got ${minOrderUsdc})`)
  else if (parseUnits(minOrderUsdc, 6) > 10_000n * 10n ** 6n) errors.push('minOrderUsdc is above the contract maximum of 10000')
  const usdcFeed = addr('usdcFeed', o.usdcFeed)
  const usdcMaxStalenessSeconds = int('usdcMaxStalenessSeconds', o.usdcMaxStalenessSeconds, LIMITS.minStaleness, LIMITS.maxStaleness, DEFAULT_STALENESS)
  const cap = (name: string, v: unknown): string => {
    const s = v === undefined ? '0' : typeof v === 'string' || typeof v === 'number' ? String(v) : JSON.stringify(v)
    if (PLACEHOLDER.test(s.trim())) errors.push(`${name} is not filled in`)
    else if (!/^[0-9]+(\.[0-9]{1,8})?$/.test(s)) errors.push(`${name} must be an amount in whole tokens, or 0 for no limit (got ${s})`)
    return s
  }
  const usdcEscrowCap = cap('usdcEscrowCap', o.usdcEscrowCap)
  const tokens: FeedEntry[] = []
  const list = Array.isArray(o.tokens) ? o.tokens : []
  const seen = new Set<string>()
  list.forEach((t, i) => {
    const e = (typeof t === 'object' && t !== null ? t : {}) as Record<string, unknown>
    const label = `tokens[${i}]${typeof e.symbol === 'string' ? ` (${e.symbol})` : ''}`
    const address = addr(`${label}.address`, e.address)
    const feed = addr(`${label}.feed`, e.feed)
    const stale = int(`${label}.maxStalenessSeconds`, e.maxStalenessSeconds, LIMITS.minStaleness, LIMITS.maxStaleness, DEFAULT_STALENESS)
    if (seen.has(address.toLowerCase())) errors.push(`${label} repeats an address`)
    seen.add(address.toLowerCase())
    tokens.push({ symbol: typeof e.symbol === 'string' ? e.symbol : '?', address, feed, maxStalenessSeconds: stale, escrowCap: cap(`${label}.escrowCap`, e.escrowCap) })
  })
  if (tokens.length === 0) warnings.push('tokens is empty: the contracts deploy, but no coin can be traded with an order until its Chainlink feed is queued (add them to the file, or queue them later from Admin > Contract)')
  const swapTargets = (Array.isArray(o.swapTargets) ? o.swapTargets : []).map((v, i) => addr(`swapTargets[${i}]`, v))
  if (swapTargets.length === 0) warnings.push('swapTargets is empty: orders cannot execute until a reviewed router is allowed (KyberSwap and the 0x allowance holder are the usual ones)')
  if (errors.length) return { config: null, errors, warnings }
  return { config: { owner, treasury, configDelaySeconds, protocolFeeBps, keeperFeeBps, keeperFlatFeeUnits, minOrderUsdc, bridgeFeeBps, usdcFeed, usdcMaxStalenessSeconds, usdcEscrowCap, tokens, swapTargets }, errors, warnings }
}

export const USDC: Address = '0x3600000000000000000000000000000000000000'
/** What a new order contract charges before the owner says anything: 0.10% of the output, on top of the flat fee. */
export const CONTRACT_KEEPER_FEE_BPS = 10
const looseAbi: Abi = ordersAbi

export interface OwnerCall {
  label: string
  data: Hex
}

/**
 * The owner's transactions on the order contract after it is deployed, in order. `caps` holds the escrow caps in the token's smallest
 * units (the caller reads decimals from the chain). A setting is sent whenever it differs from what the contract starts with: the
 * percentage keeper fee starts at 0.10%, so 0 has to be sent, and anything higher has to wait out the delay like any raise.
 */
export function ownerPlan(cfg: MainnetConfig, caps: { symbol: string; address: Address; amount: string; units: bigint }[] = []): OwnerCall[] {
  const call = (label: string, functionName: string, args: unknown[]): OwnerCall => ({ label, data: encodeFunctionData({ abi: looseAbi, functionName, args }) })
  const percent = (bps: number) => `${bps / 100}%`
  return [
    call('queue the USDC feed', 'queueTokenConfig', [USDC, cfg.usdcFeed, cfg.usdcMaxStalenessSeconds]),
    ...cfg.tokens.map((t) => call(`queue the ${t.symbol} feed`, 'queueTokenConfig', [t.address, t.feed, t.maxStalenessSeconds])),
    ...cfg.swapTargets.map((a) => call(`allow the swap target ${a}`, 'queueSwapTarget', [a, true])),
    ...(cfg.protocolFeeBps > 0 ? [call(`queue the protocol fee ${percent(cfg.protocolFeeBps)}`, 'queueParam', [2, cfg.protocolFeeBps])] : []),
    ...(cfg.keeperFlatFeeUnits > 0 ? [call(`queue the flat keeper fee ${cfg.keeperFlatFeeUnits / 1e6} USDC`, 'queueParam', [4, cfg.keeperFlatFeeUnits])] : []),
    ...(cfg.treasury.toLowerCase() !== cfg.owner.toLowerCase() ? [call('set the treasury', 'setTreasury', [cfg.treasury])] : []),
    ...(cfg.keeperFeeBps < CONTRACT_KEEPER_FEE_BPS ? [call(`set the percentage keeper fee to ${percent(cfg.keeperFeeBps)}`, 'setKeeperFeeBps', [cfg.keeperFeeBps])] : []),
    ...(cfg.keeperFeeBps > CONTRACT_KEEPER_FEE_BPS ? [call(`queue the percentage keeper fee ${percent(cfg.keeperFeeBps)}`, 'queueParam', [3, cfg.keeperFeeBps])] : []),
    call(`set the minimum order ${cfg.minOrderUsdc} USDC`, 'setMinOrderQuote', [parseUnits(cfg.minOrderUsdc, 6)]),
    ...caps.map((c) => call(`cap the ${c.symbol} escrow at ${c.amount}`, 'setEscrowCap', [c.address, c.units])),
  ]
}
