/**
 * Checks a finished mainnet deployment against the chain: the code at each address is the code built from this checkout, and ownership, fees,
 * limits, feeds, routers and caps are what deploy/mainnet-config.json says. Read-only: it needs no key and sends nothing.
 *
 *   forge build && bun run scripts/mainnet/verify.ts
 *
 * Run it after apply-config.ts has applied the queued settings (before that, feeds, routers and fees show as FAIL), and again whenever the
 * owner changes something: it lists every router, feed and keeper the order contract has ever been given.
 *
 * Env: MAINNET_RPC_URL (optional, see ./rpc.ts), MAINNET_CONFIG_FILE, MAINNET_OUT_FILE (as in deploy.ts).
 */
import { existsSync, readFileSync } from 'node:fs'
import { createPublicClient, erc20Abi, parseAbi, parseUnits, type Abi, type Address, type Hex, type PublicClient } from 'viem'
import { arc } from 'viem/chains'
import { ARC_CCTP } from '../../src/trading/cctp'
import { ordersAbi } from '../../src/trading/ordersAbi'
import { codeFingerprint, type ImmutableRefs } from './bytecode'
import { parseConfig, USDC } from './config'
import { mainnetRpc } from './rpc'

const CONFIG_FILE = process.env.MAINNET_CONFIG_FILE?.trim() || 'deploy/mainnet-config.json'
const OUT_FILE = process.env.MAINNET_OUT_FILE?.trim() || 'deploy/mainnet-deployment.json'
const ZERO = '0x0000000000000000000000000000000000000000'

let problems = 0
const ok = (m: string) => console.log(`  ok    ${m}`)
const warn = (m: string) => console.log(`  WARN  ${m}`)
const bad = (m: string) => {
  problems++
  console.log(`  FAIL  ${m}`)
}
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
const expect = (label: string, got: unknown, want: unknown) =>
  String(got).toLowerCase() === String(want).toLowerCase() ? ok(`${label}: ${String(got)}`) : bad(`${label}: ${String(got)}, expected ${String(want)}`)

for (const f of [CONFIG_FILE, OUT_FILE]) {
  if (!existsSync(f)) {
    console.error(`${f} does not exist`)
    process.exit(1)
  }
}
const parsed = parseConfig(JSON.parse(readFileSync(CONFIG_FILE, 'utf8')))
if (!parsed.config) {
  console.error(parsed.errors.join('\n'))
  process.exit(1)
}
const cfg = parsed.config
const rec = JSON.parse(readFileSync(OUT_FILE, 'utf8')) as Record<'forwarder' | 'orders' | 'bridgeReceiver', { address: Address; block: number }>
const rpc = mainnetRpc()
const client = createPublicClient({ chain: arc, transport: rpc.transport }) as PublicClient
if ((await client.getChainId()) !== arc.id) {
  console.error(`${rpc.label} is not Arc mainnet (${arc.id})`)
  process.exit(1)
}

console.log('Code on chain against the code built from this checkout')
for (const [name, address] of [['ArcForwarder', rec.forwarder.address], ['ArcTradeOrders', rec.orders.address], ['ArcBridgeReceiver', rec.bridgeReceiver.address]] as const) {
  const art = JSON.parse(readFileSync(`contracts/out/${name}.sol/${name}.json`, 'utf8')) as { deployedBytecode: { object: Hex; immutableReferences?: ImmutableRefs } }
  const onChain = await client.getCode({ address })
  if (!onChain || onChain === '0x') bad(`${name}: no code at ${address}`)
  else expect(`${name} at ${address}, code fingerprint`, codeFingerprint(onChain, art.deployedBytecode.immutableReferences), codeFingerprint(art.deployedBytecode.object, art.deployedBytecode.immutableReferences))
}

const orders = rec.orders.address
// Read by name: viem cannot type a generic helper over the full ABI.
const looseAbi: Abi = ordersAbi
const read = <T>(functionName: string, args: unknown[] = []) => client.readContract({ address: orders, abi: looseAbi, functionName, args }) as Promise<T>

console.log('\nOrder contract: ownership and settings')
expect('owner', await read('owner'), cfg.owner)
const pending = await read<string>('pendingOwner')
if (same(pending, ZERO)) ok('no ownership transfer is pending')
else warn(`ownership is offered to ${pending}: it takes effect when that wallet accepts`)
expect('quote token', await read('quote'), USDC)
expect('trusted forwarder', await read('trustedForwarder'), rec.forwarder.address)
const live = await read<{ configDelay: number; keeperFeeBps: number; platformFeeBps: number; treasury: string; minOrderQuote: bigint; keeperAllowlistEnabled: boolean; paused: boolean; keeperFlatFee: bigint }>('protocolConfig')
expect('treasury', live.treasury, cfg.treasury)
expect('protocol fee (bps)', live.platformFeeBps, cfg.protocolFeeBps)
expect('percentage keeper fee (bps)', live.keeperFeeBps, cfg.keeperFeeBps)
expect('flat keeper fee (USDC units)', live.keeperFlatFee, BigInt(cfg.keeperFlatFeeUnits))
expect('minimum order (USDC units)', live.minOrderQuote, parseUnits(cfg.minOrderUsdc, 6))
expect('config delay (s)', live.configDelay, cfg.configDelaySeconds)
expect('paused', live.paused, false)
ok(live.keeperAllowlistEnabled ? 'the keeper allowlist is ON: only listed keepers execute' : 'the keeper allowlist is off: anyone may execute a triggered order')

console.log('\nOrder contract: feeds, routers and caps')
const wanted = [{ symbol: 'USDC', address: USDC, feed: cfg.usdcFeed, maxStalenessSeconds: cfg.usdcMaxStalenessSeconds, escrowCap: cfg.usdcEscrowCap }, ...cfg.tokens]
for (const t of wanted) {
  const [feed, , , maxStaleness] = await read<[string, number, number, number]>('tokenConfigs', [t.address])
  expect(`${t.symbol} feed`, feed, t.feed)
  expect(`${t.symbol} maximum price age (s)`, maxStaleness, t.maxStalenessSeconds)
  const decimals = await client.readContract({ address: t.address, abi: erc20Abi, functionName: 'decimals' })
  expect(`${t.symbol} escrow cap (token units)`, await read('escrowCap', [t.address]), parseUnits(t.escrowCap, decimals))
}
for (const target of cfg.swapTargets) expect(`router ${target} allowed`, await read('swapTargets', [target]), true)

// A mapping cannot be listed, but every addition left an event: anything the config does not name is shown.
const events = parseAbi([
  'event SwapTargetSet(address indexed target, bool allowed)',
  'event TokenConfigured(address indexed token, address indexed feed, uint8 feedDecimals, uint8 tokenDecimals, uint32 maxStaleness)',
  'event KeeperSet(address indexed keeper, bool authorized)',
])
const head = await client.getBlockNumber()
const extra = new Set<string>()
// Arc's public RPC refuses a log range above 10,000 blocks.
for (let from = BigInt(rec.orders.block); from <= head; from += 10_000n) {
  const logs = await client.getLogs({ address: orders, events, fromBlock: from, toBlock: from + 9_999n > head ? head : from + 9_999n })
  for (const l of logs) {
    const a = l.args as Record<string, unknown>
    if (l.eventName === 'SwapTargetSet' && !cfg.swapTargets.some((t) => same(t, String(a.target)))) extra.add(String(a.target))
    if (l.eventName === 'TokenConfigured' && !wanted.some((t) => same(t.address, String(a.token)))) extra.add(String(a.token))
    if (l.eventName === 'KeeperSet') warn(`keeper ${String(a.keeper)} was ${a.authorized ? 'added' : 'removed'}`)
  }
}
for (const address of extra) {
  if (await read<boolean>('swapTargets', [address])) bad(`router ${address} is allowed but is not in ${CONFIG_FILE}`)
  else if (!same((await read<[string]>('tokenConfigs', [address]))[0], ZERO)) bad(`token ${address} has a feed but is not in ${CONFIG_FILE}`)
}

console.log('\nBridge receiver')
const receiverAbi = parseAbi([
  'function owner() view returns (address)',
  'function treasury() view returns (address)',
  'function feeBps() view returns (uint16)',
  'function usdc() view returns (address)',
  'function transmitter() view returns (address)',
])
const bridge = <T>(functionName: 'owner' | 'treasury' | 'feeBps' | 'usdc' | 'transmitter') => client.readContract({ address: rec.bridgeReceiver.address, abi: receiverAbi, functionName }) as Promise<T>
expect('owner', await bridge('owner'), cfg.owner)
expect('treasury', await bridge('treasury'), cfg.treasury)
expect('fee (bps)', await bridge('feeBps'), cfg.bridgeFeeBps)
expect('USDC', await bridge('usdc'), USDC)
expect("Circle's MessageTransmitter", await bridge('transmitter'), ARC_CCTP.mainnet.messageTransmitter)

console.log(problems === 0 ? '\nThe deployment matches the configuration and this checkout.' : `\n${problems} difference(s). Do not announce until each one is explained.`)
process.exit(problems === 0 ? 0 : 1)
