/**
 * Deploys Tactora to Arc mainnet from deploy/mainnet-config.json: ArcForwarder, ArcTradeOrders (v4, gasless) and ArcBridgeReceiver, with
 * every setting from the file, and prints the environment lines to paste. YOU run it, with your key. Nothing in this repository runs it.
 *
 *   cp deploy/mainnet-config.example.json deploy/mainnet-config.json     (then fill every FILL_IN value)
 *   bun run scripts/mainnet/deploy.ts                                    DRY RUN: checks everything, sends nothing
 *   MAINNET_DEPLOYER_PRIVATE_KEY=0x... MAINNET_CONFIRM=DEPLOY_TO_MAINNET bun run scripts/mainnet/deploy.ts --broadcast
 *
 * The dry run needs no key. It checks that the RPC is Arc mainnet (5042), that USDC and Circle's CCTP contracts are where they should be,
 * that every Chainlink feed answers with a fresh price and sane decimals, that each contract's constructor would succeed (an eth_call of the
 * deployment) and that the order contract fits in 24,576 bytes. It lists what is still missing and exits 1 when something must be fixed.
 *
 * With --broadcast it deploys, then (only when the deployer IS the owner) queues the timelocked settings and sets the instant ones. When the
 * owner is another wallet, such as a multisig, it prints each owner transaction as calldata for you to send from that wallet. After
 * configDelaySeconds run scripts/mainnet/apply-config.ts. Writes deploy/mainnet-deployment.json (git-ignored). The deployer key pays gas in
 * USDC and needs no other role after this: set the owner to the wallet that should control the contracts.
 *
 * The owner is fixed by the constructors and cannot be corrected afterwards, so a broadcast refuses an owner that is not a Safe unless
 * MAINNET_ALLOW_NON_SAFE_OWNER=yes.
 *
 * Env: MAINNET_RPC_URL (optional, see ./rpc.ts for what applies without it), MAINNET_DEPLOYER_PRIVATE_KEY, MAINNET_CONFIRM,
 * MAINNET_ALLOW_NON_SAFE_OWNER. For a rehearsal against a local fork: MAINNET_CONFIG_FILE and MAINNET_OUT_FILE keep its inputs and
 * outputs away from the real ones.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { createPublicClient, createWalletClient, decodeEventLog, encodeDeployData, erc20Abi, formatUnits, parseAbi, parseUnits, type Abi, type Address, type Hex, type PublicClient } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { arc } from 'viem/chains'
import { ARC_CCTP } from '../../src/trading/cctp'
import { ordersAbi } from '../../src/trading/ordersAbi'
import { codeFingerprint, type ImmutableRefs } from './bytecode'
import { ownerPlan, parseConfig, USDC, type MainnetConfig, type OwnerCall } from './config'
import { mainnetRpc } from './rpc'

const CONFIG_FILE = process.env.MAINNET_CONFIG_FILE?.trim() || 'deploy/mainnet-config.json'
const OUT_FILE = process.env.MAINNET_OUT_FILE?.trim() || 'deploy/mainnet-deployment.json'
const MAX_RUNTIME = 24_576
/** Gas allowed for each owner transaction in the estimate. A fork rehearsal used 31k to 150k. */
const OWNER_CALL_GAS = 200_000n
/** Fund the deployer with this many times the estimate, and never with less than the floor (USDC). */
const FUNDING_MULTIPLE = 3
/** The heaviest order fill measured on the fork (an OCO leg), with its swap calldata. */
const HEAVIEST_FILL_GAS = 633_000n
/** The app's default slippage. A triggered order pays both fees out of this room. */
const DEFAULT_SLIPPAGE_BPS = 50
const FUNDING_FLOOR = 2
const broadcast = process.argv.includes('--broadcast')

let problems = 0
const ok = (m: string) => console.log(`  ok    ${m}`)
const warn = (m: string) => console.log(`  WARN  ${m}`)
const bad = (m: string) => {
  problems++
  console.log(`  FAIL  ${m}`)
}

const feedAbi = [
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
  { type: 'function', name: 'description', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'latestRoundData', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint80' }, { type: 'int256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint80' }] },
] as const

const art = (file: string, name: string) => {
  const p = `contracts/out/${file}.sol/${name}.json`
  if (!existsSync(p)) throw new Error(`${p} is missing: run \`forge build\` first`)
  return JSON.parse(readFileSync(p, 'utf8')) as { abi: Abi; bytecode: { object: Hex }; deployedBytecode: { object: Hex; immutableReferences?: ImmutableRefs } }
}

console.log(`Tactora mainnet deployment: ${broadcast ? 'BROADCAST' : 'dry run, nothing is sent'}`)
if (!existsSync(CONFIG_FILE)) {
  console.error(`\n${CONFIG_FILE} does not exist. Copy deploy/mainnet-config.example.json to it and fill the FILL_IN values.`)
  process.exit(1)
}
console.log(`\nConfiguration (${CONFIG_FILE})`)
const parsed = parseConfig(JSON.parse(readFileSync(CONFIG_FILE, 'utf8')))
for (const w of parsed.warnings) warn(w)
for (const e of parsed.errors) bad(e)
if (!parsed.config) {
  console.log(`\n${problems} problem(s) in the configuration. Fix them and run again.`)
  process.exit(1)
}
const cfg: MainnetConfig = parsed.config
ok(`owner ${cfg.owner}, treasury ${cfg.treasury}`)
ok(`protocol fee ${cfg.protocolFeeBps / 100}%, flat keeper fee ${cfg.keeperFlatFeeUnits / 1e6} USDC, minimum order ${cfg.minOrderUsdc} USDC, bridge fee ${cfg.bridgeFeeBps / 100}%, config delay ${cfg.configDelaySeconds / 3600} h`)

const rpc = mainnetRpc()
const client = createPublicClient({ chain: arc, transport: rpc.transport }) as PublicClient
const safeAbi = parseAbi(['function getThreshold() view returns (uint256)', 'function getOwners() view returns (address[])'])

const key = process.env.MAINNET_DEPLOYER_PRIVATE_KEY as Hex | undefined
const deployer = key && /^0x[0-9a-fA-F]{64}$/.test(key) ? privateKeyToAccount(key) : undefined
if (broadcast && !deployer) bad('MAINNET_DEPLOYER_PRIVATE_KEY is not set (0x + 64 hex)')
if (broadcast && process.env.MAINNET_CONFIRM !== 'DEPLOY_TO_MAINNET') bad('set MAINNET_CONFIRM=DEPLOY_TO_MAINNET to confirm that this sends real transactions on Arc mainnet')
const sender: Address = deployer?.address ?? cfg.owner
const ownerIsDeployer = Boolean(deployer) && deployer!.address.toLowerCase() === cfg.owner.toLowerCase()

console.log('\nChain')
try {
  const id = await client.getChainId()
  if (id !== arc.id) bad(`${rpc.label} is chain ${id}, not Arc mainnet (${arc.id})`)
  else ok(`${rpc.label} is Arc mainnet (${id})`)
  const code = await client.getCode({ address: USDC })
  if (!code || code === '0x') bad('no contract at the USDC address')
  else ok('USDC found at its fixed address')
  const mt = await client.getCode({ address: ARC_CCTP.mainnet.messageTransmitter })
  if (!mt || mt === '0x') bad(`no contract at Circle's MessageTransmitter ${ARC_CCTP.mainnet.messageTransmitter}`)
  else ok("Circle's CCTP MessageTransmitter found")
  for (const t of cfg.swapTargets) {
    const c = await client.getCode({ address: t })
    if (!c || c === '0x') bad(`swap target ${t} has no code on Arc mainnet`)
    else ok(`swap target ${t} has code`)
  }
  const ownerCode = await client.getCode({ address: cfg.owner })
  const hasCode = Boolean(ownerCode && ownerCode !== '0x')
  let safe: { threshold: bigint; owners: number } | null = null
  if (hasCode) {
    try {
      const [threshold, owners] = await Promise.all([client.readContract({ address: cfg.owner, abi: safeAbi, functionName: 'getThreshold' }), client.readContract({ address: cfg.owner, abi: safeAbi, functionName: 'getOwners' })])
      safe = { threshold, owners: owners.length }
    } catch {
      /* not a Safe, or it could not be read: treated as not a Safe below */
    }
  }
  if (safe) {
    if (safe.threshold < 2n) warn(`the owner is a Safe that needs only ${safe.threshold} signature of ${safe.owners}: that is a single key in practice`)
    else ok(`the owner is a Safe needing ${safe.threshold} of ${safe.owners} signatures`)
  } else {
    // A mistyped address, or a Safe that was never created on Arc, would leave the contracts with an owner nobody controls.
    const what = hasCode ? 'a contract that does not answer like a Safe' : 'a single key, or an address with nothing on it'
    const message = `the owner ${cfg.owner} is ${what}. It is fixed at deploy, and whoever controls it controls fees, feeds and routers`
    if (broadcast && process.env.MAINNET_ALLOW_NON_SAFE_OWNER !== 'yes') bad(`${message}. If this is really the address you want, set MAINNET_ALLOW_NON_SAFE_OWNER=yes`)
    else warn(`${message}. A multisig is recommended`)
  }
  if (deployer) {
    const bal = Number(formatUnits(await client.getBalance({ address: deployer.address }), 18))
    if (broadcast && bal < 2) bad(`the deployer ${deployer.address} holds ${bal.toFixed(3)} USDC: fund it with at least 2 USDC for gas`)
    else ok(`deployer ${deployer.address} holds ${bal.toFixed(3)} USDC for gas`)
  }
} catch (e) {
  bad(`could not reach ${rpc.label}: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
}

console.log('\nChainlink feeds (each must answer with a fresh, positive price)')
const checkFeed = async (label: string, feed: Address, maxStaleness: number) => {
  try {
    const [dec, desc, round] = await Promise.all([client.readContract({ address: feed, abi: feedAbi, functionName: 'decimals' }), client.readContract({ address: feed, abi: feedAbi, functionName: 'description' }).catch(() => '?'), client.readContract({ address: feed, abi: feedAbi, functionName: 'latestRoundData' })])
    const price = Number(round[1]) / 10 ** Number(dec)
    const age = Math.floor(Date.now() / 1000) - Number(round[3])
    if (!(round[1] > 0n)) bad(`${label}: the feed returns a non-positive price`)
    else if (age > maxStaleness) bad(`${label}: the feed's last update is ${Math.round(age / 3600)} h old, older than maxStalenessSeconds (${maxStaleness})`)
    else ok(`${label}: ${desc}, ${dec} decimals, price ${price}, updated ${Math.round(age / 60)} min ago`)
  } catch {
    bad(`${label}: ${feed} did not answer like a Chainlink feed (decimals, latestRoundData). Check the address`)
  }
}
await checkFeed('USDC feed', cfg.usdcFeed, cfg.usdcMaxStalenessSeconds)
for (const t of cfg.tokens) await checkFeed(`${t.symbol} feed`, t.feed, t.maxStalenessSeconds)

console.log('\nContracts')
const fwd = art('ArcForwarder', 'ArcForwarder')
const orders = art('ArcTradeOrders', 'ArcTradeOrders')
const recv = art('ArcBridgeReceiver', 'ArcBridgeReceiver')
const runtime = (a: { deployedBytecode: { object: Hex } }) => (a.deployedBytecode.object.length - 2) / 2
if (runtime(orders) > MAX_RUNTIME) bad(`ArcTradeOrders is ${runtime(orders)} bytes, over the ${MAX_RUNTIME} limit`)
else ok(`ArcTradeOrders runtime ${runtime(orders)} of ${MAX_RUNTIME} bytes; ArcForwarder ${runtime(fwd)}; ArcBridgeReceiver ${runtime(recv)}`)

// The same number must appear in the readiness report: it says this is the code that was reviewed. verify.ts checks the chain against it.
for (const [name, a] of [['ArcForwarder', fwd], ['ArcTradeOrders', orders], ['ArcBridgeReceiver', recv]] as const) ok(`${name} code fingerprint ${codeFingerprint(a.deployedBytecode.object, a.deployedBytecode.immutableReferences)}`)

// Creation calls, simulated: a constructor that would revert is found here, for free. The orders contract needs the forwarder's address, which
// does not exist until it is deployed, so its simulation uses a stand-in address with code (the forwarder's own creation is simulated alone).
let deployGas = 0n
const simulate = async (label: string, data: Hex) => {
  try {
    await client.call({ account: sender, data })
    const gas = await client.estimateGas({ account: sender, data })
    deployGas += gas
    ok(`${label}: the deployment would succeed (${gas.toLocaleString('en-US')} gas)`)
  } catch (e) {
    bad(`${label}: the deployment would revert (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`)
  }
}
await simulate('ArcForwarder', encodeDeployData({ abi: fwd.abi, bytecode: fwd.bytecode.object, args: [] }))
await simulate('ArcTradeOrders', encodeDeployData({ abi: orders.abi, bytecode: orders.bytecode.object, args: [cfg.owner, USDC, cfg.configDelaySeconds, USDC] }))
await simulate('ArcBridgeReceiver', encodeDeployData({ abi: recv.abi, bytecode: recv.bytecode.object, args: [cfg.owner, USDC, ARC_CCTP.mainnet.messageTransmitter, cfg.treasury, cfg.bridgeFeeBps] }))

if (!ownerIsDeployer) console.log(`\nThe owner (${cfg.owner}) is ${deployer ? 'not the deployer' : 'not known to be the deployer (no key given)'}: the settings below are printed as calldata for the owner to send.`)

// The owner's transactions, in order. Sent by the deployer when it is the owner, printed otherwise.
// Escrow caps are optional; a token's decimals are read from the chain, never assumed.
const caps: { symbol: string; address: Address; amount: string; units: bigint }[] = []
for (const t of [{ symbol: 'USDC', address: USDC, escrowCap: cfg.usdcEscrowCap }, ...cfg.tokens]) {
  if (Number(t.escrowCap) === 0) continue
  try {
    const decimals = await client.readContract({ address: t.address, abi: erc20Abi, functionName: 'decimals' })
    caps.push({ symbol: t.symbol, address: t.address, amount: t.escrowCap, units: parseUnits(t.escrowCap, decimals) })
  } catch {
    bad(`${t.symbol}: could not read decimals() at ${t.address} for its escrow cap`)
  }
}
const plan: OwnerCall[] = ownerPlan(cfg, caps)

console.log('\nGas (paid in USDC, which is Arc\'s native coin)')
try {
  const [fees, gasPrice] = await Promise.all([client.estimateFeesPerGas().catch(() => null), client.getGasPrice()])
  // The most a transaction can be charged: its fee cap, never below the current price.
  const price = fees?.maxFeePerGas && fees.maxFeePerGas > gasPrice ? fees.maxFeePerGas : gasPrice
  const ownerGas = OWNER_CALL_GAS * BigInt(plan.length)
  const usdc = (gas: bigint, at: bigint) => Number(formatUnits(gas * at, 18))
  const total = deployGas + (ownerIsDeployer || !deployer ? ownerGas : 0n)
  ok(`gas price now ${Number(formatUnits(gasPrice, 9)).toFixed(2)} gwei, fee cap used ${Number(formatUnits(price, 9)).toFixed(2)} gwei`)
  ok(`three deployments ${deployGas.toLocaleString('en-US')} gas, ${plan.length} owner transactions up to ${ownerGas.toLocaleString('en-US')} gas`)
  ok(`estimated cost ${usdc(total, gasPrice).toFixed(4)} USDC at today's price, at most about ${usdc(total, price).toFixed(4)} USDC at the fee cap`)
  ok(`fund the deployer with ${Math.max(FUNDING_FLOOR, Math.ceil(usdc(total, price) * FUNDING_MULTIPLE))} USDC (${FUNDING_MULTIPLE}x the capped estimate, at least ${FUNDING_FLOOR})`)

  const fill = usdc(HEAVIEST_FILL_GAS, gasPrice)
  const flat = cfg.keeperFlatFeeUnits / 1e6
  if (flat < fill) warn(`the flat keeper fee of ${flat} USDC is below the ${fill.toFixed(4)} USDC gas of the heaviest fill at this price: the keeper pays the difference, or raise keeperFlatFeeUnits`)
  else ok(`the flat keeper fee of ${flat} USDC covers the heaviest fill (about ${fill.toFixed(4)} USDC at this price)`)
  const room = (DEFAULT_SLIPPAGE_BPS - cfg.protocolFeeBps) / 10_000
  const smallest = room > 0 ? flat / room : Infinity
  if (flat > 0 && Number(cfg.minOrderUsdc) < smallest) {
    warn(room > 0 ? `a stop or take-profit under about ${Math.ceil(smallest * 100) / 100} USDC cannot fill at the default 0.5% slippage, and minOrderUsdc is ${cfg.minOrderUsdc}` : 'the protocol fee uses all of the default 0.5% slippage: stop and take-profit orders cannot fill at it')
  }
} catch (e) {
  warn(`could not estimate the fee: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
}

if (!broadcast) {
  console.log(`\nThe owner's ${plan.length} transactions after the deploy (${ownerIsDeployer ? 'sent by the deployer' : 'to be sent by the owner'}):`)
  for (const p of plan) console.log(`  - ${p.label}`)
  console.log(`\nAfter ${cfg.configDelaySeconds / 3600} h: bun run scripts/mainnet/apply-config.ts`)
  console.log(problems === 0 ? '\nDry run passed. To deploy: set MAINNET_DEPLOYER_PRIVATE_KEY and MAINNET_CONFIRM=DEPLOY_TO_MAINNET and add --broadcast.' : `\n${problems} problem(s) to fix before you deploy.`)
  process.exit(problems === 0 ? 0 : 1)
}

if (problems > 0 || !deployer) {
  console.log(`\n${problems} problem(s): nothing was sent.`)
  process.exit(1)
}

const wallet = createWalletClient({ account: deployer, chain: arc, transport: rpc.transport })
const deployOne = async (label: string, a: { abi: Abi; bytecode: { object: Hex } }, args: unknown[]) => {
  const hash = await wallet.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args })
  const r = await client.waitForTransactionReceipt({ hash })
  if (r.status !== 'success' || !r.contractAddress) throw new Error(`${label} deployment failed (tx ${hash})`)
  console.log(`  ${label} -> ${r.contractAddress} (tx ${hash}, block ${r.blockNumber})`)
  return { address: r.contractAddress, tx: hash, block: Number(r.blockNumber) }
}
console.log('\nDeploying')
const f = await deployOne('ArcForwarder', fwd, [])
const o = await deployOne('ArcTradeOrders', orders, [cfg.owner, USDC, cfg.configDelaySeconds, f.address])
const r = await deployOne('ArcBridgeReceiver', recv, [cfg.owner, USDC, ARC_CCTP.mainnet.messageTransmitter, cfg.treasury, cfg.bridgeFeeBps])

const queued: { label: string; changeId: Hex; eta: number }[] = []
const ownerCalls: { label: string; to: Address; data: Hex }[] = []
for (const p of plan) {
  if (!ownerIsDeployer) {
    ownerCalls.push({ label: p.label, to: o.address, data: p.data })
    continue
  }
  const hash = await wallet.sendTransaction({ to: o.address, data: p.data })
  const rc = await client.waitForTransactionReceipt({ hash })
  if (rc.status !== 'success') throw new Error(`"${p.label}" failed (tx ${hash})`)
  for (const l of rc.logs) {
    try {
      const ev = decodeEventLog({ abi: ordersAbi, data: l.data, topics: l.topics })
      if (ev.eventName === 'ConfigQueued' || ev.eventName === 'ParamQueued') queued.push({ label: p.label, changeId: ev.args.changeId, eta: Number(ev.args.eta) })
    } catch {
      /* a log from another contract */
    }
  }
  console.log(`  done: ${p.label}`)
}

const record = { chainId: arc.id, deployedAt: new Date().toISOString(), deployer: deployer.address, owner: cfg.owner, treasury: cfg.treasury, forwarder: f, orders: o, bridgeReceiver: r, queued, ownerCalls, configDelaySeconds: cfg.configDelaySeconds }
writeFileSync(OUT_FILE, JSON.stringify(record, null, 2) + '\n')
console.log(`\nRecorded in ${OUT_FILE}. Paste these into your production environment:\n`)
console.log(`VITE_ORDERS_ADDRESS_ARC_MAINNET=${o.address}`)
console.log(`VITE_ORDERS_DEPLOY_TX_ARC_MAINNET=${o.tx}`)
console.log(`VITE_FORWARDER_ADDRESS_ARC_MAINNET=${f.address}`)
console.log(`VITE_BRIDGE_RECEIVER_ADDRESS_ARC_MAINNET=${r.address}`)
console.log(`VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_MAINNET=${r.tx}`)
if (!ownerIsDeployer) {
  console.log(`\nThe owner (${cfg.owner}) must now send these ${ownerCalls.length} transactions (each to the contract shown):`)
  for (const c of ownerCalls) console.log(`  - ${c.label}\n    to ${c.to}\n    data ${c.data}`)
}
console.log(`\nThen, after ${cfg.configDelaySeconds / 3600} h: bun run scripts/mainnet/apply-config.ts`)
console.log('Also: verify the three sources on the explorer, run bun run scripts/mainnet/verify.ts after apply-config, then run the preflight on your production env file.')
