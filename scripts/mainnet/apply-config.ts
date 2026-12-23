/**
 * Applies the settings that scripts/mainnet/deploy.ts queued on the mainnet order contract, once their timelock has passed. Safe to run
 * repeatedly: applied (or cancelled) entries are skipped. It finds the queued changes from the contract's own events, so it also works when
 * the owner queued them by hand from a multisig.
 *
 *   bun run scripts/mainnet/apply-config.ts                                    lists what is queued and what is ready
 *   MAINNET_DEPLOYER_PRIVATE_KEY=0x... MAINNET_CONFIRM=APPLY_ON_MAINNET bun run scripts/mainnet/apply-config.ts --broadcast
 *
 * The key must be the contract owner's (applyConfig is an owner function). When the owner is a multisig, run it without --broadcast: it prints
 * each ready change as calldata for the multisig to send. A change can be applied from its ETA until 14 days later; after that it must be queued again.
 */
import { readFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, encodeFunctionData, http, parseAbi, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arc } from 'viem/chains'
import { ordersAbi } from '../../src/trading/ordersAbi'

const broadcast = process.argv.includes('--broadcast')
const rec = JSON.parse(readFileSync(process.env.MAINNET_OUT_FILE?.trim() || 'deploy/mainnet-deployment.json', 'utf8')) as { orders: { address: Address; block: number } }
const rpc = process.env.MAINNET_RPC_URL?.trim() || 'https://rpc.mainnet.arc.io'
const client = createPublicClient({ chain: arc, transport: http(rpc, { timeout: 15_000 }) }) as PublicClient
const orders = rec.orders.address

const queuedEvents = parseAbi([
  'event ConfigQueued(bytes32 indexed changeId, uint256 eta, address subject, address feed, uint32 maxStaleness, bool isToken, bool allowed)',
  'event ParamQueued(bytes32 indexed changeId, uint256 eta, uint8 kind, uint256 value)',
])
const head = await client.getBlockNumber()
const found = new Map<Hex, { eta: number; what: string }>()
// Arc's public RPC refuses a log range above 10,000 blocks.
const STEP = 10_000n
for (let from = BigInt(rec.orders.block); from <= head; from += STEP) {
  const to = from + STEP - 1n > head ? head : from + STEP - 1n
  const logs = await client.getLogs({ address: orders, events: queuedEvents, fromBlock: from, toBlock: to })
  for (const l of logs) {
    const a = l.args as Record<string, unknown>
    const what = 'isToken' in a ? (a.isToken ? `feed for ${String(a.subject)}` : `swap target ${String(a.subject)} ${a.allowed ? 'allowed' : 'removed'}`) : `parameter ${String(a.kind)} = ${String(a.value)}`
    found.set(a.changeId as Hex, { eta: Number(a.eta), what })
  }
}
if (found.size === 0) {
  console.log('Nothing was queued on this contract.')
  process.exit(0)
}

const key = process.env.MAINNET_DEPLOYER_PRIVATE_KEY as Hex | undefined
if (broadcast && (!key || process.env.MAINNET_CONFIRM !== 'APPLY_ON_MAINNET')) {
  console.error('--broadcast needs MAINNET_DEPLOYER_PRIVATE_KEY (the owner key) and MAINNET_CONFIRM=APPLY_ON_MAINNET')
  process.exit(1)
}
const wallet = broadcast && key ? createWalletClient({ account: privateKeyToAccount(key), chain: arc, transport: http(rpc, { timeout: 30_000 }) }) : null
// The contract judges a change by block time, so that is the clock that matters here too.
const now = Number((await client.getBlock()).timestamp)
let ready = 0
for (const [changeId, q] of found) {
  const eta = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'pendingConfigEta', args: [changeId] })
  if (eta === 0n) {
    console.log(`done      ${q.what}`)
    continue
  }
  if (now < Number(eta)) {
    console.log(`waiting   ${q.what}: ${Math.ceil((Number(eta) - now) / 3600)} h left`)
    continue
  }
  ready++
  if (wallet) {
    const hash = await wallet.writeContract({ address: orders, abi: ordersAbi, functionName: 'applyConfig', args: [changeId] })
    await client.waitForTransactionReceipt({ hash })
    console.log(`applied   ${q.what} (${hash})`)
  } else {
    console.log(`READY     ${q.what}\n          to ${orders}\n          data ${encodeFunctionData({ abi: ordersAbi, functionName: 'applyConfig', args: [changeId] })}`)
  }
}
if (ready === 0) console.log('\nNothing is ready yet.')

// What the contract charges and allows right now, read from the chain: compare it with deploy/mainnet-config.json.
const live = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'protocolConfig' })
console.log('\nLive settings on the order contract:')
console.log(`  protocol fee ${live.platformFeeBps / 100}%, percentage keeper fee ${live.keeperFeeBps / 100}%, flat keeper fee ${Number(live.keeperFlatFee) / 1e6} USDC`)
console.log(`  minimum order ${Number(live.minOrderQuote) / 1e6} USDC, config delay ${live.configDelay / 3600} h, paused ${live.paused}`)
console.log(`  treasury ${live.treasury}`)
