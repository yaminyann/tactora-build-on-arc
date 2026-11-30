/**
 * Checks an env file before you deploy. Reads the same variables docker-compose.yml uses and, where it
 * can, asks the chain: is there code at the order contract, who owns it, does the keeper wallet have gas.
 *
 *   bun run scripts/coolify/preflight.ts deploy/coolify/production.env
 *
 * Exit code 1 when something must be fixed before deploying. Warnings do not fail the run.
 */
import { readFileSync } from 'node:fs'
import { createPublicClient, formatUnits, http, isAddress, type Address, type Hex } from 'viem'
import { privateKeyToAddress } from 'viem/accounts'
import { arc, arcTestnet } from 'viem/chains'
import { parsePlatformFee } from '../../server/gateway/fee'
import { ordersAbi } from '../../src/trading/ordersAbi'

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

const network = env.VITE_DEFAULT_NETWORK === 'arc' ? 'arc' : 'arc-testnet'
const isMain = network === 'arc'
const chain = isMain ? arc : arcTestnet
console.log(`Preflight for ${file} (${isMain ? 'MAINNET' : 'testnet'})`)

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
if (Number(env.KEEPER_REPLICAS ?? 1) > 1) ok(`${env.KEEPER_REPLICAS} keeper replicas: one leads, the rest are hot standbys`)
const admins = (env.PLATFORM_ADMIN_ADDRESSES ?? '').split(',').map((s) => s.trim()).filter(Boolean)
if (admins.length === 0) warn('PLATFORM_ADMIN_ADDRESSES is empty: nobody can sign in to the Platform dashboard with a wallet (only the ADMIN_TOKEN works)')
else if (admins.some((a) => !isAddress(a))) bad('PLATFORM_ADMIN_ADDRESSES contains an address that is not valid')
else ok(`${admins.length} platform admin wallet(s)`)

if (env.KEEPER_NETWORK !== network) bad(`KEEPER_NETWORK (${env.KEEPER_NETWORK || 'unset'}) must match VITE_DEFAULT_NETWORK (${network})`)
if (env.INDEXER_NETWORK !== network) warn(`INDEXER_NETWORK (${env.INDEXER_NETWORK || 'unset'}) differs from ${network}`)
if (env.INDEXER_ENABLED !== 'true') warn('INDEXER_ENABLED is not true: the admin page cannot list tokens, routers or queued changes')
if ((env.TRUSTED_PROXY_HOPS ?? '') === '0') warn('TRUSTED_PROXY_HOPS=0 makes every user share one rate-limit bucket behind the proxy; use 2')
if (!env.ALLOWED_ORIGINS) warn('ALLOWED_ORIGINS is empty: any website can call your quote service')

// --- fee
const fee = parsePlatformFee(env)
if (fee.problem) bad(fee.problem)
else if (fee.fee) ok(`platform fee ${fee.fee.bps / 100}% to ${fee.fee.recipient}`)
else ok('platform fee is off')

// --- chain checks
const rpc = (isMain ? env.RPC_URL_Arc : env.RPC_URL_Arc_Testnet)?.split(',')[0]?.trim() || chain.rpcUrls.default.http[0]
const client = createPublicClient({ chain, transport: http(rpc, { timeout: 10_000 }) })
try {
  const id = await client.getChainId()
  if (id !== chain.id) bad(`RPC ${rpc} is chain ${id}, expected ${chain.id}`)
  else ok(`RPC answers for chain ${id}`)

  const orders = (isMain ? env.VITE_ORDERS_ADDRESS_ARC_MAINNET : env.VITE_ORDERS_ADDRESS_ARC_TESTNET) as Address | undefined
  if (!orders) {
    if (isMain) warn('no mainnet order contract set: market swaps work, orders and DCA are disabled until you deploy and set VITE_ORDERS_ADDRESS_ARC_MAINNET')
    else bad('VITE_ORDERS_ADDRESS_ARC_TESTNET is empty')
  } else if (!isAddress(orders)) bad('order contract address is not a valid address')
  else {
    const code = await client.getCode({ address: orders })
    if (!code || code === '0x') bad(`no contract code at ${orders} on this network`)
    else {
      const owner = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'owner' })
      const paused = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'paused' })
      const delay = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'configDelay' })
      ok(`order contract found, owner ${owner}${paused ? ' (PAUSED)' : ''}, config delay ${Number(delay) / 3600} h`)
      if (isMain && Number(delay) < 48 * 3600) warn('mainnet config delay is under 48 hours (see docs/mainnet-readiness-checklist.md)')
      if (!env.VITE_ORDERS_DEPLOY_TX_ARC_TESTNET && !isMain) warn('deploy tx not set: the indexer will start from the last 50,000 blocks only')
      if (env.KEEPER_PRIVATE_KEY && privateKeyToAddress(env.KEEPER_PRIVATE_KEY as Hex).toLowerCase() === owner.toLowerCase()) {
        bad('the keeper key is the contract owner key. Use a separate low-balance wallet')
      }
      if (admins.length > 0 && !admins.some((a) => a.toLowerCase() === owner.toLowerCase())) {
        warn('the contract owner is not in PLATFORM_ADMIN_ADDRESSES: add it so the owner can open /admin (contract changes are signed by the owner wallet)')
      }
      // v3 reads. A contract deployed before v3 does not have them, so a revert only means "older contract".
      try {
        const cfg = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'protocolConfig' })
        ok(`v3 contract: protocol fee ${cfg.platformFeeBps / 100}%, keeper fee ${cfg.keeperFeeBps / 100}%, treasury ${cfg.treasury}`)
        if (cfg.platformFeeBps > 0 && /^0x0{40}$/.test(cfg.treasury)) bad('the protocol fee is on but the treasury is not set')
        if (cfg.keeperAllowlistEnabled && env.KEEPER_PRIVATE_KEY && /^0x[0-9a-fA-F]{64}$/.test(env.KEEPER_PRIVATE_KEY)) {
          const k = privateKeyToAddress(env.KEEPER_PRIVATE_KEY as Hex)
          const allowed = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'authorizedKeepers', args: [k] })
          if (!allowed) bad(`the contract only lets allowlisted keepers execute and ${k} is not on the list (admin > Contract > Keepers)`)
        }
      } catch {
        warn('this order contract predates v3 (no protocolConfig): the new admin controls will show as unavailable')
      }
    }
  }

  if (env.KEEPER_ENABLED === 'true') {
    if (!/^0x[0-9a-fA-F]{64}$/.test(env.KEEPER_PRIVATE_KEY ?? '')) bad('KEEPER_ENABLED=true needs KEEPER_PRIVATE_KEY (0x + 64 hex)')
    else {
      const addr = privateKeyToAddress(env.KEEPER_PRIVATE_KEY as Hex)
      const bal = await client.getBalance({ address: addr })
      const usdc = Number(formatUnits(bal, 18))
      if (usdc < 1) warn(`keeper ${addr} holds ${usdc.toFixed(4)} USDC; fund it (gas) so executions keep running`)
      else ok(`keeper ${addr} holds ${usdc.toFixed(2)} USDC for gas`)
    }
  } else warn('KEEPER_ENABLED is not true: orders and DCA will not execute until a keeper runs somewhere')
} catch (e) {
  bad(`chain check failed: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`)
}

console.log(errors === 0 ? '\nPreflight passed.' : `\n${errors} problem(s) to fix before deploying.`)
process.exit(errors === 0 ? 0 : 1)
