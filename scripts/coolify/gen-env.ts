/**
 * Writes deploy/coolify/production.env: every variable docker-compose.yml reads, with a fresh random
 * ADMIN_TOKEN, and (optionally) a fresh keeper wallet. Paste the file into Coolify's Environment
 * Variables (Developer view) or keep it next to docker-compose.yml for plain `docker compose`.
 *
 *   bun run scripts/coolify/gen-env.ts                      # Arc mainnet, reuses public values from ./.env
 *   bun run scripts/coolify/gen-env.ts --new-keeper-key     # also create dedicated keeper and relayer wallets
 *   bun run scripts/coolify/gen-env.ts --template --out deploy/coolify/production.env.example --force
 *                                                           # the same file with no secrets in it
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
/** A template has a placeholder wherever a secret would be, and no wallet keys. */
const template = flag('--template')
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
const carry = (k: string, fallback = '') => (template ? fallback : local[k] || fallback)

if (existsSync(out) && !flag('--force') && !template) {
  console.error(`${out} already exists. Re-run with --force to overwrite it (this rotates ADMIN_TOKEN).`)
  process.exit(1)
}

const secret = (bytes: number, hint: string) => (template ? `<${hint}>` : randomBytes(bytes).toString('hex'))
const adminToken = secret(32, 'run: openssl rand -hex 32')
const secretsKey = secret(32, 'run: openssl rand -hex 32')
// Hex only, so the value is safe inside the connection URLs compose builds.
const pgPassword = secret(24, 'run: openssl rand -hex 24')
const redisPassword = secret(24, 'run: openssl rand -hex 24')
const keeper = { key: carry('KEEPER_PRIVATE_KEY_ARC'), address: '' }
// The relayer pays the gas of gasless orders and of the free mint for bridge deposits. Its own wallet, never the keeper's or the owner's.
const relayer = { key: carry('RELAYER_PRIVATE_KEY_ARC'), address: '' }
if (flag('--new-keeper-key') && !template) {
  keeper.key = generatePrivateKey()
  relayer.key = generatePrivateKey()
}
for (const w of [keeper, relayer]) if (w.key) w.address = privateKeyToAddress(w.key as `0x${string}`)
const keeperNote = (w: { address: string }, what: string) => (w.address ? `# ${what} address: ${w.address}\n` : '# Use a DEDICATED low-balance wallet. Never reuse the contract owner key.\n')

const header = template
  ? `# Tactora - production environment TEMPLATE (Arc mainnet). This file holds no secrets.
# Copy it to deploy/coolify/production.env (git-ignored) and fill it in, or run gen-env.ts without --template to have the secrets generated.
#
# YOU MUST FILL IN:
#   secrets            ADMIN_TOKEN, SECRETS_ENCRYPTION_KEY, POSTGRES_PASSWORD, REDIS_PASSWORD (openssl rand -hex 32 / 24)
#   wallets            PLATFORM_ADMIN_ADDRESSES, KEEPER_PRIVATE_KEY_ARC, RELAYER_PRIVATE_KEY_ARC (two separate hot wallets with a few USDC each)
#   contracts          VITE_ORDERS_ADDRESS_ARC_MAINNET, VITE_ORDERS_DEPLOY_TX_ARC_MAINNET, VITE_FORWARDER_ADDRESS_ARC_MAINNET,
#                      VITE_BRIDGE_RECEIVER_ADDRESS_ARC_MAINNET, VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_MAINNET (scripts/mainnet/deploy.ts prints all five)
#   site               ALLOWED_ORIGINS (your public URL), RPC_URL_Arc and VITE_RPC_URL_ARC if you have your own provider
#   swap fee           PLATFORM_FEE_BPS and PLATFORM_FEE_RECIPIENT together, if you want a fee on market swaps
# Then: bun run scripts/coolify/preflight.ts deploy/coolify/production.env
`
  : `# Tactora - Coolify environment (Arc mainnet). Generated ${new Date().toISOString()}.
# Contains secrets. Paste into Coolify -> Environment Variables -> Developer view. Never commit or share it.
`
const lines = `${header}
# ---- Required ----------------------------------------------------------------------------------
# Bearer token for /metrics and the admin page's backend status. Keep it secret.
ADMIN_TOKEN=${adminToken}

# Wallets that may sign in to the Platform dashboard (statistics, users, API keys). Comma-separated. Use a wallet you
# keep offline or on a hardware device. The ADMIN_TOKEN above stays as the break-glass key.
PLATFORM_ADMIN_ADDRESSES=${carry('PLATFORM_ADMIN_ADDRESSES')}
# Encrypts API keys saved from the Platform dashboard. Keep a copy: if it is lost, saved keys must be entered again.
SECRETS_ENCRYPTION_KEY=${secretsKey}

# ---- Order contract (public values, read by the web container at start) ------------------------------------
# Fill these after YOU deploy the contracts (see docs/go-live-checklist.md).
VITE_ORDERS_ADDRESS_ARC_MAINNET=${carry('VITE_ORDERS_ADDRESS_ARC_MAINNET')}
VITE_ORDERS_DEPLOY_TX_ARC_MAINNET=${carry('VITE_ORDERS_DEPLOY_TX_ARC_MAINNET')}
# Extra reviewed swap routers the browser may use (comma-separated). Usually empty.
VITE_SWAP_TARGETS_ARC=

# ---- Circle passkey wallet (public, read by the web container at start). Off while the key is empty. -------------------------
# Console > API and Client Keys. Use a mainnet key (it starts with LIVE_CLIENT_KEY:). In the Circle Console the key's
# Allowed Domain and the Passkey Domain Name must BOTH be your site's host (the same value): the login dialog checks it and says what to change.
# The URL is fixed. Sponsored gas needs a Gas Station policy in the Console.
VITE_CIRCLE_CLIENT_KEY=${carry('VITE_CIRCLE_CLIENT_KEY')}
VITE_CIRCLE_CLIENT_URL=${carry('VITE_CIRCLE_CLIENT_URL', 'https://modular-sdk.circle.com/v1/rpc/w3s/buidl')}
VITE_CIRCLE_SPONSOR_GAS=true

# ---- WalletConnect (phone wallets by QR code; public, read by the web container at start). Off while empty. ----
# Free project id from https://cloud.reown.com . Add your site's domain to its allow list.
VITE_WALLETCONNECT_PROJECT_ID=${carry('VITE_WALLETCONNECT_PROJECT_ID')}

# ---- Brand links (public, read by the web container at start). A social link shows only when set (https only). ----
VITE_SOCIAL_X=
VITE_SOCIAL_DISCORD=
VITE_SOCIAL_TELEGRAM=
VITE_SOCIAL_GITHUB=
VITE_DOCS_URL=
VITE_SUPPORT_URL=
VITE_TERMS_URL=
VITE_PRIVACY_URL=

# ---- Keeper: the wallet that executes orders and earns the keeper fee. Fund it with a few USDC for gas. ------------
KEEPER_ENABLED=true
${keeperNote(keeper, 'Keeper wallet')}KEEPER_PRIVATE_KEY_ARC=${keeper.key}
KEEPER_INTERVAL_MS=5000
# Self-healing: a worker that cannot start retries from WORKER_START_RETRY_MS (doubling, up to 5 min); a keeper with no finished tick for WORKER_STALL_MS
# ends itself and Docker restarts it; a failing order backs off from KEEPER_BACKOFF_BASE_MS up to KEEPER_BACKOFF_MAX_MS while the others keep being served.
WORKER_STALL_MS=180000
WORKER_START_RETRY_MS=15000
KEEPER_BACKOFF_BASE_MS=1000
KEEPER_BACKOFF_MAX_MS=60000

# ---- Gasless orders and the free mint for bridge deposits ----------------------------------------------------------
# The ArcForwarder that the order contract trusts (public) and the RELAYER wallet that pays the gas for traders. The relayer is a
# separate hot wallet that holds only gas money: never the keeper, never the contract owner. Without both, traders pay their own gas.
VITE_FORWARDER_ADDRESS_ARC_MAINNET=${carry('VITE_FORWARDER_ADDRESS_ARC_MAINNET')}
${keeperNote(relayer, 'Relayer wallet')}RELAYER_PRIVATE_KEY_ARC=${relayer.key}
# false turns gasless and the free mint off everywhere. The limits bound what the relayer can spend.
RELAY_ENABLED=
RELAY_DAILY_TX=500
# Per client network (an IPv4 address or an IPv6 /64) per UTC day. Empty: a tenth of RELAY_DAILY_TX, at least 5.
RELAY_PER_IP_DAILY=
RELAY_PER_WALLET_HOURLY=30
RELAY_MIN_GAS_PRICE_GWEI=20
RELAY_MAX_GAS=1500000

# ---- Bridge (Circle CCTP deposits) -------------------------------------------------------------------------------------------
# The bridge receiver takes the platform fee on deposits. Its owner sets the fee on chain (0 to 1%) with one transaction, no redeploy,
# and the app and the admin read it from the chain. Empty: deposits go straight to the trader and no fee is taken.
# The deploy transaction is where the admin's Bridge ledger starts reading the receiver's events.
VITE_BRIDGE_RECEIVER_ADDRESS_ARC_MAINNET=${carry('VITE_BRIDGE_RECEIVER_ADDRESS_ARC_MAINNET')}
VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_MAINNET=${carry('VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_MAINNET')}

# ---- Platform fee on market swaps -----------------------------------------------------------------
# 30 = 0.30% of the sell amount, paid by the aggregator to the recipient inside the swap. 0 = off. Max 100.
PLATFORM_FEE_BPS=0
PLATFORM_FEE_RECIPIENT=${carry('PLATFORM_FEE_RECIPIENT')}

# ---- Quote providers --------------------------------------------------------------------------------
# Every route is compared and the best one is used. KyberSwap, OpenOcean, SushiSwap and LI.FI need no key; 0x needs one.
# OpenOcean and SushiSwap keep 20% of a platform fee they collect; PLATFORM_FEE_FULL_SHARE_ONLY=true leaves them out of fee swaps.
GATEWAY_PROVIDERS=0x,kyber,openocean,lifi,sushi
# Optional. Adds 0x.
ZEROEX_API_KEY=
# Optional. Without it LI.FI allows about 75 quotes in two hours and is asked only when a swap is being made.
LIFI_API_KEY=
PLATFORM_FEE_FULL_SHARE_ONLY=false

# ---- RPC (comma-separated: each worker starts at a different endpoint and a refused one rests, see docs/rpc-scaling.md) ----
# The four public endpoints Arc lists, no key needed.
# A paid provider (Alchemy and the like) goes in RPC_PRIMARY_URL_Arc: every process tries it first and falls back to the list.
# Its URL carries your key, so it stays server side: never put it in a VITE_ setting.
RPC_URL_Arc=${carry('RPC_URL_Arc', 'https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.drpc.mainnet.arc.io,https://rpc.quicknode.mainnet.arc.io')}
RPC_PRIMARY_URL_Arc=${carry('RPC_PRIMARY_URL_Arc')}
VITE_RPC_URL_ARC=${carry('VITE_RPC_URL_ARC', 'https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.drpc.mainnet.arc.io,https://rpc.quicknode.mainnet.arc.io')}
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

# ---- Agent: chat model and voice (all optional; the Agent works without them, with fixed rules) ---------------------------------
# Pick the provider and model in the app (Admin > Models). These only supply the keys; a key can also be saved from Admin > API keys.
OPENROUTER_API_KEY=
GEMINI_API_KEY=
OPENAI_API_KEY=
AGENT_LLM_DAILY_CALLS=2000
# Voice (the microphone button): Groq's free whisper tier. Empty = voice off.
GROQ_API_KEY=
AGENT_STT_DAILY_CALLS=500
AGENT_STT_MAX_SECONDS=60
# How long the Agent's wallet sign-in lasts, in hours. Empty = 168 (seven days).
USER_SESSION_TTL_HOURS=

# ---- Market data (Markets page, sparklines, Trade chart): free sources, no key ----------------------------------------------------
# DexScreener (pools) is the first source and GeckoTerminal (candles and the network-wide pool list) the second. GeckoTerminal allows about 5 calls
# a minute without a key: this process stays under it (GECKO_CALLS_PER_MIN, at most 5), keeps part for the Trade chart, caches, and serves the last good answer.
GECKO_CALLS_PER_MIN=5
# Optional: a free CoinGecko Demo key (coingecko.com, "Demo" plan) adds chart capacity, up to COINGECKO_CALLS_PER_DAY calls a day.
COINGECKO_API_KEY=
COINGECKO_CALLS_PER_DAY=320

# ---- Images ------------------------------------------------------------------------------------------------------------------------------
# Which build of ghcr.io/yaminyann/tactora-api and tactora-web to run: latest, or a commit sha from the Images workflow to pin or roll back.
TACTORA_TAG=latest

# ---- Edge ---------------------------------------------------------------------------------------------------
# Hops between the internet and the api: Coolify proxy + nginx = 2 (add 1 behind Cloudflare).
TRUSTED_PROXY_HOPS=2
# Your public origin, e.g. https://terminal.example.com (blocks other sites from using your quote service).
ALLOWED_ORIGINS=
ALERT_WEBHOOK_URL=
# Browsers read chain data through the api's cached, read-only RPC proxy first. false = straight to the RPC providers.
VITE_RPC_PROXY=
# Optional tuning: every per-client rate limit is multiplied by this (2 doubles them); idle connections close after this many seconds.
RATE_LIMIT_SCALE=1
HTTP_IDLE_TIMEOUT_S=90
`

mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, lines, { mode: 0o600 })
console.log(`Wrote ${out}`)
console.log(`  ADMIN_TOKEN        generated (${adminToken.length} chars)`)
console.log(`  SECRETS_ENCRYPTION_KEY generated (${secretsKey.length} chars)`)
console.log('  POSTGRES_PASSWORD, REDIS_PASSWORD generated')
if (keeper.address) console.log(`  keeper     ${keeper.address}  <- fund with a few USDC for gas`)
if (relayer.address) console.log(`  relayer    ${relayer.address}  <- fund with a few USDC for gas`)
if (!keeper.key) console.log('  KEEPER_PRIVATE_KEY_ARC is empty: set it, or re-run with --new-keeper-key')
console.log(`Next: bun run scripts/coolify/preflight.ts ${out}`)
