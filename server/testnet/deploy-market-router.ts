/**
 * Deploys the testnet market router (contracts/testnet/TestMarketRouter.sol), the stand-in for the aggregator that the browser's
 * market swaps use on Arc Testnet. Unlike the plain test routers it charges the platform fee the way KyberSwap does on mainnet:
 * only in USDC, paid straight to the fee wallet inside the swap. It then
 *
 *   - registers the same test price feeds as the other routers (USDC, tBTC, tETH, tSOL);
 *   - sets the fee (TESTNET_PROTOCOL_FEE_BPS, default 10 = 0.10%) and its receiver (TESTNET_TREASURY, default the deployer);
 *   - funds it, because it pays outputs from its own balance: USDC from the deployer (TESTNET_MARKET_USDC, default 12) and
 *     test tokens from the deployer's faucet (a wallet may hold at most ten times a faucet amount);
 *   - records it in src/trading/testnet-harness.json as \`marketRouter\`.
 *
 *   forge build
 *   TESTNET_TREASURY=0x<fee wallet> bun --env-file=.env.stack run server/testnet/deploy-market-router.ts
 *
 * Needs TESTNET_DEPLOYER_PRIVATE_KEY. Testnet only. Order executions by the keeper keep using the routers in the harness record.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { createPublicClient, createWalletClient, erc20Abi, http, isAddress, parseUnits, type Abi, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { getChain, getUsdc } from '../../src/onchain-facts'
import harness from '../../src/trading/testnet-harness.json'

const key = process.env.TESTNET_DEPLOYER_PRIVATE_KEY as Hex | undefined
if (!key) throw new Error('TESTNET_DEPLOYER_PRIVATE_KEY is not set')
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0]?.trim() || getChain(arcTestnet.id)?.rpcUrls[0]
const usdc = getUsdc(arcTestnet.id)?.address as Address | undefined
if (!rpc || !usdc) throw new Error('Arc Testnet facts missing')

const account = privateKeyToAccount(key)
const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const wallet = createWalletClient({ account, chain: arcTestnet, transport: http(rpc) })
const h = harness as Record<string, unknown> & { usdcFeed: Address; assets: { symbol: string; address: Address; feed: Address }[]; marketRouter?: Address }

if (h.marketRouter && process.env.TESTNET_REDEPLOY !== 'true') {
  console.log(`a market router is already recorded (${h.marketRouter}); set TESTNET_REDEPLOY=true to deploy another`)
  process.exit(0)
}

const treasury = (process.env.TESTNET_TREASURY ?? account.address) as Address
if (!isAddress(treasury)) throw new Error('TESTNET_TREASURY is not an address')
const feeBps = Number(process.env.TESTNET_PROTOCOL_FEE_BPS ?? 10)
if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 100) throw new Error('TESTNET_PROTOCOL_FEE_BPS must be 0 to 100')
const usdcFund = parseUnits(process.env.TESTNET_MARKET_USDC ?? '12', 6)

const art = JSON.parse(await readFile('contracts/out/TestMarketRouter.sol/TestMarketRouter.json', 'utf8')) as { abi: Abi; bytecode: { object: Hex } }
const wait = async (hash: Hex) => pub.waitForTransactionReceipt({ hash })

const deployHash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [account.address, usdc] })
const deployed = await wait(deployHash)
if (!deployed.contractAddress) throw new Error('deploy failed')
const router = deployed.contractAddress
console.log(`TestMarketRouter -> ${router} (deploy tx ${deployHash})`)

const call = async (functionName: string, args: unknown[]) => wait(await wallet.writeContract({ address: router, abi: art.abi, functionName, args } as never))
await call('setFeed', [usdc, h.usdcFeed])
for (const a of h.assets) await call('setFeed', [a.address, a.feed])
await call('setFee', [treasury, feeBps])
console.log(`fee ${feeBps / 100}% to ${treasury}`)

// USDC liquidity from the deployer.
if (usdcFund > 0n) {
  await wait(await wallet.writeContract({ address: usdc, abi: erc20Abi, functionName: 'transfer', args: [router, usdcFund] }))
  console.log(`router funded with ${Number(usdcFund) / 1e6} USDC`)
}

// Test token liquidity: the faucet gives a fixed amount per call, up to ten times that amount per wallet.
const faucetAbi = [
  { type: 'function', name: 'faucet', stateMutability: 'nonpayable', inputs: [], outputs: [] },
  { type: 'function', name: 'faucetAmount', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint256' }] },
] as const
for (const a of h.assets) {
  let calls = 0
  for (let i = 0; i < 10; i++) {
    try {
      await wait(await wallet.writeContract({ address: a.address, abi: faucetAbi, functionName: 'faucet' }))
      calls += 1
    } catch {
      break
    }
  }
  const bal = await pub.readContract({ address: a.address, abi: erc20Abi, functionName: 'balanceOf', args: [account.address] })
  if (bal > 0n) await wait(await wallet.writeContract({ address: a.address, abi: erc20Abi, functionName: 'transfer', args: [router, bal] }))
  console.log(`${a.symbol}: ${calls} faucet calls, ${bal} units moved to the router`)
}

const next = { ...h, marketRouter: router, marketRouterDeployTx: deployHash, marketFeeReceiver: treasury }
await writeFile('src/trading/testnet-harness.json', JSON.stringify(next, null, 2) + '\n')
console.log('recorded in src/trading/testnet-harness.json as marketRouter')
