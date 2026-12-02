/**
 * Deploys the v3 order contract to Arc Testnet next to the existing harness (test tokens, test feeds and test
 * routers are reused) and prepares it the way production will be run:
 *
 *   - queues the oracle feeds and swap targets (timelocked, one hour here);
 *   - queues the protocol fee (TESTNET_PROTOCOL_FEE_BPS, default 10 = 0.10%) behind the same timelock;
 *   - queues the flat keeper fee in USDC (TESTNET_KEEPER_FLAT_FEE in USDC units, default 10000 = 0.01 USDC) behind the timelock;
 *   - sets the treasury (TESTNET_TREASURY, default the deployer) and lowers the percentage keeper fee at once
 *     (TESTNET_KEEPER_FEE_BPS, default 0; lowering needs no queue);
 *   - sets the minimum order size (TESTNET_MIN_ORDER in USDC, default 0.1; the mainnet plan is 1);
 *   - records the deployment in src/trading/testnet-harness.json. The v2 contract stays in the record as `ordersV2`.
 *
 *   bun --env-file=.env.stack run server/testnet/deploy-orders-v3.ts
 *   ... wait for the config delay ...
 *   bun --env-file=.env.stack run server/testnet/apply-config.ts
 *
 * Needs TESTNET_DEPLOYER_PRIVATE_KEY and `forge build`. Testnet only. v3 is unaudited.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { createPublicClient, createWalletClient, http, isAddress, parseUnits, type Abi, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { getChain, getUsdc } from '../../src/onchain-facts'
import { ordersAbi } from '../../src/trading/ordersAbi'
import harness from '../../src/trading/testnet-harness.json'

const key = process.env.TESTNET_DEPLOYER_PRIVATE_KEY as Hex | undefined
if (!key) throw new Error('TESTNET_DEPLOYER_PRIVATE_KEY is not set')
const rpc = process.env.RPC_URL_Arc_Testnet ?? getChain(arcTestnet.id)?.rpcUrls[0]
const usdc = getUsdc(arcTestnet.id)?.address as Address | undefined
if (!rpc || !usdc) throw new Error('Arc Testnet facts missing')

const account = privateKeyToAccount(key)
const publicClient = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const wallet = createWalletClient({ account, chain: arcTestnet, transport: http(rpc) })
const h = harness as Record<string, unknown> & { orders: Address; ordersDeployTx: Hex; routerB?: Address; router: Address; usdcFeed: Address; assets: { symbol: string; address: Address; feed: Address }[] }

// A second run would replace a live deployment, so it needs TESTNET_REDEPLOY=true. The one it replaces is kept as `ordersPrevious`.
if ((h as { ordersV2?: Address }).ordersV2 && process.env.TESTNET_REDEPLOY !== 'true') {
  console.log('v3 is already recorded in the harness file; set TESTNET_REDEPLOY=true to deploy a new one')
  process.exit(0)
}

const treasury = (process.env.TESTNET_TREASURY ?? account.address) as Address
if (!isAddress(treasury)) throw new Error('TESTNET_TREASURY is not an address')
const protocolFeeBps = Number(process.env.TESTNET_PROTOCOL_FEE_BPS ?? 10)
const keeperFeeBps = Number(process.env.TESTNET_KEEPER_FEE_BPS ?? 0)
const keeperFlatFee = BigInt(process.env.TESTNET_KEEPER_FLAT_FEE ?? 10_000)
if (keeperFlatFee < 0n || keeperFlatFee > 1_000_000n) throw new Error('TESTNET_KEEPER_FLAT_FEE must be 0 to 1,000,000 (USDC units, 1 USDC at most)')
if (!Number.isInteger(protocolFeeBps) || protocolFeeBps < 1 || protocolFeeBps > 300) throw new Error('TESTNET_PROTOCOL_FEE_BPS must be 1 to 300')
if (!Number.isInteger(keeperFeeBps) || keeperFeeBps < 0 || keeperFeeBps > 10) throw new Error('TESTNET_KEEPER_FEE_BPS must be 0 to 10 (it can only be lowered here)')

const art = JSON.parse(await readFile('contracts/out/ArcTradeOrders.sol/ArcTradeOrders.json', 'utf8')) as { abi: Abi; bytecode: { object: Hex } }

const deployHash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [account.address, usdc, 3600] })
const deployed = await publicClient.waitForTransactionReceipt({ hash: deployHash })
if (!deployed.contractAddress) throw new Error('deploy failed')
const orders = deployed.contractAddress
console.log(`ArcTradeOrders v3 -> ${orders} (deploy tx ${deployHash})`)

async function send(functionName: string, args: unknown[]) {
  const hash = await wallet.writeContract({ address: orders, abi: ordersAbi as Abi, functionName, args } as never)
  return publicClient.waitForTransactionReceipt({ hash })
}

const queued: { label: string; changeId: Hex; eta: number }[] = []
async function queue(label: string, functionName: string, args: unknown[], event: 'ConfigQueued' | 'ParamQueued') {
  const receipt = await send(functionName, args)
  const ev = (ordersAbi as readonly { type: string; name?: string }[]).find((x) => x.type === 'event' && x.name === event)
  const logs = await publicClient.getLogs({ address: orders, event: ev as never, fromBlock: receipt.blockNumber, toBlock: receipt.blockNumber })
  const a = (logs[logs.length - 1] as unknown as { args: { changeId: Hex; eta: bigint } }).args
  queued.push({ label, changeId: a.changeId, eta: Number(a.eta) })
  console.log(`queued ${label}`)
}

await queue('USDC feed', 'queueTokenConfig', [usdc, h.usdcFeed, 172800], 'ConfigQueued')
for (const a of h.assets) await queue(`${a.symbol} feed`, 'queueTokenConfig', [a.address, a.feed, 172800], 'ConfigQueued')
await queue('swap router', 'queueSwapTarget', [h.router, true], 'ConfigQueued')
if (h.routerB) await queue('swap router B', 'queueSwapTarget', [h.routerB, true], 'ConfigQueued')
await queue(`protocol fee ${protocolFeeBps / 100}%`, 'queueParam', [2, protocolFeeBps], 'ParamQueued')
if (keeperFlatFee > 0n) await queue(`flat keeper fee ${Number(keeperFlatFee) / 1e6} USDC`, 'queueParam', [4, keeperFlatFee], 'ParamQueued')

await send('setTreasury', [treasury])
console.log(`treasury set to ${treasury}`)
await send('setKeeperFeeBps', [keeperFeeBps])
console.log(`percentage keeper fee set to ${keeperFeeBps / 100}%`)
// Dust floor. 0.1 USDC leaves tiny end-to-end test amounts valid; 1 USDC mirrors the mainnet plan.
const minOrder = process.env.TESTNET_MIN_ORDER ?? '0.1'
if (!/^[0-9]+(.[0-9]{1,6})?$/.test(minOrder)) throw new Error('TESTNET_MIN_ORDER must be a USDC amount such as 1 or 0.1')
await send('setMinOrderQuote', [parseUnits(minOrder, 6)])
console.log(`minimum order size set to ${minOrder} USDC`)

const redeploy = Boolean((h as { ordersV2?: Address }).ordersV2)
const next = {
  ...h,
  ...(redeploy ? { ordersPrevious: h.orders, ordersPreviousDeployTx: h.ordersDeployTx } : { ordersV2: h.orders, ordersV2DeployTx: h.ordersDeployTx }),
  orders, ordersDeployTx: deployHash,
  treasury,
  queuedConfig: queued,
  deployedAt: new Date().toISOString(),
}
await writeFile('src/trading/testnet-harness.json', JSON.stringify(next, null, 2) + '\n')
console.log(`recorded. Apply the config after ${new Date(Math.max(...queued.map((q) => q.eta)) * 1000).toISOString()}: bun --env-file=.env.stack run server/testnet/apply-config.ts`)
