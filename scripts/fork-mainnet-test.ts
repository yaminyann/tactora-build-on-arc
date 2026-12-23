/**
 * Runs the order contract against the REAL KyberSwap router, real Arc mainnet pools and real Chainlink feeds, on a local Foundry fork.
 * It answers what unit tests cannot: does keeper-supplied aggregator calldata survive the contract's exact-spend and net-output checks on
 * a live route, and does the browser's calldata check accept what KyberSwap builds today?
 *
 *   bun run scripts/fork-mainnet-test.ts                    needs `forge` (FORGE=path to override) and network access
 *
 * Nothing is sent anywhere: the fork lives inside `forge test`, no key exists, and the only outside calls are reads of the public RPC and
 * KyberSwap's quote and build endpoints (token addresses, amounts and two throwaway addresses).
 *
 * Arc's USDC moves the native coin through a precompile Foundry does not have, so the fork replaces the token's code with one that reads and
 * moves the same native balances (contracts/test/ArcTradeOrders.ForkMainnet.t.sol, ForkUSDC). Everything else is the chain as it is. What
 * this therefore does not prove: the behaviour of the real USDC contract itself (its blocklist, for one).
 */
import { spawnSync } from 'node:child_process'
import { createPublicClient, http, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { arc } from 'viem/chains'
import { assertSwapMatchesRequest, type SwapQuote, type SwapQuoteRequest } from '../src/trading/aggregator'

const RPC = process.env.MAINNET_RPC_URL?.trim() || 'https://rpc.mainnet.arc.io'
const KYBER = 'https://aggregator-api.kyberswap.com/arc/api/v1'
const ROUTER = '0x6131B5fae19EA4f9D964eAc0408E4408b66337b5'
const USDC: Address = '0x3600000000000000000000000000000000000000'
const EURC: Address = '0xbEf5f6d51CB62b58e6A8f77868681825C6fe21c1'
/** Fixed in the forge test, so calldata can name the order contract before it exists. */
const ORDERS: Address = '0x7a19e9c0C2d7fE1B3f4f1Fa04bD39B2e06A4C5d1'
const SLIPPAGE_BPS = 100

// Fresh random addresses: KyberSwap refuses well-known test accounts as wallets.
const user = privateKeyToAccount(generatePrivateKey()).address
const keeper = privateKeyToAccount(generatePrivateKey()).address
const headers = { 'x-client-id': 'fork-test', accept: 'application/json', 'content-type': 'application/json' }

async function build(tokenIn: Address, tokenOut: Address, amountIn: bigint, sender: Address, recipient: Address) {
  const q = new URLSearchParams({ tokenIn, tokenOut, amountIn: String(amountIn), excludeRFQSources: 'true' })
  const route = (await (await fetch(`${KYBER}/routes?${q}`, { headers })).json()) as { code: number; message?: string; data?: { routeSummary: unknown; routerAddress: string } }
  if (route.code !== 0 || !route.data) throw new Error(`no route ${tokenIn} to ${tokenOut}: ${route.message}`)
  // A far deadline: the fork jumps an hour for the config delay, and the DCA test another.
  const body = JSON.stringify({ routeSummary: route.data.routeSummary, sender, recipient, slippageTolerance: SLIPPAGE_BPS, deadline: Math.floor(Date.now() / 1000) + 86_400 })
  const built = (await (await fetch(`${KYBER}/route/build`, { method: 'POST', headers, body })).json()) as { code: number; message?: string; data?: { data: Hex; routerAddress: string; amountOut: string } }
  if (built.code !== 0 || !built.data) throw new Error(`build failed: ${built.message}`)
  if (built.data.routerAddress.toLowerCase() !== ROUTER.toLowerCase()) throw new Error(`unexpected router ${built.data.routerAddress}`)
  return { data: built.data.data, amountOut: BigInt(built.data.amountOut) }
}

/** The check the browser runs before it signs, on the calldata KyberSwap returned just now. */
function browserAccepts(label: string, sellToken: Address, buyToken: Address, sellAmount: bigint, built: { data: Hex; amountOut: bigint }) {
  const req: SwapQuoteRequest = { chainId: arc.id, sellToken, buyToken, sellAmount, taker: user, slippageBps: SLIPPAGE_BPS }
  const quote: SwapQuote = {
    buyAmount: built.amountOut, sellAmount, minBuyAmount: 0n, route: [], networkFeeNative: null, allowanceSpender: null, allowanceActual: null,
    transaction: { to: ROUTER, data: built.data, value: 0n, gas: null },
  }
  assertSwapMatchesRequest(req, quote)
  console.log(`  ok    the browser's calldata check accepts the live ${label}`)
}

const chain = createPublicClient({ chain: arc, transport: http(RPC, { timeout: 20_000 }) })
if ((await chain.getChainId()) !== arc.id) throw new Error(`${RPC} is not Arc mainnet`)

console.log('Fetching live KyberSwap calldata')
const marketBuy = await build(USDC, EURC, 100_000_000n, user, user)
const marketSell = await build(EURC, USDC, 8_000_000n, user, user)
browserAccepts('market buy', USDC, EURC, 100_000_000n, marketBuy)
browserAccepts('market sell', EURC, USDC, 8_000_000n, marketSell)
// What the contract pays the router for a 10 USDC buy: less the 0.10% protocol fee and the 0.01 USDC keeper fee.
const buy = await build(USDC, EURC, 9_980_000n, ORDERS, ORDERS)
const sell = await build(EURC, USDC, 8_000_000n, ORDERS, ORDERS)
const evil = await build(USDC, EURC, 9_980_000n, ORDERS, keeper)
const block = await chain.getBlockNumber()

console.log(`Running the scenarios on a fork at block ${block}`)
const forge = process.env.FORGE?.trim() || 'forge'
const run = spawnSync(forge, ['test', '--match-contract', 'ArcTradeOrdersForkMainnetTest', '-vv'], {
  stdio: 'inherit',
  env: {
    ...process.env,
    FORK_E2E: 'true', FORK_RPC: RPC, FORK_BLOCK: String(block), FORK_USER: user, FORK_KEEPER: keeper,
    FORK_MARKET_BUY: marketBuy.data, FORK_MARKET_SELL: marketSell.data, FORK_BUY: buy.data, FORK_SELL: sell.data, FORK_EVIL: evil.data,
  },
})
if (run.error) throw run.error
process.exit(run.status ?? 1)
