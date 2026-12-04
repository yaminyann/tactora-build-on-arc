/**
 * Live check of the admin bridge ledger on Arc Testnet, with the harness deployer key (testnet only, a few cents of gas):
 *   bun --env-file=.env.stack run scripts/verify-bridge-stats.ts
 * Circle's attestation cannot be forged, so a real deposit needs funds on a source chain. This script stands up the same receiver with a
 * stand-in for Circle's transmitter and a stand-in USDC (the Foundry mocks), finishes four deposits on the real chain (two depositors, two
 * fee levels) and reads them back with the module the admin panel uses, comparing every total with what was sent. Writes the receiver and
 * its deployment transaction to .bridge-fixture.json, so scripts/verify-admin-bridge.ts can show the same data in the admin screen.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { concat, createPublicClient, createWalletClient, encodeAbiParameters, http, pad, toHex, type Abi, type Address, type Hex } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { arcTestnet } from 'viem/chains'
import { bridgeReceiverAbi } from '../src/trading/bridgeReceiverAbi'
import { BridgeStats } from '../server/bridge-stats'

const key = process.env.TESTNET_DEPLOYER_PRIVATE_KEY as Hex | undefined
if (!key) throw new Error('TESTNET_DEPLOYER_PRIVATE_KEY is not set')
const rpc = (process.env.RPC_URL_Arc_Testnet ?? '').split(',')[0].trim() || 'https://rpc.testnet.arc.io'
const pub = createPublicClient({ chain: arcTestnet, transport: http(rpc) })
const owner = privateKeyToAccount(key)
const wallet = createWalletClient({ account: owner, chain: arcTestnet, transport: http(rpc) })
let failures = 0
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' (' + detail + ')' : ''}`)
  if (!ok) failures++
}
const art = async (file: string, name: string) => JSON.parse(await readFile(`contracts/out/${file}/${name}.json`, 'utf8')) as { abi: Abi; bytecode: { object: Hex } }
const deploy = async (a: { abi: Abi; bytecode: { object: Hex } }, args: unknown[]) => {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args })
  const r = await pub.waitForTransactionReceipt({ hash })
  if (!r.contractAddress) throw new Error('deploy failed')
  return { address: r.contractAddress, hash, block: r.blockNumber }
}
const send = async (address: Address, abi: Abi, functionName: string, args: unknown[]) => {
  const hash = await wallet.writeContract({ address, abi, functionName, args } as never)
  return pub.waitForTransactionReceipt({ hash })
}

const usdc = await deploy(await art('ArcTradeMocks.sol', 'MockERC20'), ['Stand-in USDC', 'sUSDC', 6])
const transmitter = await deploy(await art('ArcBridgeReceiver.t.sol', 'MockTransmitter'), [usdc.address])
const treasury = privateKeyToAccount(generatePrivateKey()).address
const receiver = await deploy(await art('ArcBridgeReceiver.sol', 'ArcBridgeReceiver'), [owner.address, usdc.address, transmitter.address, treasury, 10])
console.log('fixture receiver', receiver.address, 'block', receiver.block)

const alice = privateKeyToAccount(generatePrivateKey()).address
const bob = privateKeyToAccount(generatePrivateKey()).address
let nonce = 0
const self32 = pad(receiver.address, { size: 32 })
/** A CCTP V2 burn message for the receiver: 148-byte header, 228-byte burn body, then the hook data. */
const message = (to: Address, amount: bigint, circleFee: bigint, maxFeeBps: number): Hex => {
  nonce += 1
  const header = concat([toHex(1, { size: 4 }), toHex(6, { size: 4 }), toHex(26, { size: 4 }), pad(toHex(Date.now() * 1000 + nonce), { size: 32 }), pad('0x1111', { size: 32 }), pad('0x2222', { size: 32 }), self32, toHex(1000, { size: 4 }), toHex(1000, { size: 4 })])
  const body = concat([toHex(1, { size: 4 }), pad('0x3333', { size: 32 }), self32, pad(toHex(amount), { size: 32 }), pad('0x4444', { size: 32 }), pad(toHex(circleFee), { size: 32 }), pad(toHex(circleFee), { size: 32 }), pad('0x00', { size: 32 })])
  return concat([header, body, encodeAbiParameters([{ type: 'address' }, { type: 'uint16' }], [to, maxFeeBps])])
}
const finish = (to: Address, amount: bigint, circleFee: bigint, cap: number) => send(receiver.address, bridgeReceiverAbi as Abi, 'finish', [message(to, amount, circleFee, cap), '0x1234'])

// four deposits: alice 100 and 40 at 0.10%, then the owner raises the fee to 0.25% and bob 60 and alice 10 follow
await finish(alice, 100_000_000n, 32_500n, 100) // Circle took 0.0325, so 99.9675 is minted
await finish(alice, 40_000_000n, 0n, 100)
await send(receiver.address, bridgeReceiverAbi as Abi, 'setFeeBps', [25])
await finish(bob, 60_000_000n, 0n, 100)
await finish(alice, 10_000_000n, 0n, 10) // this one was shown 0.10% and is charged that, not the new 0.25%

const feeOf = (minted: bigint, bps: bigint) => (minted * bps) / 10_000n
const m1 = 99_967_500n
const expected = { minted: m1 + 40_000_000n + 60_000_000n + 10_000_000n, fee: feeOf(m1, 10n) + feeOf(40_000_000n, 10n) + feeOf(60_000_000n, 25n) + feeOf(10_000_000n, 10n) }

const stats = new BridgeStats('arc-testnet', {
  client: pub as never,
  file: null,
  env: { VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET: receiver.address, VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_TESTNET: receiver.hash },
})
const v = await stats.view(30)
const s = v.summary!
check('the ledger found all four deposits on the real chain', s.deposits === 4, String(s.deposits))
check('two depositors', s.users === 2)
check('the volume is what Circle minted, to the unit', BigInt(s.mintedUnits) === expected.minted, `${s.mintedUnits} vs ${expected.minted}`)
check('the fees are exactly what each deposit was charged, to the unit', BigInt(s.feeUnits) === expected.fee, `${s.feeUnits} vs ${expected.fee}`)
check('fees plus what depositors received add up to the volume', BigInt(s.feeUnits) + BigInt(s.netUnits) === BigInt(s.mintedUnits))
check('the treasury really holds exactly those fees', (await pub.readContract({ address: usdc.address, abi: (await art('ArcTradeMocks.sol', 'MockERC20')).abi, functionName: 'balanceOf', args: [treasury] })) === expected.fee)
check('the fee levels are told apart: three deposits at 0.10% and one at 0.25%', s.byFee.length === 2 && s.byFee[0].feeBps === 10 && s.byFee[0].deposits === 3 && s.byFee[1].feeBps === 25 && s.byFee[1].deposits === 1, JSON.stringify(s.byFee))
check('alice is the top depositor', s.top[0].address.toLowerCase() === alice.toLowerCase() && s.top[0].deposits === 3)
check('the deposits carry the real block times, newest first, all today', s.recent.length === 4 && s.recent.every((d) => Math.abs(d.time - Date.now() / 1000) < 600) && s.recent[0].time >= s.recent[3].time)
check('the contract settings are read back: fee 0.25%, ceiling 1%, owner and treasury', v.config?.feeBps === 25 && v.config.maxFeeBps === 100 && v.config.owner.toLowerCase() === owner.address.toLowerCase() && v.config.treasury.toLowerCase() === treasury.toLowerCase(), JSON.stringify(v.config))
check('the scan started at the deployment block and is caught up', v.scan.from === Number(receiver.block) && v.scan.lagBlocks !== null && v.scan.lagBlocks <= 2 && v.scan.error === null, JSON.stringify(v.scan))
const again = await stats.view(30)
check('looking again finds nothing new and the same totals', again.summary?.deposits === 4 && again.scan.next === v.scan.next)

await writeFile('.bridge-fixture.json', JSON.stringify({ receiver: receiver.address, deployTx: receiver.hash, deployBlock: Number(receiver.block), alice, bob, treasury }, null, 2))
console.log(failures === 0 ? 'ALL PASSED' : `${failures} FAILED`)
process.exit(failures === 0 ? 0 : 1)
