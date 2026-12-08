/**
 * The values a mainnet deployment needs, read from deploy/mainnet-config.json and checked against the same ceilings the contracts
 * enforce, so a typo is caught on your machine and not by a reverted transaction. Pure: no network, no keys.
 */
import { isAddress, parseUnits, type Address } from 'viem'

export interface FeedEntry {
  symbol: string
  address: Address
  feed: Address
  maxStalenessSeconds: number
}

export interface MainnetConfig {
  /** The final owner of the order contract and of the bridge receiver. A multisig is recommended. */
  owner: Address
  /** Receives the protocol fee (orders) and the bridge fee. */
  treasury: Address
  configDelaySeconds: number
  protocolFeeBps: number
  keeperFeeBps: number
  /** USDC units (6 decimals). 10000 = 0.01 USDC. */
  keeperFlatFeeUnits: number
  minOrderUsdc: string
  bridgeFeeBps: number
  /** The Chainlink USDC/USD feed on Arc mainnet. */
  usdcFeed: Address
  tokens: FeedEntry[]
  swapTargets: Address[]
}

/** Ceilings that are compiled into the contracts. */
export const LIMITS = { protocolFeeBps: 300, keeperFeeBps: 100, keeperFlatFeeUnits: 1_000_000, bridgeFeeBps: 100, minDelay: 3600, maxDelay: 14 * 86_400, minStaleness: 60, maxStaleness: 172_800 } as const

const PLACEHOLDER = /^(FILL|CHANGE|0x\.\.\.|<)/i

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
  const keeperFlatFeeUnits = int('keeperFlatFeeUnits', o.keeperFlatFeeUnits, 0, LIMITS.keeperFlatFeeUnits, 10_000)
  const bridgeFeeBps = int('bridgeFeeBps', o.bridgeFeeBps, 0, LIMITS.bridgeFeeBps, 0)
  const minOrderUsdc = typeof o.minOrderUsdc === 'string' || typeof o.minOrderUsdc === 'number' ? String(o.minOrderUsdc) : '1'
  if (!/^[0-9]+(\.[0-9]{1,6})?$/.test(minOrderUsdc)) errors.push(`minOrderUsdc must be a USDC amount such as 1 or 0.5 (got ${minOrderUsdc})`)
  else if (parseUnits(minOrderUsdc, 6) > 10_000n * 10n ** 6n) errors.push('minOrderUsdc is above the contract maximum of 10000')
  const usdcFeed = addr('usdcFeed', o.usdcFeed)
  const tokens: FeedEntry[] = []
  const list = Array.isArray(o.tokens) ? o.tokens : []
  const seen = new Set<string>()
  list.forEach((t, i) => {
    const e = (typeof t === 'object' && t !== null ? t : {}) as Record<string, unknown>
    const label = `tokens[${i}]${typeof e.symbol === 'string' ? ` (${e.symbol})` : ''}`
    const address = addr(`${label}.address`, e.address)
    const feed = addr(`${label}.feed`, e.feed)
    const stale = int(`${label}.maxStalenessSeconds`, e.maxStalenessSeconds, LIMITS.minStaleness, LIMITS.maxStaleness, 172_800)
    if (seen.has(address.toLowerCase())) errors.push(`${label} repeats an address`)
    seen.add(address.toLowerCase())
    tokens.push({ symbol: typeof e.symbol === 'string' ? e.symbol : '?', address, feed, maxStalenessSeconds: stale })
  })
  if (tokens.length === 0) warnings.push('tokens is empty: the contracts deploy, but no coin can be traded with an order until its Chainlink feed is queued (add them to the file, or queue them later from Admin > Contract)')
  const swapTargets = (Array.isArray(o.swapTargets) ? o.swapTargets : []).map((v, i) => addr(`swapTargets[${i}]`, v))
  if (swapTargets.length === 0) warnings.push('swapTargets is empty: orders cannot execute until a reviewed router is allowed (KyberSwap and the 0x allowance holder are the usual ones)')
  if (errors.length) return { config: null, errors, warnings }
  return { config: { owner, treasury, configDelaySeconds, protocolFeeBps, keeperFeeBps, keeperFlatFeeUnits, minOrderUsdc, bridgeFeeBps, usdcFeed, tokens, swapTargets }, errors, warnings }
}
