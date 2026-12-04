import { describe, expect, test } from 'bun:test'
import example from '../deploy/mainnet-config.example.json'
import { LIMITS, parseConfig } from '../scripts/mainnet/config'

const A = '0x1111111111111111111111111111111111111111'
const B = '0x2222222222222222222222222222222222222222'
const filled = (over: Record<string, unknown> = {}) => ({
  ...example,
  owner: A,
  treasury: B,
  usdcFeed: '0x3333333333333333333333333333333333333333',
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
    expect(example.swapTargets).toContain('0x6131B5fae19EA4f9D964eAc0408E4408b66337b5') // KyberSwap
  })

  test('filled in, it is accepted, with the defaults the runbook recommends', () => {
    const r = parseConfig(filled())
    expect(r.errors).toEqual([])
    expect(r.config).toMatchObject({ owner: A, treasury: B, configDelaySeconds: 172_800, protocolFeeBps: 10, keeperFeeBps: 0, keeperFlatFeeUnits: 10_000, minOrderUsdc: '1', bridgeFeeBps: 10 })
    expect(r.config?.tokens).toHaveLength(1)
    expect(r.config?.swapTargets).toHaveLength(2)
    expect(r.warnings).toEqual([])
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

  test('a short delay or an empty feed or router list is a warning, not a stop', () => {
    const r = parseConfig(filled({ configDelaySeconds: 3600, tokens: [], swapTargets: [] }))
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(3)
    expect(r.warnings.join(' ')).toMatch(/48 hours/)
  })
})
