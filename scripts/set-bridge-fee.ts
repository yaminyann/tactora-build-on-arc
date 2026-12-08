/**
 * Sets the platform fee of the deployed ArcBridgeReceiver on Arc Testnet (owner only, one transaction, no redeploy).
 *   bun --env-file=.env.stack run scripts/set-bridge-fee.ts 0      (0 = free bridge)
 * Needs TESTNET_DEPLOYER_PRIVATE_KEY (the receiver's owner). Prints the fee before and after.
 */
import { createPublicClient, createWalletClient, http, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { bridgeReceiverAbi } from '../src/trading/bridgeReceiverAbi'
import harness from '../src/trading/testnet-harness.json'

const bps = Number(process.argv[2])
if (!Number.isInteger(bps) || bps < 0 || bps > 100) throw new Error('usage: set-bridge-fee.ts <0..100 basis points>')
const receiver = (process.env.VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET ?? (harness as { bridgeReceiver?: string }).bridgeReceiver) as Address
const key = process.env.TESTNET_DEPLOYER_PRIVATE_KEY as Hex
if (!receiver || !key) throw new Error('needs the receiver address and TESTNET_DEPLOYER_PRIVATE_KEY')
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const wallet = createWalletClient({ account: privateKeyToAccount(key), chain: arcTestnet, transport: http(rpc) })
const read = () => pub.readContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'feeBps' })
console.log('receiver', receiver, 'fee before', await read(), 'bps')
if ((await read()) !== bps) {
  const hash = await wallet.writeContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'setFeeBps', args: [bps] })
  await pub.waitForTransactionReceipt({ hash })
  console.log('tx', hash)
}
console.log('fee after', await read(), 'bps')
