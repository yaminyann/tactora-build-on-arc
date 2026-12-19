import { encodeFunctionData, type Address, type Hex } from 'viem'
import type { WriteRequest } from '../../server/relay'
import { ordersAbi } from '../../src/trading/ordersAbi'

export const RELAY_NOW = 1_800_000_000
const ORDERS = `0x${'a1'.repeat(20)}` as Address
const FWD = `0x${'b2'.repeat(20)}` as Address
const TRADER = `0x${'c3'.repeat(20)}` as Address
/** Settings for a relayer that is on: the order contract, the forwarder and a relayer key (a throwaway value, never funded). */
export const relayEnv = { VITE_ORDERS_ADDRESS_ARC_TESTNET: ORDERS, VITE_FORWARDER_ADDRESS_ARC_TESTNET: FWD, RELAYER_PRIVATE_KEY_ARC_TESTNET: `0x${'11'.repeat(32)}` }
/** A well-formed signed request to create an order; `i` is the forwarder nonce, so each call is a different request. */
export function relayRequest(i: number) {
  const data = encodeFunctionData({
    abi: ordersAbi,
    functionName: 'createOrder',
    args: [{ base: TRADER, side: 0, orderType: 0, amountIn: 5_000_000n, triggerPrice: 5n * 10n ** 22n, limitPrice: 0n, trailBps: 0, maxSlippageBps: 100, expiry: RELAY_NOW + 86_400 }],
  })
  return { request: { from: TRADER, to: ORDERS, nonce: String(i), deadline: String(RELAY_NOW + 600), data }, signature: `0x${'ab'.repeat(65)}` as Hex }
}

/**
 * A chain that behaves like Arc for a sender: a transaction with a nonce below the account's next one is rejected ("nonce too low"),
 * and the transaction count a node reports can lag a moment behind the transaction that was just sent (`lag`).
 */
export function fakeChain(opts: { lag?: boolean; receiptMs?: number; simulateMs?: number; simulateFails?: string } = {}) {
  const sleepMs = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
  const chain = {
    next: 0,
    sent: [] as number[],
    rejected: 0,
    writes: 0,
    receipts: { open: 0, most: 0 },
    client: {
      getBalance: async () => 5n * 10n ** 18n,
      estimateContractGas: async () => {
        if (opts.simulateMs) await sleepMs(opts.simulateMs)
        if (opts.simulateFails) throw new Error(opts.simulateFails)
        return 100_000n
      },
      estimateFeesPerGas: async () => ({ maxFeePerGas: 30n * 10n ** 9n, maxPriorityFeePerGas: 1n }),
      getTransactionCount: async () => (opts.lag ? Math.max(0, chain.next - 1) : chain.next),
      waitForTransactionReceipt: async () => {
        chain.receipts.open += 1
        chain.receipts.most = Math.max(chain.receipts.most, chain.receipts.open)
        await sleepMs(opts.receiptMs ?? 0)
        chain.receipts.open -= 1
        return { status: 'success' }
      },
    },
    write: async (r: WriteRequest): Promise<Hex> => {
      chain.writes += 1
      await sleepMs(1)
      if (r.nonce < chain.next) {
        chain.rejected += 1
        throw new Error(`nonce too low: next nonce ${chain.next}, tx nonce ${r.nonce}`)
      }
      chain.sent.push(r.nonce)
      chain.next = r.nonce + 1
      return `0x${(r.nonce + 1).toString(16).padStart(64, '0')}` as Hex
    },
  }
  return chain
}
