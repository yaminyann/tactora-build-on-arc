/**
 * Deploys ArcBridgeReceiver to Arc Testnet: the contract that finishes a CCTP deposit, takes the owner-set platform fee in USDC and
 * pays the depositor the rest (see contracts/ArcBridgeReceiver.sol and docs/bridge.md).
 *
 *   bun --env-file=.env.stack run server/testnet/deploy-bridge-receiver.ts
 *
 * Settings (all optional): TESTNET_BRIDGE_FEE_BPS (default 10 = 0.10%, at most 100), TESTNET_TREASURY (default: the harness treasury,
 * then the deployer). The owner is the deployer key; the fee can be changed later with `setFeeBps` from that key, no redeploy.
 * Records the address in src/trading/testnet-harness.json as `bridgeReceiver`. The app and the relayer follow
 * VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET, which you set yourself. Needs TESTNET_DEPLOYER_PRIVATE_KEY and `forge build`. Testnet only.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { createPublicClient, createWalletClient, http, isAddress, type Abi, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { ARC_CCTP } from '../../src/trading/cctp'
import { getChain, getUsdc } from '../../src/onchain-facts'
import harness from '../../src/trading/testnet-harness.json'

const key = process.env.TESTNET_DEPLOYER_PRIVATE_KEY as Hex | undefined
if (!key) throw new Error('TESTNET_DEPLOYER_PRIVATE_KEY is not set')
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || getChain(arcTestnet.id)?.rpcUrls[0]
const usdc = getUsdc(arcTestnet.id)?.address as Address | undefined
if (!rpc || !usdc) throw new Error('Arc Testnet facts missing')

const account = privateKeyToAccount(key)
const publicClient = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const wallet = createWalletClient({ account, chain: arcTestnet, transport: http(rpc) })
const h = harness as Record<string, unknown> & { treasury?: Address; bridgeReceiver?: Address }

if (h.bridgeReceiver && process.env.TESTNET_REDEPLOY !== 'true') {
  console.log(`A bridge receiver is already recorded (${h.bridgeReceiver}); set TESTNET_REDEPLOY=true to deploy another`)
  process.exit(0)
}
const treasury = (process.env.TESTNET_TREASURY ?? h.treasury ?? account.address) as Address
if (!isAddress(treasury)) throw new Error('the treasury is not an address')
const feeBps = Number(process.env.TESTNET_BRIDGE_FEE_BPS ?? 10)
if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 100) throw new Error('TESTNET_BRIDGE_FEE_BPS must be 0 to 100')

const art = JSON.parse(await readFile('contracts/out/ArcBridgeReceiver.sol/ArcBridgeReceiver.json', 'utf8')) as { abi: Abi; bytecode: { object: Hex } }
const hash = await wallet.deployContract({ abi: art.abi, bytecode: art.bytecode.object, args: [account.address, usdc, ARC_CCTP.testnet.messageTransmitter, treasury, feeBps] })
const done = await publicClient.waitForTransactionReceipt({ hash })
if (!done.contractAddress) throw new Error('deploy failed')
console.log(`ArcBridgeReceiver -> ${done.contractAddress} (tx ${hash}), owner ${account.address}, treasury ${treasury}, fee ${feeBps / 100}%`)

// The deployment block is where the admin ledger starts reading the receiver's events. A replaced receiver stays in the record.
const next = {
  ...h,
  ...(h.bridgeReceiver ? { bridgeReceiverPrevious: h.bridgeReceiver, bridgeReceiverPreviousDeployTx: (h as { bridgeReceiverDeployTx?: Hex }).bridgeReceiverDeployTx } : {}),
  bridgeReceiver: done.contractAddress,
  bridgeReceiverDeployTx: hash,
  bridgeReceiverDeployBlock: Number(done.blockNumber),
}
await writeFile('src/trading/testnet-harness.json', JSON.stringify(next, null, 2) + '\n')
console.log(`recorded in src/trading/testnet-harness.json (block ${done.blockNumber}). To switch the app and the admin ledger to it, set:`)
console.log(`  VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET=${done.contractAddress}`)
console.log(`  VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_TESTNET=${hash}`)
