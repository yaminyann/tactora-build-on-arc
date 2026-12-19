import { describe, expect, test } from 'bun:test'
import type { Hex } from 'viem'
import { CCTP_ROUTES } from '../src/trading/cctp'
import { checkBurn, judgeBurn, sourceRpcEnvName, sourceRpcUrl, type SourceReceipt } from '../server/bridge-source'

const TX = `0x${'ab'.repeat(32)}` as Hex
const route = CCTP_ROUTES.find((r) => r.id === 'base-sepolia')!
const burn: SourceReceipt = { status: 'success', logs: [{ address: '0x0000000000000000000000000000000000000001' }, { address: route.tokenMessenger.toLowerCase() }] }

describe('is a hash a burn on the source chain (M3-5)', () => {
  test('a successful receipt with a TokenMessenger log is a burn, whatever the letter case', () => {
    expect(judgeBurn(route, burn)).toBe('burn')
    expect(judgeBurn(route, { status: 'success', logs: [{ address: route.tokenMessenger.toUpperCase().replace('0X', '0x') }] })).toBe('burn')
  })
  test('a failed transaction, or one with no TokenMessenger log (a plain transfer), is not a burn', () => {
    expect(judgeBurn(route, { ...burn, status: 'reverted' })).toBe('not_burn')
    expect(judgeBurn(route, { status: 'success', logs: [{ address: route.usdc }] })).toBe('not_burn')
    expect(judgeBurn(route, { status: 'success', logs: [] })).toBe('not_burn')
  })
  test('a missing receipt is "missing" (the node may be behind) and a failure to ask is "unknown", never "not a burn"', async () => {
    expect(await checkBurn(route, TX, () => Promise.resolve(burn))).toBe('burn')
    expect(await checkBurn(route, TX, () => Promise.resolve(null))).toBe('missing')
    expect(await checkBurn(route, TX, () => Promise.reject(new Error('timeout')))).toBe('unknown')
    expect(await checkBurn(route, TX, () => Promise.resolve({ status: 'reverted', logs: [] }))).toBe('not_burn')
  })
  test('the source RPC is the chain default unless CCTP_RPC_URL_<ROUTE> names another http(s) address', () => {
    expect(sourceRpcEnvName(route)).toBe('CCTP_RPC_URL_BASE_SEPOLIA')
    expect(sourceRpcUrl(route, {})).toBe(route.chain.rpcUrls.default.http[0])
    expect(sourceRpcUrl(route, { CCTP_RPC_URL_BASE_SEPOLIA: ' https://rpc.example/base ' })).toBe('https://rpc.example/base')
    expect(sourceRpcUrl(route, { CCTP_RPC_URL_BASE_SEPOLIA: 'ftp://nope' })).toBe(route.chain.rpcUrls.default.http[0])
  })
})
