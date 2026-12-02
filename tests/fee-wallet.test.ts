import { describe, expect, test } from 'bun:test'
import { candidateTokens, feeWalletTokens } from '../server/fee-wallet'
import { computePlatformStats } from '../server/platform-stats'

const USDC = '0x3600000000000000000000000000000000000000'
const A = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const B = '0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const WALLET = '0xcccccccccccccccccccccccccccccccccccccccc'

describe('fee wallet tokens', () => {
  test('candidates are the tokens that passed through trades, without USDC, junk or duplicates', () => {
    const c = candidateTokens([A, A.toUpperCase().replace('0X', '0x'), 'nope', USDC], [B], USDC)
    expect(c).toEqual([B, A])
  })

  test('only tokens with a balance are listed, with their symbol and decimals', async () => {
    const calls: number[] = []
    const multicall = (args: { contracts: readonly unknown[] }) => {
      calls.push(args.contracts.length)
      const first = args.contracts[0] as { functionName: string }
      if (first.functionName === 'balanceOf') {
        return Promise.resolve([
          { status: 'success' as const, result: 0n },
          { status: 'success' as const, result: 2_500_000n },
        ])
      }
      return Promise.resolve([
        { status: 'success' as const, result: 'tBTC' },
        { status: 'success' as const, result: 6 },
      ])
    }
    const out = await feeWalletTokens(multicall as never, WALLET, [A, B])
    expect(out).toEqual([{ address: B, symbol: 'tBTC', decimals: 6, balanceUnits: '2500000' }])
    expect(calls).toEqual([2, 2])
  })

  test('a token whose balance cannot be read is skipped, and no tokens means no calls', async () => {
    const failing = () => Promise.resolve([{ status: 'failure' as const }])
    expect(await feeWalletTokens(failing as never, WALLET, [A])).toEqual([])
    expect(await feeWalletTokens((() => Promise.reject(new Error('unused'))) as never, WALLET, [])).toEqual([])
  })
})

describe('protocol fee in the statistics', () => {
  test('counts the USDC part and the number of payments in other tokens', () => {
    const ev = (token: string, amount: string) => ({ name: 'PlatformFeePaid', owner: null, itemId: null, blockTime: 1_800_000_000, txHash: '0x1', args: { token, treasury: WALLET, amount } })
    const stats = computePlatformStats([ev(USDC, '10000'), ev(USDC, '5000'), ev(A, '777')], [], { usdc: USDC, feeBps: null, nowSec: 1_800_000_100, days: 7, topUsers: 5 })
    expect(stats.fees.protocolFeeUsdcUnits).toBe('15000')
    expect(stats.fees.protocolFeeOtherTokenCount).toBe(1)
  })
})

describe('flat keeper fee in the statistics', () => {
  test('KeeperFlatFeePaid events add to the keeper fees in USDC', () => {
    const ev = (amount: string) => ({ name: 'KeeperFlatFeePaid', owner: null, itemId: null, blockTime: 1_800_000_000, txHash: '0x1', args: { keeper: WALLET, amount } })
    const stats = computePlatformStats([ev('10000'), ev('10000')], [], { usdc: USDC, feeBps: null, nowSec: 1_800_000_100, days: 7, topUsers: 5 })
    expect(stats.fees.keeperFeeUsdcUnits).toBe('20000')
  })
})
