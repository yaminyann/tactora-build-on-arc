/**
 * Live check of the deployed ArcBridgeReceiver on Arc Testnet, with the harness deployer key (the contract's owner):
 *   bun --env-file=.env.stack run scripts/verify-bridge-receiver.ts
 * It proves, on the chain, that (1) the owner changes the fee without a redeploy and puts it back, (2) the ceiling and the owner
 * check hold, and (3) `finish` reaches Circle's real MessageTransmitter (a made-up message is refused there, so no USDC can be
 * conjured). A real deposit needs funds on a source chain; Circle's attestation cannot be forged, so that step is covered by the
 * Foundry tests with a transmitter stand-in (contracts/test/ArcBridgeReceiver.t.sol).
 */
import { concat, createPublicClient, createWalletClient, encodeAbiParameters, http, pad, toHex, type Abi, type Address, type Hex } from 'viem'
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { bridgeReceiverAbi } from '../src/trading/bridgeReceiverAbi'
const looseReceiverAbi: Abi = bridgeReceiverAbi
import { ARC_CCTP } from '../src/trading/cctp'
import harness from '../src/trading/testnet-harness.json'

const receiver = (process.env.VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET ?? (harness as { bridgeReceiver?: string }).bridgeReceiver) as Address
const key = process.env.TESTNET_DEPLOYER_PRIVATE_KEY as Hex
if (!receiver || !key) throw new Error('needs the receiver address and TESTNET_DEPLOYER_PRIVATE_KEY')
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const owner = privateKeyToAccount(key)
const wallet = createWalletClient({ account: owner, chain: arcTestnet, transport: http(rpc) })
let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail.slice(0, 160) + ')' : ''}`)
  if (!ok) failures++
}
const read = (fn: string) => pub.readContract({ address: receiver, abi: looseReceiverAbi, functionName: fn })
const sets = async (bps: number) => {
  const hash = await wallet.writeContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'setFeeBps', args: [bps] })
  await pub.waitForTransactionReceipt({ hash })
}
const refused = async (fn: () => Promise<unknown>) => fn().then(() => false, () => true)

check('the contract is owned by the deployer key', ((await read('owner')) as string).toLowerCase() === owner.address.toLowerCase())
check('it points at Circle\'s MessageTransmitter and Arc USDC', ((await read('transmitter')) as string).toLowerCase() === ARC_CCTP.testnet.messageTransmitter.toLowerCase() && ((await read('usdc')) as string).toLowerCase() === '0x3600000000000000000000000000000000000000')
check('the fee ceiling is 1% and fixed in the code', Number(await read('MAX_FEE_BPS')) === 100)
const original = Number(await read('feeBps'))
console.log(`  fee now ${original} bps`)

const next = original === 25 ? 30 : 25
await sets(next)
check('the owner changed the fee on the live contract without a redeploy', Number(await read('feeBps')) === next, `${original} -> ${next} bps`)
check('a fee above the ceiling is refused', await refused(() => pub.simulateContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'setFeeBps', args: [101], account: owner })))
const stranger = privateKeyToAccount(generatePrivateKey())
check('anyone else cannot change it', await refused(() => pub.simulateContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'setFeeBps', args: [1], account: stranger })))
await sets(original)
check('the fee was put back', Number(await read('feeBps')) === original)

// A well-formed deposit message with no Circle signature: the receiver accepts its shape and Circle's contract refuses it.
const self32 = pad(receiver, { size: 32 })
const header = concat([toHex(1, { size: 4 }), toHex(6, { size: 4 }), toHex(26, { size: 4 }), pad('0x01', { size: 32 }), pad('0x1111', { size: 32 }), pad('0x2222', { size: 32 }), self32, toHex(1000, { size: 4 }), toHex(1000, { size: 4 })])
const body = concat([toHex(1, { size: 4 }), pad('0x3333', { size: 32 }), self32, pad(toHex(5_000_000n), { size: 32 }), pad('0x4444', { size: 32 }), pad('0x00', { size: 32 }), pad('0x00', { size: 32 }), pad('0x00', { size: 32 })])
const hook = encodeAbiParameters([{ type: 'address' }, { type: 'uint16' }], [owner.address, 100])
const message = concat([header, body, hook])
const bogus = await pub.simulateContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'finish', args: [message, '0x1234'], account: stranger }).then(() => 'accepted', (e: Error) => e.message)
check('a made-up message is refused by Circle\'s MessageTransmitter, not by this contract\'s own checks', bogus !== 'accepted' && !/NotForThisContract|BadMessage/.test(bogus), bogus.split('\n')[0])
const wrongCaller = concat([header.replace(self32.slice(2), '0'.repeat(64)) as Hex, body, hook])
const refusedShape = await pub.simulateContract({ address: receiver, abi: bridgeReceiverAbi, functionName: 'finish', args: [wrongCaller, '0x1234'], account: stranger }).then(() => 'accepted', (e: Error) => e.message)
check('a message that does not name this contract as the caller is refused by it', /NotForThisContract/.test(refusedShape), refusedShape.split('\n')[0])

console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
