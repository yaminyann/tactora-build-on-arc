/**
 * Writes deploy/coolify/production.env: every variable docker-compose.yml reads, with a fresh random
 * ADMIN_TOKEN, and (optionally) a fresh keeper wallet. Paste the file into Coolify's Environment
 * Variables (Developer view) or keep it next to docker-compose.yml for plain `docker compose`.
 *
 *   bun run scripts/coolify/gen-env.ts                      # testnet, reuses public values from ./.env
 *   bun run scripts/coolify/gen-env.ts --mainnet            # mainnet defaults (no order contract yet)
 *   bun run scripts/coolify/gen-env.ts --new-keeper-key     # also create a dedicated keeper wallet
 *   bun run scripts/coolify/gen-env.ts --out path/to/file.env
 *
 * The output is git-ignored. It contains secrets: do not paste it into chats or commit it.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { generatePrivateKey, privateKeyToAddress } from 'viem/accounts'

const args = process.argv.slice(2)
const flag = (n: string) => args.includes(n)
const value = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined)
const mainnet = flag('--mainnet')
const out = value('--out') ?? 'deploy/coolify/production.env'

/** Public (non-secret) values worth carrying over from the local .env. */
function readLocal(): Record<string, string> {
  if (!existsSync('.env')) return {}
  const map: Record<string, string> = {}
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = /^([A-Za-z0-9_]+)=(.*)$/.exec(line.trim())
    if (m) map[m[1]] = m[2]
  }
  return map
}
const local = readLocal()
const carry = (k: string, fallback = '') => local[k] || fallback

if (existsSync(out) && !flag('--force')) {
  console.error(`${out} already exists. Re-run with --force to overwrite it (this rotates ADMIN_TOKEN).`)
  process.exit(1)
}

const adminToken = randomBytes(32).toString('hex')
const secretsKey = randomBytes(32).toString('hex')
// Hex only, so the value is safe inside the connection URLs compose builds.
const pgPassword = randomBytes(24).toString('hex')
const redisPassword = randomBytes(24).toString('hex')
// One keeper wallet per network, never shared: a leaked or drained testnet key cannot touch mainnet.
const keepers = { testnet: { key: carry('KEEPER_PRIVATE_KEY_ARC_TESTNET'), address: '' }, mainnet: { key: carry('KEEPER_PRIVATE_KEY_ARC'), address: '' } }
if (flag('--new-keeper-key')) {
  keepers.testnet.key = generatePrivateKey()
  keepers.mainnet.key = generatePrivateKey()
}
for (const k of [keepers.testnet, keepers.mainnet]) if (k.key) k.address = privateKeyToAddress(k.key as `0x${string}`)
// The network the app opens on. Both networks always run; this only picks which one a new visitor sees.
const net = mainnet ? 'arc' : 'arc-testnet'
const keeperNote = (k: { address: string }, usdc: string) => (k.address ? `# Keeper wallet address (${usdc}): ${k.address}\n` : '# Use a DEDICATED low-balance wallet. Never reuse the contract owner key.\n')

const lines = `# Tactora - Coolify environment (${mainnet ? 'MAINNET' : 'TESTNET'}). Generated ${new Date().toISOString()}.
# Contains secrets. Paste into Coolify -> Environment Variables -> Developer view. Never commit or share it.

# ---- Required ----------------------------------------------------------------------------------
# Bearer token for /metrics and the admin page's backend status. Keep it secret.
ADMIN_TOKEN=${adminToken}

# Wallets that may sign in to the Platform dashboard (statistics, users, API keys). Comma-separated. Use a wallet you
# keep offline or on a hardware device. The ADMIN_TOKEN above stays as the break-glass key.
PLATFORM_ADMIN_ADDRESSES=${carry('PLATFORM_ADMIN_ADDRESSES')}
# Encrypts API keys saved from the Platform dashboard. Keep a copy: if it is lost, saved keys must be entered again.
SECRETS_ENCRYPTION_KEY=${secretsKey}

# ---- Networks ------------------------------------------------------------------------------------
# Testnet and mainnet run side by side: each has its own keeper, indexer and wallet. A network whose contract address is
# empty stays idle. VITE_DEFAULT_NETWORK only picks which one a new visitor sees; visitors switch in the app header.
VITE_DEFAULT_NETWORK=${net}
API_NETWORKS=arc-testnet,arc

# ---- Order contract (public values, read by the web container at start) ------------------------------------
VITE_ORDERS_ADDRESS_ARC_TESTNET=${carry('VITE_ORDERS_ADDRESS_ARC_TESTNET')}
VITE_ORDERS_DEPLOY_TX_ARC_TESTNET=${carry('VITE_ORDERS_DEPLOY_TX_ARC_TESTNET')}
# Fill these after YOU deploy ArcTradeOrders on mainnet (see docs/mainnet-readiness-checklist.md).
VITE_ORDERS_ADDRESS_ARC_MAINNET=
VITE_ORDERS_DEPLOY_TX_ARC_MAINNET=
# Extra reviewed swap routers the browser may use on mainnet (comma-separated). Usually empty.
VITE_SWAP_TARGETS_ARC=

# ---- Circle passkey wallet (public, read by the web container at start). Off while the key is empty. -------------------------
# Console > Keys > Client Keys. Testnet keys start with TEST_API_KEY:, mainnet keys with LIVE_API_KEY:. In the Circle Console set the
# Passkey Domain to your site's host first. The URL is fixed. Mainnet sponsored gas needs a Gas Station policy in the Console.
VITE_CIRCLE_CLIENT_KEY=
VITE_CIRCLE_CLIENT_URL=https://modular-sdk.circle.com/v1/rpc/w3s/buidl
VITE_CIRCLE_SPONSOR_GAS=${mainnet ? 'true' : ''}

# ---- Brand links (public, read by the web container at start). A social link shows only when set (https only). ----
VITE_SOCIAL_X=
VITE_SOCIAL_DISCORD=
VITE_SOCIAL_TELEGRAM=
VITE_SOCIAL_GITHUB=
VITE_DOCS_URL=
VITE_SUPPORT_URL=
VITE_TERMS_URL=
VITE_PRIVACY_URL=

# ---- Keepers: the wallets that execute orders and earn the keeper fee (one per network) ------------
KEEPER_ENABLED=true
${keeperNote(keepers.testnet, 'testnet: fund it from the faucet')}KEEPER_PRIVATE_KEY_ARC_TESTNET=${keepers.testnet.key}
${keeperNote(keepers.mainnet, 'mainnet: fund it with a few USDC for gas')}KEEPER_PRIVATE_KEY_ARC=${keepers.mainnet.key}
KEEPER_INTERVAL_MS=5000

# ---- Platform fee on market swaps -----------------------------------------------------------------
# 30 = 0.30% of the sell amount, paid by the aggregator to the recipient inside the swap. 0 = off. Max 100.
PLATFORM_FEE_BPS=0
PLATFORM_FEE_RECIPIENT=${carry('PLATFORM_FEE_RECIPIENT')}

# ---- Quote providers --------------------------------------------------------------------------------
GATEWAY_PROVIDERS=0x,kyber,test-router,test-router-b
# Optional. Without it only KyberSwap answers on mainnet.
ZEROEX_API_KEY=

# ---- RPC (comma-separated: each worker starts at a different endpoint and a refused one rests, see docs/rpc-scaling.md) ----
# The four public endpoints Arc lists, no key needed. Put a paid provider with your own key FIRST when you have one.
RPC_URL_Arc_Testnet=${carry('RPC_URL_Arc_Testnet', 'https://rpc.testnet.arc.io,https://rpc.blockdaemon.testnet.arc.io,https://rpc.drpc.testnet.arc.io,https://rpc.quicknode.testnet.arc.io')}
RPC_URL_Arc=${carry('RPC_URL_Arc', 'https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.drpc.mainnet.arc.io,https://rpc.quicknode.mainnet.arc.io')}
VITE_RPC_URL_ARC_TESTNET=${carry('VITE_RPC_URL_ARC_TESTNET', 'https://rpc.testnet.arc.io,https://rpc.blockdaemon.testnet.arc.io,https://rpc.drpc.testnet.arc.io,https://rpc.quicknode.testnet.arc.io')}
VITE_RPC_URL_ARC=${carry('VITE_RPC_URL_ARC', 'https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.drpc.mainnet.arc.io,https://rpc.quicknode.mainnet.arc.io')}
KEEPER_WS_URL_ARC_TESTNET=${carry('KEEPER_WS_URL_ARC_TESTNET', 'wss://rpc.testnet.arc.io')}
KEEPER_WS_URL_ARC=${carry('KEEPER_WS_URL_ARC', 'wss://rpc.mainnet.arc.io')}

# ---- Indexer ----------------------------------------------------------------------------------------------
INDEXER_ENABLED=true
INDEXER_INTERVAL_MS=10000

# ---- Database and Redis (docker-compose builds DATABASE_URL and REDIS_URL from these) ------------------------
POSTGRES_USER=tactora
POSTGRES_PASSWORD=${pgPassword}
POSTGRES_DB=tactora
DATABASE_POOL_MAX=10
REDIS_PASSWORD=${redisPassword}
REDIS_PREFIX=tactora
REDIS_MAXMEMORY=256mb

# ---- Workers ---------------------------------------------------------------------------------------------------
# 1 each is enough. Set KEEPER_REPLICAS=2 for a hot standby: only the Redis leader works, and a per-order claim stops double fills.
KEEPER_REPLICAS=1
INDEXER_REPLICAS=1
KEEPER_MAX_ACTIONS_PER_TICK=25
KEEPER_MIN_BALANCE_USDC=1
# With a very low keeper fee the fee no longer covers gas. false = the keeper still executes (you pay the gas, a fraction of a cent on Arc,
# and earn the protocol fee instead). true = it skips orders whose fee is below the gas cost, so they would wait.
KEEPER_REQUIRE_PROFIT=false
AGENT_LLM_DAILY_CALLS=2000

# ---- Edge ---------------------------------------------------------------------------------------------------
# Hops between the internet and the api: Coolify proxy + nginx = 2 (add 1 behind Cloudflare).
TRUSTED_PROXY_HOPS=2
# Your public origin, e.g. https://terminal.example.com (blocks other sites from using your quote service).
ALLOWED_ORIGINS=
ALERT_WEBHOOK_URL=
`

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, lines, { mode: 0o600 })
console.log(`Wrote ${out}`)
console.log(`  ADMIN_TOKEN        generated (${adminToken.length} chars)`)
console.log(`  SECRETS_ENCRYPTION_KEY generated (${secretsKey.length} chars)`)
console.log('  POSTGRES_PASSWORD, REDIS_PASSWORD generated')
if (keepers.testnet.address) console.log(`  testnet keeper     ${keepers.testnet.address}  <- fund from the faucet`)
if (keepers.mainnet.address) console.log(`  mainnet keeper     ${keepers.mainnet.address}  <- fund with a few USDC for gas`)
if (!keepers.testnet.key || !keepers.mainnet.key) console.log('  a KEEPER_PRIVATE_KEY_* is empty: set it, or re-run with --new-keeper-key')
console.log(`Next: bun run scripts/coolify/preflight.ts ${out}`)
