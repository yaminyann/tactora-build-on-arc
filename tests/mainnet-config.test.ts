import { describe, expect, test } from 'bun:test'
import example from '../deploy/mainnet-config.example.json'
import { decodeFunctionData } from 'viem'
import { codeFingerprint, comparableCode } from '../scripts/mainnet/bytecode'
import { LIMITS, ownerPlan, parseConfig, USDC, type MainnetConfig } from '../scripts/mainnet/config'
import { ordersAbi } from '../src/trading/ordersAbi'

const A = '0x1111111111111111111111111111111111111111'
const B = '0x2222222222222222222222222222222222222222'
const filled = (over: Record<string, unknown> = {}) => ({
  ...example,
  owner: A,
  treasury: B,
  usdcFeed: '0x3333333333333333333333333333333333333333',
  usdcEscrowCap: '0',
  tokens: [{ symbol: 'cirBTC', address: '0x171a4217b86a807a64eb94757db6849fb4bdbaa0', feed: '0x4444444444444444444444444444444444444444', maxStalenessSeconds: 172_800 }],
  ...over,
})

describe('the mainnet configuration', () => {
  test('the example file is complete except for the values you must fill, and says so', () => {
    const r = parseConfig(example)
    expect(r.config).toBeNull()
    expect(r.errors.some((e) => e.startsWith('owner is not filled in'))).toBe(true)
    expect(r.errors.some((e) => e.startsWith('treasury is not filled in'))).toBe(true)
    expect(r.errors.some((e) => e.startsWith('usdcFeed is not filled in'))).toBe(true)
    expect(r.errors.some((e) => e.includes('cirBTC') && e.includes('feed is not filled in'))).toBe(true)
    // Caps are decisions too: a dry run must not pass with them forgotten.
    expect(r.errors).toContain('usdcEscrowCap is not filled in')
    expect(r.errors).toContain('tokens[0] (cirBTC).escrowCap is not filled in')
    expect(r.errors).toHaveLength(6)
    expect(example.swapTargets).toContain('0x6131B5fae19EA4f9D964eAc0408E4408b66337b5') // KyberSwap
  })

  test('filled in, it is accepted, with the defaults the runbook recommends', () => {
    const r = parseConfig(filled())
    expect(r.errors).toEqual([])
    expect(r.config).toMatchObject({ owner: A, treasury: B, configDelaySeconds: 172_800, protocolFeeBps: 10, keeperFeeBps: 0, keeperFlatFeeUnits: 20_000, minOrderUsdc: '5', bridgeFeeBps: 0 })
    expect(r.config?.tokens).toHaveLength(1)
    expect(r.config?.swapTargets).toHaveLength(2)
    expect(r.warnings).toEqual([])
  })

  test('the launch defaults are the same with and without the values in the file: 0.02 USDC fee, 5 USDC smallest order', () => {
    const r = parseConfig(filled({ keeperFlatFeeUnits: undefined, minOrderUsdc: undefined }))
    expect(r.config).toMatchObject({ keeperFlatFeeUnits: 20_000, minOrderUsdc: '5' })
  })

  test('every value is held to the ceiling compiled into the contracts, so a typo is caught before a transaction is paid for', () => {
    expect(parseConfig(filled({ protocolFeeBps: LIMITS.protocolFeeBps + 1 })).errors[0]).toMatch(/protocolFeeBps/)
    expect(parseConfig(filled({ bridgeFeeBps: 101 })).errors[0]).toMatch(/bridgeFeeBps/)
    expect(parseConfig(filled({ keeperFlatFeeUnits: 1_000_001 })).errors[0]).toMatch(/keeperFlatFeeUnits/)
    expect(parseConfig(filled({ keeperFeeBps: 101 })).errors[0]).toMatch(/keeperFeeBps/)
    expect(parseConfig(filled({ configDelaySeconds: 60 })).errors[0]).toMatch(/configDelaySeconds/)
    expect(parseConfig(filled({ configDelaySeconds: 15 * 86_400 })).errors[0]).toMatch(/configDelaySeconds/)
    expect(parseConfig(filled({ minOrderUsdc: 'one' })).errors[0]).toMatch(/minOrderUsdc/)
    expect(parseConfig(filled({ protocolFeeBps: 1.5 })).errors[0]).toMatch(/whole number/)
  })

  test('an address that is not an address, the zero address, or a repeated token is refused', () => {
    expect(parseConfig(filled({ owner: '0x123' })).errors[0]).toMatch(/owner is not a valid address/)
    expect(parseConfig(filled({ treasury: '0x0000000000000000000000000000000000000000' })).errors[0]).toMatch(/treasury/)
    const t = { symbol: 'X', address: A, feed: B, maxStalenessSeconds: 3600 }
    expect(parseConfig(filled({ tokens: [t, t] })).errors.some((e) => /repeats an address/.test(e))).toBe(true)
    expect(parseConfig(filled({ tokens: [{ ...t, maxStalenessSeconds: 10 }] })).errors[0]).toMatch(/maxStalenessSeconds/)
    expect(parseConfig(null).config).toBeNull()
  })

  test('staleness defaults to an hour over the daily heartbeat, and escrow caps are off unless set', () => {
    const t = { symbol: 'X', address: A, feed: B }
    const r = parseConfig(filled({ tokens: [t], usdcMaxStalenessSeconds: undefined, usdcEscrowCap: undefined }))
    expect(r.config).toMatchObject({ usdcMaxStalenessSeconds: 90_000, usdcEscrowCap: '0' })
    expect(r.config?.tokens[0]).toMatchObject({ maxStalenessSeconds: 90_000, escrowCap: '0' })
    expect(parseConfig(filled({ usdcEscrowCap: '50000', tokens: [{ ...t, escrowCap: '0.5' }] })).config?.tokens[0].escrowCap).toBe('0.5')
    expect(parseConfig(filled({ usdcEscrowCap: '-1' })).errors[0]).toMatch(/usdcEscrowCap/)
    expect(parseConfig(filled({ tokens: [{ ...t, escrowCap: 'lots' }] })).errors[0]).toMatch(/escrowCap/)
    expect(parseConfig(filled({ usdcMaxStalenessSeconds: 200_000 })).errors[0]).toMatch(/usdcMaxStalenessSeconds/)
  })

  test('a short delay or an empty feed or router list is a warning, not a stop', () => {
    const r = parseConfig(filled({ configDelaySeconds: 3600, tokens: [], swapTargets: [] }))
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(3)
    expect(r.warnings.join(' ')).toMatch(/48 hours/)
  })
})

describe("the owner's transactions after a deploy", () => {
  const config = (over: Record<string, unknown> = {}): MainnetConfig => parseConfig(filled(over)).config!
  const calls = (cfg: MainnetConfig) => ownerPlan(cfg).map((c) => {
    const d = decodeFunctionData({ abi: ordersAbi, data: c.data })
    return [d.functionName as string, ...((d.args ?? []) as readonly unknown[])]
  })
  const named = (cfg: MainnetConfig, name: string) => calls(cfg).filter((c) => c[0] === name)

  test('a percentage keeper fee of 0 is sent: the contract starts at 0.10%', () => {
    expect(named(config(), 'setKeeperFeeBps')).toEqual([['setKeeperFeeBps', 0]])
    expect(named(config({ keeperFeeBps: 10 }), 'setKeeperFeeBps')).toEqual([])
  })

  test('a keeper fee above the starting value is queued, never set at once', () => {
    const c = config({ keeperFeeBps: 25 })
    expect(named(c, 'setKeeperFeeBps')).toEqual([])
    expect(named(c, 'queueParam')).toContainEqual(['queueParam', 3, 25n])
  })

  test('the default file queues the feeds, routers and fees and sets the minimum order', () => {
    const list = calls(config())
    expect(list.filter((c) => c[0] === 'queueTokenConfig')).toHaveLength(2)
    expect(list[0]).toEqual(['queueTokenConfig', USDC, '0x3333333333333333333333333333333333333333', 90_000])
    expect(list.filter((c) => c[0] === 'queueSwapTarget')).toHaveLength(2)
    expect(named(config(), 'queueParam')).toEqual([['queueParam', 2, 10n], ['queueParam', 4, 20_000n]])
    expect(named(config(), 'setMinOrderQuote')).toEqual([['setMinOrderQuote', 5_000_000n]])
    expect(named(config(), 'setEscrowCap')).toEqual([])
  })

  test('escrow caps are sent in the smallest units they were given in', () => {
    const plan = ownerPlan(config(), [{ symbol: 'USDC', address: USDC, amount: '50000', units: 50_000_000_000n }])
    const last = decodeFunctionData({ abi: ordersAbi, data: plan[plan.length - 1].data })
    expect([last.functionName, ...(last.args as readonly unknown[])]).toEqual(['setEscrowCap', USDC, 50_000_000_000n])
  })
})

describe('comparing built and deployed code', () => {
  // Four bytes of code, then three bytes of metadata and its two-byte length.
  const built = '0x60000000aabbcc0003'

  test('the metadata and immutable values do not count', () => {
    const refs = { '7': [{ start: 1, length: 2 }] }
    expect(comparableCode(built)).toBe('0x60000000')
    expect(codeFingerprint('0x60123400ddeeff0003', refs)).toBe(codeFingerprint(built, refs))
  })

  test('a changed instruction does', () => {
    expect(codeFingerprint('0x60000001aabbcc0003')).not.toBe(codeFingerprint(built))
  })
})
