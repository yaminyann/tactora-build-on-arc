/**
 * Checks an env file before you deploy. Reads the same variables docker-compose.yml uses and, where it
 * can, asks each chain: is there code at the order contract, who owns it, does the keeper wallet have gas.
 * Testnet and mainnet are checked separately; a network with no contract address yet only warns.
 *
 *   bun run scripts/coolify/preflight.ts deploy/coolify/production.env
 *
 * Exit code 1 when something must be fixed before deploying. Warnings do not fail the run.
 */
import { readFileSync } from 'node:fs'
import { createPublicClient, formatUnits, http, isAddress, type Abi, type Address, type Hex } from 'viem'
import { privateKeyToAddress } from 'viem/accounts'
import { arc, arcTestnet } from 'viem/chains'
import { parsePlatformFee } from '../../server/gateway/fee'
import { NET_KEYS, NETS, keeperKeyEnvFor, ordersAddressFor, type NetKey } from '../../server/networks'
import { ordersAbi } from '../../src/trading/ordersAbi'
import { bridgeReceiverAbi } from '../../src/trading/bridgeReceiverAbi'
const looseReceiverAbi: Abi = bridgeReceiverAbi
import { ARC_CCTP } from '../../src/trading/cctp'
import { bridgeReceiverFor, forwarderAddressFor, relayerKeyFor } from '../../server/relay'
import { checkAllowedOrigins } from './origins'
import { resolveRpcUrls } from '../../server/rpc'
import { redactSecrets } from '../../server/security'
import { hostOf } from '../mainnet/rpc'

const file = process.argv[2]
if (!file) {
  console.error('Usage: bun run scripts/coolify/preflight.ts <env file>')
  process.exit(2)
}

const env: Record<string, string> = {}
for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
  const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line.trim())
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '')
}

let errors = 0
const ok = (m: string) => console.log(`  ok    ${m}`)
const warn = (m: string) => console.log(`  WARN  ${m}`)
const bad = (m: string) => {
  errors++
  console.log(`  FAIL  ${m}`)
}

const defaultNet: NetKey = env.VITE_DEFAULT_NETWORK === 'arc' ? 'arc' : 'arc-testnet'
console.log(`Preflight for ${file} (testnet and mainnet run side by side; the app opens on ${NETS[defaultNet].label})`)

// --- secrets and basics
if ((env.ADMIN_TOKEN ?? '').length >= 24) ok('ADMIN_TOKEN is set and long enough')
else bad('ADMIN_TOKEN must be at least 24 characters')

if ((env.SECRETS_ENCRYPTION_KEY ?? '').length >= 16) ok('SECRETS_ENCRYPTION_KEY is set (API keys can be saved from the Platform dashboard)')
else warn('SECRETS_ENCRYPTION_KEY is not set: API keys cannot be saved from the dashboard and must go in the environment')
if ((env.POSTGRES_PASSWORD ?? '').length >= 16) ok('POSTGRES_PASSWORD is set')
else bad('POSTGRES_PASSWORD must be at least 16 characters (compose refuses to start without it)')
if ((env.REDIS_PASSWORD ?? '').length >= 16) ok('REDIS_PASSWORD is set')
else bad('REDIS_PASSWORD must be at least 16 characters (compose refuses to start without it)')
if (!/^[A-Za-z0-9._~-]*$/.test(env.POSTGRES_PASSWORD ?? '') || !/^[A-Za-z0-9._~-]*$/.test(env.REDIS_PASSWORD ?? '')) {
  bad('POSTGRES_PASSWORD and REDIS_PASSWORD go into connection URLs: use only letters, digits and . _ ~ -')
}
if (Number(env.KEEPER_REPLICAS ?? 1) > 1) ok(`${env.KEEPER_REPLICAS} keeper replicas per network: one leads, the rest are hot standbys`)
const admins = (env.PLATFORM_ADMIN_ADDRESSES ?? '').split(',').map((s) => s.trim()).filter(Boolean)
if (admins.length === 0) warn('PLATFORM_ADMIN_ADDRESSES is empty: nobody can sign in to the Platform dashboard with a wallet (only the ADMIN_TOKEN works)')
else if (admins.some((a) => !isAddress(a))) bad('PLATFORM_ADMIN_ADDRESSES contains an address that is not valid')
else ok(`${admins.length} platform admin wallet(s)`)

if (env.INDEXER_ENABLED !== 'true') warn('INDEXER_ENABLED is not true: the admin page cannot list tokens, routers or queued changes')
if ((env.TRUSTED_PROXY_HOPS ?? '') === '0') warn('TRUSTED_PROXY_HOPS=0 makes every user share one rate-limit bucket behind the proxy; use 2')
// Mainnet is live when it has an order contract or the app opens on it. From then on a missing or wrong ALLOWED_ORIGINS is a FAIL.
const mainnetLive = Boolean(ordersAddressFor('arc', env)) || defaultNet === 'arc'
for (const f of checkAllowedOrigins(env.ALLOWED_ORIGINS, { mainnetLive, admins: admins.length })) {
  if (f.level === 'ok') ok(f.message)
  else if (f.level === 'warn') warn(f.message)
  else bad(f.message)
}

// --- fee
const fee = parsePlatformFee(env)
if (fee.problem) bad(fee.problem)
else if (fee.fee) ok(`platform fee ${fee.fee.bps / 100}% to ${fee.fee.recipient}`)
else ok('platform fee is off')

// --- market data: the Markets page, sparklines and the Trade chart live off two free public APIs
const gecko = Number(env.GECKO_CALLS_PER_MIN || 24)
if (!Number.isFinite(gecko) || gecko < 10) bad('GECKO_CALLS_PER_MIN must be a number of at least 10 (the chart keeps 8 of it)')
else if (gecko > 30) warn(`GECKO_CALLS_PER_MIN=${gecko} is above GeckoTerminal's free limit (about 30 a minute): charts will start failing with 429`)
else ok(`market data budget ${gecko} GeckoTerminal calls a minute (8 kept for the Trade chart)`)
for (const [name, url] of [
  ['DexScreener', 'https://api.dexscreener.com/tokens/v1/arc/0x3600000000000000000000000000000000000000'],
  ['GeckoTerminal', 'https://api.geckoterminal.com/api/v2/networks/arc/pools?page=1'],
] as const) {
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
    if (res.ok) ok(`${name} answers for Arc`)
    else warn(`${name} answered ${res.status} from here (it can limit a shared address; the app serves cached data and the other source meanwhile)`)
  } catch {
    warn(`${name} could not be reached from here: the app falls back to the other source and to cached data`)
  }
}
if (!env.GROQ_API_KEY && !env.AGENT_STT_URL && env.AGENT_STT_PROVIDER !== 'openai') warn('No GROQ_API_KEY: the Agent microphone stays off until a key is set here or saved in Admin > API keys')
if (!env.OPENROUTER_API_KEY && !env.GEMINI_API_KEY && !env.OPENAI_API_KEY && !env.AGENT_LLM_API_KEY) warn('No chat model key: the Agent answers with its fixed rules only (fine, but it cannot understand free wording beyond them)')

// --- quote providers. Testnet has no real aggregator: its keeper can only swap through the test routers.
const providers = (env.GATEWAY_PROVIDERS ?? "0x,kyber,test-router,test-router-b").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)
if (ordersAddressFor("arc-testnet", env) && !providers.some((p) => p.startsWith("test-router"))) {
  bad("GATEWAY_PROVIDERS has no test-router: the testnet keeper could not execute any swap (orders stay at Ready to execute). Use 0x,kyber,test-router,test-router-b; the test routers never answer on mainnet")
} else ok(`quote providers: ${providers.join(", ")}`)

// --- RPC endpoints: a list is a pool (failover, rest after a refusal); one URL has nothing to fall back to.
// RPC_PRIMARY_URL_* (optional, a paid keyed endpoint) is tried first by every process, with the RPC_URL_* list behind it.
for (const [suffix, label] of [['Arc_Testnet', 'testnet'], ['Arc', 'mainnet']] as const) {
  const name = `RPC_URL_${suffix}`
  const primary = env[`RPC_PRIMARY_URL_${suffix}`]?.trim()
  const list = (env[name] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  if (primary && !/^https?:[/][/][^,\s]+$/.test(primary)) bad(`RPC_PRIMARY_URL_${suffix} must be a single http(s) URL; put the other endpoints in ${name}`)
  if (primary && list.length === 0) warn(`${name} is empty: behind RPC_PRIMARY_URL_${suffix} there is only the one public endpoint. Add the list from docs/rpc-scaling.md`)
  else if (list.length === 0) warn(`${name} is empty: the ${label} workers use the one public endpoint, which rate-limits. Use the list in docs/rpc-scaling.md`)
  else if (!primary && list.length === 1) warn(`${name} has one endpoint: a refusal (rate limit) has nowhere to go. Add the other public endpoints from docs/rpc-scaling.md`)
  else ok(`${name}: ${list.length} endpoint(s)${primary ? `, behind the primary ${hostOf(primary)}` : ' (pool with failover)'}`)
}
// The browser reads env.js, so anything in VITE_RPC_URL_* is public. A URL with a key in it belongs in RPC_URL_* (server side) only.
for (const name of ['VITE_RPC_URL_ARC_TESTNET', 'VITE_RPC_URL_ARC']) {
  if (/[/]v2[/][A-Za-z0-9_-]{16,}|[?&](api[_-]?key|key|token)=/i.test(env[name] ?? '')) bad(`${name} looks like it contains an API key. It is written into /env.js for every visitor. Put a keyed URL in ${name === 'VITE_RPC_URL_ARC' ? 'RPC_PRIMARY_URL_Arc' : 'RPC_PRIMARY_URL_Arc_Testnet'} (server side) and let the browser use the proxy`)
}
if (env.VITE_RPC_PROXY === 'false') warn('VITE_RPC_PROXY=false: browsers read from the providers directly, with no shared answers')

// --- the two keeper wallets must differ, or one network's key is also the other's
// The shared KEEPER_PRIVATE_KEY is a testnet-only fallback (compose never gives it to the mainnet keeper), so only an explicit
// mainnet key can collide with the testnet one.
const keyOf = (n: NetKey) => (n === 'arc' ? (env.KEEPER_PRIVATE_KEY_ARC ?? '') : (keeperKeyEnvFor(n, env).value ?? ''))
if (keyOf('arc') && keyOf('arc') === keyOf('arc-testnet')) bad('the testnet and mainnet keepers use the same key. Use a separate wallet per network')
if (env.KEEPER_PRIVATE_KEY && !env.KEEPER_PRIVATE_KEY_ARC_TESTNET) warn('KEEPER_PRIVATE_KEY is only used as the testnet fallback; set KEEPER_PRIVATE_KEY_ARC_TESTNET and KEEPER_PRIVATE_KEY_ARC')

type Client = ReturnType<typeof createPublicClient>

/** Gasless orders: the forwarder the order contract trusts, and the relayer wallet that pays the gas. Off is fine; half set is not. */
async function checkGasless(client: Client, net: NetKey, orders: Address | undefined, keeperKey: string) {
  const label = NETS[net].label
  const forwarder = forwarderAddressFor(net, env)
  const relayer = relayerKeyFor(net, env, () => '')
  if (!forwarder && !relayer.key) {
    warn(`${label}: gasless orders are off (no VITE_FORWARDER_ADDRESS_${NETS[net].suffix === 'ARC' ? 'ARC_MAINNET' : 'ARC_TESTNET'} and no relayer key). Traders pay their own gas; everything else works`)
    return
  }
  if (forwarder && orders) {
    const code = await client.getCode({ address: forwarder })
    if (!code || code === '0x') bad(`${label}: no contract code at the forwarder ${forwarder}`)
    else {
      try {
        const trusted = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'trustedForwarder' })
        if (trusted.toLowerCase() !== forwarder.toLowerCase()) bad(`${label}: the order contract trusts ${trusted}, not the forwarder ${forwarder}. Gasless orders would be refused`)
        else ok(`${label}: the order contract trusts the forwarder ${forwarder}`)
      } catch {
        warn(`${label}: this order contract has no trustedForwarder (it predates v4): gasless orders cannot work with it`)
      }
    }
  } else if (forwarder && !orders) warn(`${label}: a forwarder is set but there is no order contract`)
  if (forwarder && !relayer.key) warn(`${label}: the forwarder is set but there is no relayer key (${relayer.error ?? 'RELAYER_PRIVATE_KEY_' + NETS[net].suffix}): gasless orders and the free mint for bridge deposits stay off`)
  if (relayer.key) {
    const addr = privateKeyToAddress(relayer.key)
    if (keeperKey && /^0x[0-9a-fA-F]{64}$/.test(keeperKey) && privateKeyToAddress(keeperKey as Hex).toLowerCase() === addr.toLowerCase()) bad(`${label}: the relayer and the keeper use the same wallet: their nonces would collide. Use a separate wallet`)
    const bal = Number(formatUnits(await client.getBalance({ address: addr }), 18))
    if (bal < 0.5) warn(`${label}: the relayer ${addr} holds ${bal.toFixed(3)} USDC; it pays the gas of every gasless transaction, so fund it`)
    else ok(`${label}: relayer ${addr} holds ${bal.toFixed(2)} USDC for gas`)
  }
}

/** The bridge receiver: the contract that takes the owner-set platform fee on CCTP deposits. Unset means deposits are fee-free and direct. */
async function checkBridge(client: Client, net: NetKey) {
  const label = NETS[net].label
  const receiver = bridgeReceiverFor(net, env)
  if (!receiver) {
    warn(`${label}: no bridge receiver (VITE_BRIDGE_RECEIVER_ADDRESS_${NETS[net].suffix === 'ARC' ? 'ARC_MAINNET' : 'ARC_TESTNET'}): CCTP deposits go straight to the trader and no bridge fee is taken`)
    return
  }
  const code = await client.getCode({ address: receiver })
  if (!code || code === '0x') {
    bad(`${label}: no contract code at the bridge receiver ${receiver}`)
    return
  }
  try {
    const read = (functionName: string) => client.readContract({ address: receiver, abi: looseReceiverAbi, functionName })
    const [owner, fee, max, treasury, transmitter] = await Promise.all([read('owner'), read('feeBps'), read('MAX_FEE_BPS'), read('treasury'), read('transmitter')])
    const expected = ARC_CCTP[net === 'arc' ? 'mainnet' : 'testnet'].messageTransmitter
    if (String(transmitter).toLowerCase() !== expected.toLowerCase()) bad(`${label}: the bridge receiver points at ${String(transmitter)}, not Circle's MessageTransmitter ${expected}`)
    else ok(`${label}: bridge receiver ${receiver}: fee ${Number(fee) / 100}% (ceiling ${Number(max) / 100}%), owner ${String(owner)}, treasury ${String(treasury)}`)
    const ownerCode = await client.getCode({ address: owner as Address })
    if ((!ownerCode || ownerCode === '0x') && admins.length > 0 && !admins.some((a) => a.toLowerCase() === String(owner).toLowerCase())) warn(`${label}: the bridge receiver owner is not in PLATFORM_ADMIN_ADDRESSES (that wallet signs the fee change in Admin > Contract)`)
  } catch {
    bad(`${label}: ${receiver} does not answer like an ArcBridgeReceiver (owner, feeBps, treasury, transmitter)`)
  }
  if (!env[`VITE_BRIDGE_RECEIVER_DEPLOY_TX_${NETS[net].suffix === 'ARC' ? 'ARC_MAINNET' : 'ARC_TESTNET'}`]) warn(`${label}: VITE_BRIDGE_RECEIVER_DEPLOY_TX is not set: the admin Bridge ledger will start from the last 200,000 blocks only`)
}

// --- per network
async function checkNet(net: NetKey) {
  const isMain = net === 'arc'
  const label = NETS[net].label
  const chain = isMain ? arc : arcTestnet
  console.log(`\n${label}`)
  const rpcName = isMain ? 'Arc' : 'Arc_Testnet'
  // The endpoint the servers try first. Only its host is printed: a provider's URL carries the API key.
  const rpc = resolveRpcUrls(rpcName, chain.rpcUrls.default.http, env)[0]
  const client = createPublicClient({ chain, transport: http(rpc, { timeout: 10_000 }) })
  const keeperVar = keeperKeyEnvFor(net, env)
  const keyValue = keeperVar.name === 'KEEPER_PRIVATE_KEY' && isMain ? '' : (keeperVar.value ?? '')
  try {
    const id = await client.getChainId().catch((e: { details?: string; shortMessage?: string; message: string }) => {
      const why = redactSecrets(String(e.details ?? e.shortMessage ?? e.message).split('\n')[0]).slice(0, 160)
      throw new Error(`the RPC ${hostOf(rpc)} did not answer (${why}). Check the URL and its API key`)
    })
    if (id !== chain.id) bad(`${label}: RPC ${hostOf(rpc)} is chain ${id}, expected ${chain.id}`)
    else ok(`${label}: RPC ${hostOf(rpc)} answers for chain ${id}`)

    // Some free plans answer everything except log searches, which the indexer and the history pages live on.
    if (env[`RPC_PRIMARY_URL_${rpcName}`]?.trim()) {
      try {
        const head = await client.getBlockNumber()
        await client.getLogs({ address: '0x000000000000000000000000000000000000dEaD', fromBlock: head - 999n, toBlock: head })
        ok(`${label}: the primary RPC serves a 1,000 block log search`)
      } catch {
        warn(`${label}: the primary RPC refused a 1,000 block log search (a free plan limit, or a bad key). Log reads will fall back to the other endpoints`)
      }
    }

    const orders: Address | undefined = ordersAddressFor(net, env)
    if (!orders) {
      warn(`${label}: no order contract set. Its keeper and indexer stay idle; market swaps still work. Set VITE_ORDERS_ADDRESS_${NETS[net].suffix} after you deploy`)
    } else {
      const code = await client.getCode({ address: orders })
      if (!code || code === '0x') bad(`${label}: no contract code at ${orders}`)
      else {
        const owner = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'owner' })
        const paused = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'paused' })
        const delay = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'configDelay' })
        ok(`${label}: order contract found, owner ${owner}${paused ? ' (PAUSED)' : ''}, config delay ${Number(delay) / 3600} h`)
        if (isMain && Number(delay) < 48 * 3600) warn('mainnet config delay is under 48 hours (see docs/go-live-checklist.md)')
        if (!env[`VITE_ORDERS_DEPLOY_TX_${NETS[net].suffix}`]) warn(`${label}: deploy tx not set, the indexer will start from the last 50,000 blocks only`)
        if (keyValue && /^0x[0-9a-fA-F]{64}$/.test(keyValue) && privateKeyToAddress(keyValue as Hex).toLowerCase() === owner.toLowerCase()) {
          bad(`${label}: the keeper key is the contract owner key. Use a separate low-balance wallet`)
        }
        const ownerCode = await client.getCode({ address: owner })
        if (ownerCode && ownerCode !== '0x') ok(`${label}: the owner is a contract (a multisig): it sends contract changes itself; /admin > Contract cannot be used with it (docs/mainnet-runbook.md, section 3)`)
        else if (admins.length > 0 && !admins.some((a) => a.toLowerCase() === owner.toLowerCase())) {
          warn(`${label}: the contract owner is not in PLATFORM_ADMIN_ADDRESSES: add it so the owner can open /admin (contract changes are signed by the owner wallet)`)
        }
        // v3 reads. A contract deployed before v3 does not have them, so a revert only means "older contract".
        try {
          const cfg = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'protocolConfig' })
          ok(`${label}: v3 contract: protocol fee ${cfg.platformFeeBps / 100}%, keeper fee ${cfg.keeperFeeBps / 100}%, treasury ${cfg.treasury}`)
          if (cfg.platformFeeBps > 0 && /^0x0{40}$/.test(cfg.treasury)) bad(`${label}: the protocol fee is on but the treasury is not set`)
          // The swap fee (PLATFORM_FEE_BPS) is taken by the aggregator. Orders and DCA pay the contract's protocol fee instead.
          if (fee.fee && cfg.platformFeeBps === 0) warn(`${label}: market swaps pay ${fee.fee.bps / 100}% but orders and DCA pay no platform fee: the contract protocol fee is 0. Raise it in Admin, Contract (it waits out the config delay)`)
          if (fee.fee && cfg.platformFeeBps > 0 && cfg.treasury.toLowerCase() !== fee.fee.recipient.toLowerCase()) warn(`${label}: the contract treasury ${cfg.treasury} is not the swap fee wallet ${fee.fee.recipient}; platform income is split across two wallets`)
          const flat = (cfg as { keeperFlatFee?: bigint }).keeperFlatFee
          if (cfg.keeperFeeBps === 0 && (flat === undefined || flat === 0n)) warn(`${label}: the keeper earns no fee (flat fee 0 and percentage fee 0): every execution costs the keeper wallet its gas. Set a flat keeper fee in Admin, Contract (it waits out the config delay)`)
          else if (flat !== undefined) ok(`${label}: flat keeper fee ${Number(flat) / 1e6} USDC per execution`)
          if (cfg.keeperAllowlistEnabled && /^0x[0-9a-fA-F]{64}$/.test(keyValue)) {
            const k = privateKeyToAddress(keyValue as Hex)
            const allowed = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'authorizedKeepers', args: [k] })
            if (!allowed) bad(`${label}: the contract only lets allowlisted keepers execute and ${k} is not on the list (admin > Contract > Keepers)`)
          }
        } catch {
          warn(`${label}: this order contract predates v3 (no protocolConfig): the new admin controls will show as unavailable`)
        }
      }
    }

    await checkGasless(client, net, orders, keyValue)
    await checkBridge(client, net)

    if (env.KEEPER_ENABLED === 'true') {
      if (!/^0x[0-9a-fA-F]{64}$/.test(keyValue)) {
        // Only an error when the network is meant to run (it has a contract).
        if (orders) bad(`${label}: needs KEEPER_PRIVATE_KEY_${NETS[net].suffix} (0x + 64 hex)${isMain ? ' (the shared KEEPER_PRIVATE_KEY is never used on mainnet)' : ''}`)
        else warn(`${label}: KEEPER_PRIVATE_KEY_${NETS[net].suffix} is not set; fine until you deploy a contract here`)
      } else {
        const addr = privateKeyToAddress(keyValue as Hex)
        const bal = await client.getBalance({ address: addr })
        const usdc = Number(formatUnits(bal, 18))
        if (usdc < 1) warn(`${label}: keeper ${addr} holds ${usdc.toFixed(4)} USDC; fund it (gas) so executions keep running`)
        else ok(`${label}: keeper ${addr} holds ${usdc.toFixed(2)} USDC for gas`)
      }
    } else warn('KEEPER_ENABLED is not true: orders and DCA will not execute until a keeper runs somewhere')
  } catch (e) {
    bad(`${label}: chain check failed: ${redactSecrets(e instanceof Error ? e.message.split('\n')[0] : String(e))}`)
  }
}

for (const n of NET_KEYS) await checkNet(n)

console.log(errors === 0 ? '\nPreflight passed.' : `\n${errors} problem(s) to fix before deploying.`)
process.exit(errors === 0 ? 0 : 1)
