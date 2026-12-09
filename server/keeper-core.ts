/**
 * Pure keeper building blocks (no network access), kept separate so they can be unit tested:
 * nonce allocation, profitability, gas-price floor, standby gating and key loading.
 */
import fs from 'node:fs'
import { keeperKeyEnvFor, NETS, type NetKey } from './networks'

/** Hands out consecutive nonces within one tick, re-synced from the chain's pending count each tick. */
export class NonceTracker {
  private n: number

  constructor(start: number) {
    this.n = start
  }

  next(): number {
    return this.n++
  }

  get peek(): number {
    return this.n
  }
}

const NATIVE_PER_USDC_UNIT = 10n ** 12n

/** Gas cost in 6-decimal USDC units, rounded up (Arc's gas token is USDC, native view has 18 decimals). */
export function gasCostUsdc6(gasUnits: bigint, gasPriceWei: bigint): bigint {
  const wei = gasUnits * gasPriceWei
  return (wei + NATIVE_PER_USDC_UNIT - 1n) / NATIVE_PER_USDC_UNIT
}

/**
 * What the router must be quoted and paid. The contract takes its protocol fee in USDC from the spend when USDC is being
 * spent (buys and DCA), so the swap is for the amount minus that fee, rounded down exactly as the contract does.
 * A sell spends the coin, so its amount is unchanged (its fee comes out of the USDC output instead).
 */
export function swapAmountAfterPlatformFee(sellAmount: bigint, platformFeeBps: number, spendsQuoteToken: boolean, flatKeeperFee = 0n): bigint {
  if (!spendsQuoteToken) return sellAmount
  const protocol = platformFeeBps > 0 ? (sellAmount * BigInt(platformFeeBps)) / 10_000n : 0n
  // The flat keeper fee is also taken from the USDC spend, never more than a tenth of it (as the contract does).
  const flat = flatKeeperFee < sellAmount / 10n ? flatKeeperFee : sellAmount / 10n
  return sellAmount - protocol - flat
}

/**
 * Keeper fee a quote would earn, in 6-decimal USDC units. Sell orders (output is the quote token)
 * pay the fee on the output. Buy-side and DCA orders pay it in the base token, so the quote-token
 * value of the fee is approximated by the input amount, which the base output is worth at the swap price.
 */
export function expectedFeeUsdc6(args: { outputIsQuoteToken: boolean; buyAmount: bigint; sellAmount: bigint; feeBps: number; flatFee?: bigint }): bigint {
  const gross = args.outputIsQuoteToken ? args.buyAmount : args.sellAmount
  // The flat keeper fee is paid in USDC on both sides, and is at most a tenth of the USDC amount of the swap.
  const flat = args.flatFee ?? 0n
  const flatCap = gross / 10n
  return (gross * BigInt(args.feeBps)) / 10_000n + (flat < flatCap ? flat : flatCap)
}

export interface ProfitPolicy {
  /** Require the fee to cover gas. When false every executable item is attempted. */
  require: boolean
  /** Extra safety margin over break-even, in bps of gas cost. */
  marginBps: number
  /** Absolute fee floor in 6-decimal USDC units. */
  minFeeUsdc6: bigint
}

export function isProfitable(policy: ProfitPolicy, feeUsdc6: bigint, gasUnits: bigint, gasPriceWei: bigint): boolean {
  if (!policy.require) return true
  if (feeUsdc6 < policy.minFeeUsdc6) return false
  const cost = gasCostUsdc6(gasUnits, gasPriceWei)
  return feeUsdc6 * 10_000n >= cost * BigInt(10_000 + policy.marginBps)
}

/** Arc drops transactions priced under its base-fee floor without any error, so never go below it. */
export function applyGasFloor(est: { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint } | undefined, floorWei: bigint): { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } {
  const maxFee = est?.maxFeePerGas !== undefined && est.maxFeePerGas > floorWei ? est.maxFeePerGas : floorWei
  const tip = est?.maxPriorityFeePerGas ?? 0n
  return { maxFeePerGas: maxFee, maxPriorityFeePerGas: tip > maxFee ? maxFee : tip }
}

/**
 * Stateless failover. A standby keeper watches everything but acts on an item only after it has
 * stayed actionable for `graceMs`. While the primary is healthy it acts first and the item
 * disappears; if the primary dies, the standby takes over after the grace period. No shared store
 * or leader election is needed because every contract call is permissionless and idempotent.
 */
export class StandbyGate {
  private firstSeen = new Map<string, number>()

  constructor(private graceMs: number) {}

  /** Returns the keys that have been actionable long enough. Keys not in `current` are forgotten. */
  observe(current: readonly string[], now: number): Set<string> {
    const keep = new Set(current)
    for (const k of this.firstSeen.keys()) if (!keep.has(k)) this.firstSeen.delete(k)
    const ready = new Set<string>()
    for (const k of current) {
      const first = this.firstSeen.get(k) ?? now
      this.firstSeen.set(k, first)
      if (now - first >= this.graceMs) ready.add(k)
    }
    return ready
  }

  get waiting(): number {
    return this.firstSeen.size
  }
}

/** A private key as pasted: trims spaces and quotes, and adds the 0x that wallets such as MetaMask leave out. Null when it is not 64 hex characters. */
export function normalizePrivateKey(raw: string | undefined): `0x${string}` | null {
  const v = (raw ?? '').trim().replace(/^["']|["']$/g, '').trim()
  const hex = v.replace(/^0x/i, '')
  return /^[0-9a-fA-F]{64}$/.test(hex) ? (`0x${hex}` as `0x${string}`) : null
}

/**
 * Loads the keeper key. KEEPER_PRIVATE_KEY_FILE (for example a Docker or Kubernetes secret mount)
 * wins over KEEPER_PRIVATE_KEY so the key never has to sit in the process environment.
 * With `net`, that network's own variables (KEEPER_PRIVATE_KEY_FILE_ARC, KEEPER_PRIVATE_KEY_ARC_TESTNET, ...) come first
 * and the shared ones are only a fallback, so a testnet key is never used on mainnet by accident of naming.
 */
export function loadKeeperKey(env: Record<string, string | undefined> = process.env, read: (p: string) => string = (p) => fs.readFileSync(p, 'utf8'), net?: NetKey): { key?: `0x${string}`; error?: string } {
  const suffix = net ? NETS[net].suffix : null
  const fileVar = (suffix && env[`KEEPER_PRIVATE_KEY_FILE_${suffix}`] ? `KEEPER_PRIVATE_KEY_FILE_${suffix}` : 'KEEPER_PRIVATE_KEY_FILE') as string
  let raw = net ? keeperKeyEnvFor(net, env).value : env.KEEPER_PRIVATE_KEY
  const file = env[fileVar]
  if (file) {
    try {
      raw = read(file)
    } catch {
      return { error: `${fileVar} could not be read.` }
    }
  }
  const key = normalizePrivateKey(raw)
  if (!raw?.trim()) return { error: 'Keeper private key is not set.' }
  if (!key) return { error: 'Keeper private key is malformed: it must be 64 hex characters (with or without 0x).' }
  return { key }
}
