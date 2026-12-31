/**
 * Backend for the trading terminal.
 *  - GET /health   provider status. Public view is redacted; operators (see ADMIN_TOKEN) get full detail
 *  - GET /metrics  counters for operators only
 *  - GET /tokens   tradable token list for a chain (KyberSwap registry, filtered and cached)
 *  - GET /market/token, /market/candles, /market/trades   price, pool, chart and trades for any listed token: the chain first (tape.ts),
 *    then DexScreener and GeckoTerminal, all free and cached so any number of visitors costs the same (MARKET_TAPE=off: APIs only)
 *  - GET /price    indicative 0x price (no transaction data), cached briefly and coalesced
 *  - GET /quote    firm 0x quote including the transaction to sign (never cached)
 *  - POST /agent-chat  the Agent's AI (off until an admin chooses a provider): a question with its live context, answered by the
 *                      chosen model with a fallback, streamed, cached for a few seconds (agent-chat.ts, agent-context.ts)
 *  - GET/PUT /admin/agent-llm, POST /admin/agent-llm/test, GET /admin/agent-llm/models   admin choice of chat model and fallback (operator only)
 *  - /admin/auth/*   wallet sign-in for platform admins (PLATFORM_ADMIN_ADDRESSES); /admin/session, /admin/platform/stats, /admin/secrets  platform dashboard (admin only)
 * Run with `bun run server`. The Vite dev server proxies /api to this process.
 *
 * Roles (ROLE, default all):
 *   all   this process serves the API and also runs the keeper and the indexer (development, a single small server)
 *   api   only the API. The keeper and the indexer run as their own containers (server/worker.ts) and report here
 *         through Redis; the database (DATABASE_URL, use Postgres) and REDIS_URL are shared by all of them.
 * REDIS_URL turns on shared rate limits, shared admin sessions and a shared response cache.
 *
 * Trust and abuse controls (env, all optional):
 *   TRUSTED_PROXY_HOPS  number of reverse proxies in front of this process. 0 (default) ignores
 *                       x-forwarded-for entirely, so clients cannot choose their own rate-limit bucket
 *   ALLOWED_ORIGINS     comma-separated browser origins allowed to call /price and /quote
 *   ADMIN_TOKEN         bearer token for /metrics and detailed /health. Unset: loopback-only, direct
 *   UPSTREAM_BUDGET_PER_MIN  global cap on calls to 0x from this process (default 600)
 *   PLATFORM_FEE_BPS / PLATFORM_FEE_RECIPIENT  fee on browser market swaps, paid by the aggregator (max 100 bps)
 *   PLATFORM_ADMIN_ADDRESSES  comma-separated wallets that may sign in to the platform dashboard
 *   SECRETS_ENCRYPTION_KEY  turns on saving API keys from the dashboard (stored encrypted in DATA_DIR/secrets.json)
 *   OPENROUTER_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY / AGENT_LLM_URL / AGENT_LLM_DAILY_CALLS  chat model keys, see agent-llm.ts
 */
import { isApiError, parseQuoteRequest, ZEROEX_SUPPORTED_CHAINS } from './zerox'
import { makePool, rpcPoolStats } from './rpc-pool'
import { CHAIN_NAMES, resolveRpcUrls } from './rpc'
import { MAX_BODY_CHARS, RpcProxy } from './rpc-proxy'
import { gateway, readAllowance } from './gateway/instance'
import { NEUTRAL_TAKER, withTakerAllowance } from './gateway/gateway'
import { renderPrometheus } from './prometheus'
import { alerter } from './alerts'
import { keeperStatus, startKeeper, type KeeperHandle } from './keeper'
import { listProviders } from './automation/providers'
import { metrics, RateLimiter, SwrCache, TtlCache } from './scale'
import { clientAddress, isOperator, originAllowed, parseList, redactSecrets } from './security'
import { Relayer, bridgeReceiverFor } from './relay'
import { BridgeWatcher } from './bridge-watch'
import { checkBurn } from './bridge-source'
import { bridgeStatsFor } from './bridge-stats'
import { CCTP_ROUTES, IRIS_HOST, parseIris, ARC_DOMAIN, type CctpEnv } from '../src/trading/cctp'
import { AdminSessions, bearerToken, parseAdminAddresses } from './admin-auth'
import { SecretStore, isSecretName, validSecretValue } from './secrets'
import { computeUserStats, pageUserList } from './platform-stats'
import { createPublicClient, custom, erc20Abi, type Address, type Hex } from 'viem'
import { arc } from 'viem/chains'
import { getChain, getUsdc } from '../src/onchain-facts'
import { publicClientFor } from './rpc'
import { indexedChainIds, indexerDb, indexerProblem, indexerStatus, initIndexerReadonly, startIndexer, type IndexerHandle } from './indexer/runtime'
import { NET_KEYS, NETS, netByChainId, ordersAddressFor, scoped, type NetKey } from './networks'
import { isPaused, pushCommand, readHeartbeat, redisConfigured, redisHealthy, redisLastError, releaseLock, renewLock, setPaused, sharedAllow, tryLock, type Component } from './redis'
import { factsFrom, startWatchdog, type RelayerFacts } from './watchdog'
import { openDb, type Db } from './indexer/db'
import { redisSessionStore, redisUserSessionStore } from './session-store'
import { defaultVerify, UserSessions } from './user-auth'
import { signInSite, type SignInContext } from './siwe'
import { appendLogs, listLogs, listStrategies, parseChainId, parseLogs, parseStrategyBatch, removeStrategy, saveStrategy, MAX_PAGE as MAX_STRATEGY_PAGE } from './strategy-store'
import { appendMessages, chatStatsFor, DEFAULT_PAGE, latestMessages, MAX_PAGE, parseNewMessages, recentContext } from './chat-store'
import { activityAll, activityPage, clampPage, feeEventsFor, historyPage, orderCreations, PAGE_DEFAULT, PAGE_MAX, swapsPage } from './indexer/paged'
import { decodeActivity, GasLookup, type ActivityRow } from './activity'
import { computePnl } from './pnl'
import { adminEventsFor, clampLimit, eventCounts, historyFor, swapCount, swapsFor, userRows, validOwner } from './indexer/queries'
import { StatsFeed } from './platform-feed'
import { isEntryPoint, recordSwap } from './indexer/swaps'
import { swapTargetsFor } from './gateway/targets'
import { createTokenList } from './gateway/tokens'
import { ChartBusyError, DexData, TIMEFRAME_IDS, type Timeframe } from './market/dex'
import { activityFor, buildBoard, trendFor, type BoardMarket } from './market/board'
import { redisSparkShared, SparkStore } from './market/sparks'
import { chainReads, LiveMarkets } from './market/live'
import { PUBLIC_ARC_RPCS, SwapTape } from './market/tape'
import { parsePlatformFee } from './gateway/fee'
import { budgetMessage, budgetShares, cleanHistory, DailyBudget, parseAgentChatInput, type AgentChatInput } from './agent-chat'
import { AnswerCache, answerKey, type CachedAnswer } from './agent-cache'
import { addContext, coinsAsked, type MarketRowLike, type UsedFact } from './agent-context'
import { audioExtension, cleanLanguage, loadVoiceConfig, transcribe } from './agent-voice'
import { captureConsole } from './admin-log'
import { createAdminApi, type VoiceState } from './admin-api'
import { builtinNewsFeed, publicNews } from './news-store'
import { marketsView, probeSources } from './admin-markets'
import { countWallets, listUsers, parseWalletReport, recordWalletReport, walletProfiles, type ListedUser, type WalletCounts } from './wallet-events'
import { SettingsStore } from './admin-settings'
import { DocSync, type DocHooks } from './shared-doc'
import { SharedBudget, type Budget } from './shared-budget'
import { parseCatalog, type CatalogModel } from './openrouter-catalog'
import { pruneEvents, recordEvent, walletEventStats, type NewAgentEvent } from './agent-events'
import { candidateTokens, feeWalletTokens, type FeeToken } from './fee-wallet'
import { LlmConfigStore, PROVIDERS, ProviderHealth, UsageTracker, llmGate, pickCheapModels, providerOverview, runChain, sanitizeLlmConfig, type ChainResult, type ProviderId } from './agent-llm'

// Everything this process prints is also kept (the last 2,000 lines, secrets scrubbed) for the admin panel's log view.
captureConsole()

const role = process.env.ROLE ?? 'all'
if (role !== 'all' && role !== 'api') {
  console.error(`[api] ROLE=${role} is not an API role. Use ROLE=all or ROLE=api here; keeper and indexer workers start with server/worker.ts.`)
  process.exit(1)
}
const monolith = role === 'all'
const port = Number(process.env.API_PORT ?? 3001)
const PRICE_TTL_MS = Number(process.env.PRICE_CACHE_TTL_MS ?? 4000)
const trustedHops = Math.max(0, Math.floor(Number(process.env.TRUSTED_PROXY_HOPS ?? 0)) || 0)
const allowedOrigins = parseList(process.env.ALLOWED_ORIGINS)
const adminToken = process.env.ADMIN_TOKEN || undefined

// Per-client limits per minute. Tune with RATE_LIMIT_SCALE (e.g. 2 doubles every limit).
const scale = Math.max(0.1, Number(process.env.RATE_LIMIT_SCALE ?? 1))
const limitSpec = {
  price: Math.round(90 * scale),
  quote: Math.round(20 * scale),
  other: Math.round(240 * scale),
  swaps: Math.round(30 * scale),
  chat: Math.round(12 * scale),
  // Microphone clips sent for transcription: a few a minute is a conversation, more is a script.
  voice: Math.max(4, Math.round(10 * scale)),
  // Per signed-in wallet, on top of the per-address limit: one wallet cannot use up the model or the speech budget by changing address.
  chatWallet: Math.max(4, Math.round(20 * scale)),
  voiceWallet: Math.max(3, Math.round(10 * scale)),
  // The browser's reads go through POST /rpc/<network>: batches of a few calls every few seconds per open tab.
  rpc: Math.round(900 * scale),
  // Reading and saving the agent conversation: a few calls per message sent.
  userChat: Math.round(300 * scale),
  login: Math.max(5, Math.round(15 * scale)),
  // Public market data, answered from memory: many visitors can share one address (mobile networks, offices).
  market: Math.max(60, Math.round(600 * scale)),
  // Gasless submissions: a few per minute is a trader using the app, more is a script. A per-wallet hourly limit sits inside the relayer.
  relay: Math.max(4, Math.round(12 * scale)),
  // The app tells the backend which kind of wallet connected (a few per visit).
  walletEvent: Math.max(6, Math.round(20 * scale)),
}
const limits = Object.fromEntries(Object.entries(limitSpec).map(([k, n]) => [k, new RateLimiter(n, 60_000)])) as Record<keyof typeof limitSpec, RateLimiter>

/** One shared counter per client when Redis is on (so replicas agree), this process's own counter otherwise. */
async function allowRequest(bucket: keyof typeof limitSpec, key: string): Promise<{ allowed: boolean; retryAfter: number }> {
  if (redisConfigured()) {
    const shared = await sharedAllow(bucket, key, limitSpec[bucket], 60_000)
    if (shared) return shared
  }
  const ok = limits[bucket].allow(key)
  return { allowed: ok, retryAfter: ok ? 0 : limits[bucket].retryAfter(key) }
}

/**
 * The database for the agent conversation: the indexer's own connection when there is one (the normal deployment, Postgres), otherwise
 * the default database opened on first use (a local file for a development run). null when neither can be opened.
 */
let chatDbPromise: Promise<Db | null> | null = null
function chatDb(): Promise<Db | null> {
  const shared = indexerDb()?.db
  if (shared) return Promise.resolve(shared)
  chatDbPromise ??= openDb().catch((e: unknown) => {
    console.error('[api] the conversation database could not be opened:', e instanceof Error ? e.message.slice(0, 200) : e)
    return null
  })
  return chatDbPromise
}

const RPC_PATH = new RegExp('^/rpc/(arc)$')
const rpcProxies = new Map<NetKey, RpcProxy>()
/** One read-only RPC proxy per network, over its own endpoint pool (its own starting endpoint, so it does not queue behind the keeper). */
function rpcProxyFor(net: NetKey): RpcProxy {
  let p = rpcProxies.get(net)
  if (!p) {
    const entry = CHAIN_NAMES[NETS[net].chainId]
    const pool = makePool(resolveRpcUrls(entry.rpcName, getChain(NETS[net].chainId)?.rpcUrls ?? []), `proxy:${entry.rpcName}`)
    p = new RpcProxy((method, params) => pool.request({ method, params }), `rpc:${net}`)
    rpcProxies.set(net, p)
  }
  return p
}

// Which chat model is used is the admin's choice, kept in the data directory. Keys come from the environment.
const llmStore = new LlmConfigStore(`${process.env.DATA_DIR ?? './data'}/agent-llm.json`)
const llmUsage = new UsageTracker()
const llmHealth = new ProviderHealth()
/** The same question with the same live data is answered from here for a short while (AGENT_CACHE_TTL_S). */
const answers = new AnswerCache()
/** A question does not wait longer than this for the market figures; without them the model says it has none. */
const MARKET_WAIT_MS = 1_500
const SSE_HEADERS = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' }
const sseEvent = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const viaOf = (chain: ChainResult) => (chain.attempts[chain.attempts.length - 1]?.role === 'fallback' ? ('fallback' as const) : ('primary' as const))
const shares = budgetShares()
// With Redis the day's counts are shared by every API replica (server/shared-budget.ts, M2-5); without it each process counts its own.
const dailyBudget = (kind: string, limit: number): Budget => (redisConfigured() ? new SharedBudget(kind, limit, shares) : new DailyBudget(limit, Date.now, shares))
const voiceBudget = dailyBudget('voice', Math.max(1, Math.floor(Number(process.env.AGENT_STT_DAILY_CALLS ?? 500)) || 500))
const chatBudget = dailyBudget('chat', Math.max(1, Math.floor(Number(process.env.AGENT_LLM_DAILY_CALLS ?? 2000)) || 2000))
for (const b of [voiceBudget, chatBudget]) if (b instanceof SharedBudget) setInterval(() => void b.refresh(), 5_000).unref()
let openRouterModels: { at: number; models: ReturnType<typeof pickCheapModels> } | null = null
let catalogCache: { at: number; models: CatalogModel[] } | null = null
/** OpenRouter's whole public model list, parsed and kept for an hour. A failed refresh keeps serving the old list. */
async function loadCatalog(): Promise<CatalogModel[]> {
  if (catalogCache && Date.now() - catalogCache.at < 3_600_000) return catalogCache.models
  try {
    const res = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(10_000) })
    if (!res.ok) throw new Error('model list unavailable')
    catalogCache = { at: Date.now(), models: parseCatalog(await res.json()) }
  } catch (e) {
    if (!catalogCache) throw e
  }
  return catalogCache.models
}

const adminSettings = new SettingsStore(`${process.env.DATA_DIR ?? './data'}/admin-settings.json`)
/** Voice needs a key on the server (that is what makes it possible) and the operator switch on (which can only turn a working setup off). */
function voiceState(): VoiceState {
  const raw = loadVoiceConfig()
  const switchedOn = adminSettings.get().voiceEnabled
  return { config: raw !== null && switchedOn ? raw : null, keyPresent: raw !== null, switchedOn }
}
const currentVoice = () => voiceState().config
let activeStreams = 0

/** Saves one line of the admin event log (model call, voice clip, admin action). Never waits, never fails the request, never holds text anyone wrote. */
function logEvent(e: NewAgentEvent): void {
  void chatDb().then((db) => recordEvent(db, e)).catch(() => undefined)
}

// Platform admins sign in with their wallet. ADMIN_TOKEN stays as the break-glass key.
const adminList = parseAdminAddresses(process.env.PLATFORM_ADMIN_ADDRESSES)
for (const p of adminList.problems) console.warn(`[api] ${p}`)
const sessions = new AdminSessions(adminList.addresses, { store: redisConfigured() ? redisSessionStore : undefined })
// Visitors sign in with their wallet to read and keep their own agent conversation. Smart-contract wallets (the passkey wallet) are
// accepted through the contract's own signature check on the network the visitor is on.
const userSessions = new UserSessions({
  store: redisConfigured() ? redisUserSessionStore : undefined,
  persistPath: `${process.env.DATA_DIR ?? './data'}/user-sessions.json`,
  sessionTtlMs: Number(process.env.USER_SESSION_TTL_HOURS) > 0 ? Number(process.env.USER_SESSION_TTL_HOURS) * 3_600_000 : undefined,
  verify: defaultVerify((address, message, signature, chainId) => {
    const id = chainId !== undefined && CHAIN_NAMES[chainId] ? chainId : NETS[defaultNet].chainId
    return publicClientFor(id).verifyMessage({ address: address as Address, message, signature })
  }),
})
console.log(`[api] platform admins: ${adminList.addresses.length}`)
if (adminList.addresses.length > 0 && allowedOrigins.length === 0) {
  console.warn('[api] ALLOWED_ORIGINS is empty: the admin wallet sign-in works on a local host only. Set it to your public origin (for example https://tactora.xyz). ADMIN_TOKEN still opens the admin API.')
}
// Keys saved from the dashboard (encrypted). A saved key is copied into process.env, so existing code picks it up.
const secretStore = new SecretStore(`${process.env.DATA_DIR ?? './data'}/secrets.json`, process.env.SECRETS_ENCRYPTION_KEY || undefined)
if (secretStore.problem) console.warn(`[api] ${secretStore.problem}`)
// With Redis, a key, the chat model choice or the voice switch saved on one API replica reaches the others within SHARED_SYNC_MS (M2-5).
if (redisConfigured()) {
  const share = (name: string, store: { onChange(fn: () => void): void; sharing(): DocHooks }) => {
    const sync = new DocSync(name, store.sharing())
    store.onChange(() => sync.changed())
    void sync.start()
  }
  if (secretStore.enabled) share('secrets', secretStore)
  share('agent-llm', llmStore)
  share('admin-settings', adminSettings)
}
const statsCache = new Map<string, { at: number; body: unknown }>()
/** One running total of the platform numbers per indexed network and contract, brought up to date in pieces (M2-1, platform-feed.ts). */
const statsFeeds = new Map<string, StatsFeed>()

const tokenList = createTokenList()
const dexData = new DexData({
  // Capped at 5: GeckoTerminal refuses more than about that without a key, so a higher setting would only collect 429 answers.
  geckoPerMinute: Math.min(5, Math.max(1, Math.floor(Number(process.env.GECKO_CALLS_PER_MIN || 5)) || 5)),
  coingeckoKey: process.env.COINGECKO_API_KEY,
  coingeckoPerDay: Math.max(0, Math.floor(Number(process.env.COINGECKO_CALLS_PER_DAY || 320)) || 0),
  onCandles: (chainId, token, tf, candles) => sparks.offer(chainId, token, tf, candles),
})
// The day line, high and low of every listed market, read in the background and kept across restarts (server/market/sparks.ts).
const sparks = new SparkStore(dexData, { file: `${process.env.DATA_DIR ?? './data'}/market-sparks.json`, shared: redisSparkShared() })
// The chain first: every swap is read once per process (server/market/tape.ts), so visitors cost nothing upstream.
// Rotating: reading a week of swaps through one public endpoint gets it rate limited.
const marketRpc = makePool(resolveRpcUrls('Arc', PUBLIC_ARC_RPCS), 'market:Arc', { rotate: true })
const tape = process.env.MARKET_TAPE === 'off' ? null : new SwapTape({ request: marketRpc.request })
const tokenReads = createPublicClient({ chain: arc, transport: custom({ request: marketRpc.request as never }, { retryCount: 0 }), batch: { multicall: true } })
const live = new LiveMarkets(dexData, tape, chainReads(tokenReads))
// What visitors ask is worked out once every few seconds and served from memory, however many ask (nginx caches it too).
const marketCache = new SwrCache()
const boardOf = (chainId: number) => marketCache.get(`board:${chainId}`, { freshMs: 5_000, staleMs: 300_000 }, async () => buildBoard(live, chainId, await tokenList.get(chainId)))
/** The day lines of the listed markets: from the chain where the tape reaches back a day, else from the store above. */
async function dayLines(chainId: number, markets: BoardMarket[]) {
  const own = await Promise.all(markets.map(async (m) => ({ market: m, line: await live.dayLine(chainId, m.token) })))
  const out = await sparks.many(chainId, own.filter((x) => !x.line).map((x) => x.market))
  for (const { market, line } of own) if (line) out.sparks[market.token.toLowerCase()] = line
  return out
}
/** Starts the background reading; only the first call does anything. It only reads what the chain cannot say. */
const warmSparks = (chainId: number) =>
  sparks.start(chainId, async () => {
    const markets = (await boardOf(chainId)).markets
    const lines = await Promise.all(markets.map((m) => live.dayLine(chainId, m.token)))
    return markets.filter((_, i) => !lines[i])
  })
const platform = parsePlatformFee()
if (platform.problem) console.warn(`[api] ${platform.problem}`)
if (platform.fee) console.log(`[api] platform fee ${platform.fee.bps} bps to ${platform.fee.recipient} on browser market swaps`)
/** Adds the platform fee to a browser swap request. Keepers call the gateway directly and never get it. */
const withFee = <T extends object>(req: T) => (platform.fee ? { ...req, fee: platform.fee } : req)

/** Null when the promise is not done in time (or fails). */
function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([p, new Promise<null>((done) => (timer = setTimeout(() => done(null), ms)))])
    .catch(() => null)
    .finally(() => clearTimeout(timer))
}

/** Coins asked about that the list of markets leaves out (a reference coin such as EURC, or a thin pool), read on their own. */
async function offBoardRows(input: AgentChatInput, chainId: number, onBoard: BoardMarket[]): Promise<MarketRowLike[]> {
  const listed = await tokenList.get(chainId)
  const known = new Set(onBoard.map((m) => m.symbol.toLowerCase()))
  const wanted = coinsAsked(input, listed).all.filter((s) => !known.has(s.toLowerCase())).slice(0, 2)
  const rows = await Promise.all(
    wanted.map(async (symbol): Promise<MarketRowLike | null> => {
      const t = listed.find((x) => x.symbol.toLowerCase() === symbol.toLowerCase())
      if (!t) return null
      const address = t.address.toLowerCase()
      const m = (await marketCache.get(`chat-token:${chainId}:${address}`, { freshMs: 10_000, staleMs: 300_000 }, () => live.tokenView(chainId, address))).market
      return m ? { symbol: t.symbol, name: t.name, priceUsd: m.priceUsd, change24hPct: m.change24hPct, volume24hUsd: m.volume24hUsd, liquidityUsd: m.liquidityUsd, dex: m.dex } : null
    }),
  )
  return rows.filter((r): r is MarketRowLike => r !== null)
}

/**
 * The live figures a chat question may quote, from this server's own market data (never from the browser). AGENT_CHAT_MARKET=off
 * leaves them out. Returns the figures shown under the answer.
 */
async function chatContext(input: AgentChatInput): Promise<UsedFact[]> {
  const chainId = NETS[defaultNet].chainId
  const board = process.env.AGENT_CHAT_MARKET === 'off' ? null : await within(boardOf(chainId), MARKET_WAIT_MS)
  if (!board) return addContext(input, null, platform.fee?.bps)
  const extra = await within(offBoardRows(input, chainId, board.markets), MARKET_WAIT_MS)
  return addContext(input, [...board.markets, ...(extra ?? [])], platform.fee?.bps)
}

const priceCache = new TtlCache<{ status: number; body: unknown }>(PRICE_TTL_MS, 1000, 'price')
// Per-wallet allowance view of a shared price, cached just as briefly.
const allowanceCache = new TtlCache<{ status: number; body: unknown }>(PRICE_TTL_MS, 5000)

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
  })
}

/** A public market answer: one load per key however many ask, kept `freshS` seconds and then refreshed behind the next request. */
async function cachedJson(key: string, freshS: number, staleS: number, load: () => Promise<unknown>): Promise<Response> {
  const body = await marketCache.get(key, { freshMs: freshS * 1000, staleMs: staleS * 1000 }, load)
  return json(body, 200, { 'cache-control': `public, max-age=${freshS}` })
}

// ---------- keeper and indexer: in this process (ROLE=all) or in their own containers (ROLE=api) ----------

let keeperHandle: KeeperHandle | null = null
let indexerHandle: IndexerHandle | null = null
const localPaused: Record<Component, boolean> = { keeper: false, indexer: false }
const lockOwner = `${process.env.HOSTNAME ?? 'local'}:${process.pid}`

// The one network this backend serves. A single process (ROLE=all) runs the keeper and the indexer for it; with separate
// workers the API reads each worker's state through Redis.
const localNet: NetKey = 'arc'
const apiNets: NetKey[] = [localNet]
const defaultNet: NetKey = localNet

/**
 * The site and chain a wallet sign-in message names (EIP-4361, see siwe.ts), or the answer to send when the request is refused.
 * `chain` is what the wallet reported; an unknown or missing chain names the default network, because the chain is only a label.
 */
function signInContext(req: Request, chain: unknown, requireConfigured: boolean): { ok: true; ctx: SignInContext } | { ok: false; res: Response } {
  const site = signInSite(allowedOrigins, { origin: req.headers.get('origin'), referer: req.headers.get('referer'), host: req.headers.get('host') }, { requireConfigured })
  if (!site.ok) return { ok: false, res: json({ error: { code: site.code, message: site.message } }, 403) }
  const asked = chain === null || chain === undefined || chain === '' ? NaN : Number(chain)
  return { ok: true, ctx: { ...site.ctx, chainId: netByChainId(asked) ? asked : NETS[defaultNet].chainId } }
}

/** The network a request is about: ?network=arc or ?chainId=<id>; the default network when neither is given. */
function netOf(url: URL, bodyChainId?: unknown): NetKey | null {
  const byName = url.searchParams.get('network')
  const raw = bodyChainId ?? url.searchParams.get('chainId')
  const chain = raw === null || raw === undefined || raw === '' ? null : Number(raw)
  const net = byName ? (NET_KEYS.includes(byName as NetKey) ? (byName as NetKey) : null) : chain !== null ? (netByChainId(chain)?.key ?? null) : defaultNet
  return net && apiNets.includes(net) ? net : null
}
const relayers = new Map<NetKey, Relayer>()
/** One server-side bridge watcher per network: it finishes a deposit (mints on Arc) after the browser tab has been closed. */
const bridgeWatchers = new Map<NetKey, BridgeWatcher>()
function bridgeWatcherFor(net: NetKey): BridgeWatcher {
  let w = bridgeWatchers.get(net)
  if (!w) {
    const env: CctpEnv = 'mainnet'
    const relayer = relayers.get(net) ?? relayers.set(net, new Relayer(net)).get(net)!
    w = new BridgeWatcher({
      env,
      attest: async (domain, tx) => parseIris(await irisMessages(env, domain, tx)),
      burn: async (domain, tx) => {
        const route = CCTP_ROUTES.find((r) => r.env === env && r.domain === domain)
        return route ? checkBurn(route, tx) : 'not_burn'
      },
      mint: async (message, attestation) => {
        const out = await relayer.mint({ message, attestation })
        return out.ok ? { ok: true } : { ok: false, status: out.status }
      },
    })
    w.start()
    bridgeWatchers.set(net, w)
  }
  return w
}
const cctpCache = new TtlCache<unknown>(3_000, 200, 'cctp')
/** One read of Circle's attestation service, cached for a few seconds so many tabs and the server-side watcher cost Circle one request. */
function irisGet(target: string, isFees: boolean): Promise<unknown> {
  return cctpCache.get(target, async () => {
    const res = await fetch(target, { signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json' } })
    // Circle answers 404 for a burn it has not seen yet: that is "pending", not an error.
    if (res.status === 404) return isFees ? null : { messages: [] }
    if (!res.ok) throw new Error(`iris ${res.status}`)
    return (await res.json()) as unknown
  })
}
const irisMessages = (env: CctpEnv, domain: number, tx: string) => irisGet(`${IRIS_HOST[env]}/v2/messages/${domain}?transactionHash=${tx.toLowerCase()}`, false)
const badNetwork = () => json({ error: { code: 'NETWORK_NOT_SERVED', message: `This backend serves: ${apiNets.map((n) => NETS[n].label).join(', ')}.` } }, 400)

function startLocalKeeper() {
  keeperHandle = startKeeper(redisConfigured() ? { lockItem: (k) => tryLock(`item:${localNet}:${k}`, lockOwner, 90_000), unlockItem: (k) => releaseLock(`item:${localNet}:${k}`, lockOwner) } : {})
}
async function startLocalIndexer() {
  indexerHandle = await startIndexer()
}

const NO_WORKER = 'No worker is reporting. Check that its container is running and that REDIS_URL, DATABASE_URL and the contract address are set.'
async function keeperView(net: NetKey = defaultNet) {
  if (monolith) {
    return { ...keeperStatus(), leader: true, paused: localPaused.keeper, worker: false, heartbeatAgeSec: 0 }
  }
  const id = scoped('keeper', net)
  const hb = await readHeartbeat(id)
  const base = { ...keeperStatus(), network: net, running: false, enabled: false, keeperAddress: null as string | null, lastTick: null as number | null, executed: 0, openOrders: 0, openDcas: 0, backedOff: 0, notes: [] as string[] }
  if (!hb) return { ...base, lastError: NO_WORKER, leader: false, paused: await isPaused(id), worker: false, heartbeatAgeSec: null as number | null }
  return { ...base, ...(hb.status as Partial<typeof base>), leader: hb.leader, paused: hb.paused, worker: true, heartbeatAgeSec: hb.ageSec as number | null, instance: hb.instance, bootedAt: hb.bootedAt ?? null }
}

async function indexerView(net: NetKey = defaultNet) {
  const chainId = NETS[net].chainId
  const contract = ordersAddressFor(net) ?? null
  if (monolith) {
    return { ...indexerStatus(), leader: true, paused: localPaused.indexer, worker: false, heartbeatAgeSec: 0 }
  }
  const id = scoped('indexer', net)
  const hb = await readHeartbeat(id)
  const base = { ...indexerStatus(), chainId, contract }
  if (!hb) return { ...base, running: false, lastError: indexerProblem(net) ?? NO_WORKER, leader: false, paused: await isPaused(id), worker: false, heartbeatAgeSec: null as number | null }
  return { ...base, ...(hb.status as Partial<typeof base>), leader: hb.leader, paused: hb.paused, worker: true, heartbeatAgeSec: hb.ageSec as number | null, instance: hb.instance, bootedAt: hb.bootedAt ?? null }
}

async function databaseView() {
  const idx = indexerDb()
  const url = process.env.DATABASE_URL ?? 'sqlite://./data/indexer.db'
  const kind = url.startsWith('postgres') ? 'postgres' : 'sqlite'
  if (!idx) return { kind, ok: false, open: false, error: 'The database is not open in this process (the indexer is off, or no network has a contract address yet).' }
  try {
    await idx.db`select 1`
    return { kind, ok: true, open: true, error: null as string | null }
  } catch (e) {
    return { kind, ok: false, open: true, error: e instanceof Error ? e.message.slice(0, 160) : 'query failed' }
  }
}

/** Everything the admin page's system tab shows. Operator only. */
async function systemView() {
  const [database, redisOk, perNet] = await Promise.all([
    databaseView(),
    redisHealthy(),
    Promise.all(apiNets.map(async (n) => [n, { label: NETS[n].label, chainId: NETS[n].chainId, contract: ordersAddressFor(n) ?? null, keeper: await keeperView(n), indexer: await indexerView(n) }] as const)),
  ])
  const networks = Object.fromEntries(perNet)
  return {
    role,
    distributed: !monolith,
    redis: { configured: redisConfigured(), ok: redisOk, error: redisConfigured() && !redisOk ? redisLastError() : null },
    database,
    defaultNetwork: defaultNet,
    networks,
    gateway: gateway.status(),
    uptimeSeconds: Math.floor((Date.now() - metrics.startedAt) / 1000),
    now: Date.now(),
  }
}

/** Restart, pause or resume the keeper or the indexer of one network, whichever process runs it. */
async function controlComponent(net: NetKey, component: Component, action: 'restart' | 'pause' | 'resume'): Promise<{ ok: boolean; message: string }> {
  const label = `${NETS[net].label} ${component}`
  if (!monolith) {
    const id = scoped(component, net)
    if (!redisConfigured() || !(await redisHealthy())) return { ok: false, message: 'Controlling a separate worker needs Redis, and Redis is not answering.' }
    if (action === 'restart') return (await pushCommand(id, 'restart')) ? { ok: true, message: `Restart sent to the ${label} worker. It restarts within a few seconds.` } : { ok: false, message: 'Could not send the command.' }
    await setPaused(id, action === 'pause')
    return { ok: true, message: `${label} ${action === 'pause' ? 'paused' : 'resumed'}. Workers see it within a few seconds.` }
  }
  const stop = () => (component === 'keeper' ? keeperHandle?.stop() : indexerHandle?.stop())
  const start = async () => (component === 'keeper' ? startLocalKeeper() : startLocalIndexer())
  if (action === 'pause') {
    localPaused[component] = true
    stop()
    return { ok: true, message: `${component} paused.` }
  }
  if (action === 'resume') localPaused[component] = false
  if (localPaused[component]) return { ok: false, message: `${component} is paused. Resume it first.` }
  stop()
  await start()
  return { ok: true, message: `${component} ${action === 'resume' ? 'resumed' : 'restarted'}.` }
}

/** A few seconds of shared cache (Redis when it is on) in front of the history reads: many people asking at once cost one database read. */
const activityCache = new TtlCache<unknown>(Number(process.env.HISTORY_CACHE_MS ?? 5_000) || 5_000, 2_000, 'activity')
const pnlCache = new TtlCache<unknown>(Number(process.env.PNL_CACHE_MS ?? 10_000) || 10_000, 1_000, 'pnl')
const PNL_ROW_CAP = 5_000
const PNL_GAS_ROWS = 60
/** The `days` window of /pnl: a whole number of days up to ten years, or 0 for the whole log. */
const pnlDays = (v: string | null): number => (v !== null && /^\d{1,4}$/.test(v) && Number(v) <= 3650 ? Number(v) : 0)

const chunks = <T,>(list: T[], size: number): T[][] => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size))

/** Raw log rows to readable ones: order type from the creation event, fees from the filling transaction's events. Queries run in slices. */
async function decodeAll(idx: { db: Db; chainId: number; contract?: string }, owner: string, raw: Parameters<typeof decodeActivity>[0]): Promise<ActivityRow[]> {
  const ids = [...new Set(raw.filter((x) => x.src === 'e' && x.itemId).map((x) => x.itemId as string))]
  const hashes = [...new Set(raw.map((x) => x.txHash))]
  const creations = new Map<string, Record<string, unknown>>()
  for (const part of chunks(ids, 400)) for (const [k, v] of await orderCreations(idx.db, { chainId: idx.chainId, contract: idx.contract, owner, ids: part })) creations.set(k, v)
  const feeEvents = (await Promise.all(chunks(hashes, 400).map((part) => feeEventsFor(idx.db, { chainId: idx.chainId, contract: idx.contract, txHashes: part })))).flat()
  return decodeActivity(raw, creations, feeEvents, getUsdc(idx.chainId)?.address ?? '')
}

interface PlatformBody {
  stats: { users: { total: number; active7d: number; new7d: number } }
  wallets: WalletCounts
  /** The traders and the wallets that only connected. Built for the users page only. */
  listed: ListedUser[]
}
/** One page of the platform's users, filtered, sorted and cut on the server so the browser never holds the whole list. */
function pageUsers(body: PlatformBody, url: URL) {
  const page = pageUserList(body.listed, body.stats.users, { q: url.searchParams.get('q'), sort: url.searchParams.get('sort'), page: url.searchParams.get('page'), limit: url.searchParams.get('limit'), kind: url.searchParams.get('kind') })
  return { ...page, wallets: body.wallets }
}

const actorOf = (address: string | null | undefined) => (address ? `${address.slice(0, 6)}..${address.slice(-4)}` : 'operator token')

// Circle's passkey service. Without a Client Key it answers 401 or 404, which still shows it can be reached from this server.
const CIRCLE_PASSKEY_URL = (process.env.VITE_CIRCLE_CLIENT_URL ?? '').trim().replace(/\/+$/, '') || 'https://modular-sdk.circle.com/v1/rpc/w3s/buidl'

const adminApi = createAdminApi({
  chatDb,
  llmStore,
  llmUsage,
  gate: llmGate,
  gateMax: llmGate.capacity,
  budgets: { chat: () => chatBudget.remaining, voice: () => voiceBudget.remaining },
  voice: voiceState,
  settings: adminSettings,
  systemView,
  activeStreams: () => activeStreams,
  clearCaches: () => {
    const n = priceCache.clear() + allowanceCache.clear() + activityCache.clear() + pnlCache.clear() + answers.clear() + statsCache.size + statsFeeds.size
    statsCache.clear()
    // The next dashboard request reads the whole history again, which repairs the running totals if rows were ever changed behind them.
    statsFeeds.clear()
    return n
  },
  rpcStats: rpcPoolStats,
  http: () => ({ ...metrics.http }),
  startedAt: metrics.startedAt,
  blockNumber: (chainId) => publicClientFor(chainId).getBlockNumber(),
  catalog: loadCatalog,
  catalogIfCached: () => catalogCache?.models ?? null,
  catalogFetchedAt: () => catalogCache?.at ?? null,
  markets: (chainId) => marketsView(dexData, tokenList, chainId),
  probe: () => probeSources({ tokens: tokenList, circleUrl: CIRCLE_PASSKEY_URL }),
  sourceHealth: () => dexData.health().sources,
  walletExtras: async () => ({
    relayers: await Promise.all(
      apiNets.map(async (n) => {
        const relayer = relayers.get(n) ?? relayers.set(n, new Relayer(n)).get(n)!
        const st = await relayer.status()
        return { network: n, label: NETS[n].label, enabled: st.enabled, reason: st.reason, address: st.relayer, balanceUsdc: st.balanceUsdc, usedToday: st.usedToday, dailyCap: st.dailyCap, mintEnabled: st.mint.enabled, forwarder: st.forwarder }
      }),
    ),
    circle: (await probeSources({ circleUrl: CIRCLE_PASSKEY_URL, only: ['circle'] }))[0] ?? null,
  }),
})

// The event log keeps 30 days: old rows are removed at start and every six hours.
const pruneOld = () => void chatDb().then((db) => (db ? pruneEvents(db) : 0)).catch(() => 0)
setTimeout(pruneOld, 30_000).unref?.()
setInterval(pruneOld, 6 * 3_600_000).unref?.()

const gasLookups = new Map<number, GasLookup>()
/** Receipts for the gas column, one cache per chain. */
function gasLookupFor(chainId: number): GasLookup {
  let g = gasLookups.get(chainId)
  if (!g) {
    const client = publicClientFor(chainId)
    g = new GasLookup(async (hash) => {
      const r = await client.getTransactionReceipt({ hash: hash as Hex })
      // A passkey wallet's transaction is a bundle: its gas covers every operation in it and may be paid by a sponsor, so the
      // wallet's own cost is not known from here. Shown as a dash, never as a guess.
      if (isEntryPoint(r.to)) return null
      return { gasUsed: r.gasUsed, effectiveGasPrice: r.effectiveGasPrice }
    })
    gasLookups.set(chainId, g)
  }
  return g
}

// A rejected promise nobody awaited is logged (secrets removed) and the API keeps serving; a truly broken process ends so Docker restarts it.
process.on('unhandledRejection', (r) => console.error(`[api] unhandled rejection: ${redactSecrets(r instanceof Error ? r.message : String(r)).slice(0, 300)}`))
process.on('uncaughtException', (e) => {
  console.error(`[api] uncaught exception, exiting so the container restarts: ${redactSecrets(e.message).slice(0, 300)}`)
  process.exit(1)
})

const server = Bun.serve({
  port,
  // Bun closes a connection that sends nothing for 10 seconds by default. A language model or a speech service can take longer than
  // that to answer, so the limit is raised (seconds, 255 at most). Streams also send a keep-alive line, see the chat route.
  idleTimeout: Math.min(255, Math.max(10, Math.floor(Number(process.env.HTTP_IDLE_TIMEOUT_S ?? 90)) || 90)),
  // Bun accepts 128 MB bodies by default. The largest real body is a voice clip (nginx allows 4 MB), so nothing bigger is read at all.
  maxRequestBodySize: Math.min(32 * 1024 * 1024, Math.max(64 * 1024, Math.floor(Number(process.env.MAX_REQUEST_BODY_BYTES ?? 4 * 1024 * 1024)) || 4 * 1024 * 1024)),
  // Anything a route did not catch: one plain line for the client, the detail (with secrets removed) only in the server log. Never a stack.
  error(e) {
    metrics.http.upstreamErrors += 1
    console.error(`[api] unhandled error: ${redactSecrets(e instanceof Error ? e.message : String(e)).slice(0, 300)}`)
    return json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Try again in a moment.' } }, 500)
  },
  async fetch(req, srv) {
    metrics.http.requests += 1
    const url = new URL(req.url)
    const isSwapReport = req.method === 'POST' && url.pathname === '/swaps'
    const isChat = req.method === 'POST' && url.pathname === '/agent-chat'
    const isTranscribe = req.method === 'POST' && url.pathname === '/agent/transcribe'
    const rpcMatch = req.method === 'POST' ? RPC_PATH.exec(url.pathname) : null
    const isRpc = rpcMatch !== null
    const isUserAuth = req.method === 'POST' && url.pathname.startsWith('/auth/user/')
    const isChatStore = url.pathname === '/chat'
    const isStrategyStore = url.pathname === '/strategies' || url.pathname.startsWith('/strategies/')
    const isRelaySubmit = req.method === 'POST' && (url.pathname === '/relay/submit' || url.pathname === '/relay/mint' || url.pathname === '/relay/watch')
    const isWalletEvent = req.method === 'POST' && url.pathname === '/wallet/event'
    const isLlmAdmin = url.pathname.startsWith('/admin/agent-llm')
    const isAdminPath = url.pathname.startsWith('/admin/')
    if (req.method !== 'GET' && !isSwapReport && !isChat && !isTranscribe && !isRpc && !isUserAuth && !isChatStore && !isStrategyStore && !isRelaySubmit && !isWalletEvent && !(isAdminPath && (req.method === 'PUT' || req.method === 'POST' || req.method === 'DELETE'))) {
      return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'GET only (POST /swaps reports a confirmed swap, POST /agent-chat asks the optional chat model)' } }, 405)
    }

    const socketIp = srv.requestIP(req)?.address
    const isMarketRead = url.pathname.startsWith('/market/') || url.pathname === '/tokens'
    const bucket = url.pathname === '/price' ? 'price' : url.pathname === '/quote' ? 'quote' : isSwapReport ? 'swaps' : isChat ? 'chat' : isTranscribe ? 'voice' : isRpc ? 'rpc' : isRelaySubmit ? 'relay' : isWalletEvent ? 'walletEvent' : isUserAuth ? 'login' : isChatStore || isStrategyStore ? 'userChat' : url.pathname.startsWith('/admin/auth/') ? 'login' : isMarketRead ? 'market' : 'other'
    const key = clientAddress(req.headers, socketIp, trustedHops)
    const verdict = await allowRequest(bucket, key)
    if (!verdict.allowed) {
      metrics.http.rateLimited += 1
      return json({ error: { code: 'RATE_LIMITED', message: 'Too many requests. Slow down and retry.' } }, 429, {
        'retry-after': String(verdict.retryAfter),
      })
    }

    // Operator = the ADMIN_TOKEN bearer, or a platform admin's wallet session. Both see detailed status and use admin routes.
    const session = await sessions.verifyAsync(bearerToken(req.headers.get('authorization')))
    const operator = isOperator(req.headers, socketIp, adminToken) || session !== null

    if (url.pathname === '/health') {
      const keeper = await keeperView()
      const indexerNow = await indexerView()
      // Both networks at a glance (public: contract addresses are public, errors stay with the operators).
      const networks = Object.fromEntries(
        await Promise.all(
          apiNets.map(async (n) => {
            const [k, i] = await Promise.all([keeperView(n), indexerView(n)])
            return [n, { label: NETS[n].label, chainId: NETS[n].chainId, contract: ordersAddressFor(n) ?? null, keeper: { running: k.running, leader: k.leader, paused: k.paused }, indexer: { running: i.running, lagBlocks: i.lagBlocks, paused: i.paused } }] as const
          }),
        ),
      )
      // The public view hides the keeper address, raw errors (an error string can embed an RPC URL) and what else only an operator needs:
      // the worker's notes, why it did not start and which instance it is.
      const view = operator
        ? keeper
        : { ...keeper, keeperAddress: null, balanceUsdc: undefined, lastError: keeper.lastError ? 'Keeper reported an error. Details are restricted to operators.' : null, notes: [], startError: undefined, instance: undefined }
      return json({
        ok: true,
        zeroEx: { configured: gateway.status().some((p) => p.id === '0x' && p.configured), chains: [...ZEROEX_SUPPORTED_CHAINS] },
        gateway: { configured: gateway.configured, providers: gateway.status() },
        keeper: view,
        indexer: operator ? indexerNow : { ...indexerNow, lastError: indexerNow.lastError ? 'Indexer reported an error. Details are restricted to operators.' : null, startError: undefined, instance: undefined },
        automationProviders: listProviders(keeper.running),
        defaultNetwork: defaultNet,
        networks,
        agentChat: { enabled: llmStore.get().enabled, mode: llmStore.get().fallback ? 'fallback' : 'single' },
        agentVoice: { enabled: currentVoice() !== null, maxSeconds: currentVoice()?.maxSeconds ?? 0 },
        platformFee: platform.fee ? { bps: platform.fee.bps, ...(operator ? { recipient: platform.fee.recipient } : {}) } : null,
        ...(operator && platform.problem ? { platformFeeProblem: platform.problem } : {}),
      })
    }

    if (isWalletEvent) {
      // The app reports which kind of wallet connected, and for the passkey wallet whether sign-up and sign-in worked. Fixed words only, nothing typed.
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not report wallet events.' } }, 403)
      let raw = ''
      try {
        raw = await req.text()
      } catch {
        raw = ''
      }
      if (raw.length > 2048) return json({ error: { code: 'INPUT_INVALID', message: 'Report too large.' } }, 413)
      let body: unknown = null
      try {
        body = JSON.parse(raw)
      } catch {
        return json({ error: { code: 'INPUT_INVALID', message: 'Body must be JSON.' } }, 400)
      }
      const parsed = parseWalletReport(body)
      if (!parsed.ok) return json({ error: { code: 'INPUT_INVALID', message: parsed.message } }, 400)
      recordWalletReport(await chatDb(), parsed.event)
      return json({ ok: true })
    }

    if (url.pathname === '/metrics') {
      if (!operator) return json({ error: { code: 'FORBIDDEN', message: 'Operator access required.' } }, 403)
      const uptimeSeconds = Math.floor((Date.now() - metrics.startedAt) / 1000)
      if (url.searchParams.get('format') === 'prometheus' || req.headers.get('accept')?.includes('text/plain')) {
        const text = renderPrometheus({ uptimeSeconds, http: metrics.http, keeper: metrics.keeper, providers: gateway.status(), priceCacheEntries: priceCache.size, nowMs: Date.now() })
        return new Response(text, { headers: { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' } })
      }
      return json({
        uptimeSeconds,
        http: { ...metrics.http, priceCacheEntries: priceCache.size },
        keeper: metrics.keeper,
        gateway: gateway.status(),
        // Per endpoint: requests sent and times it refused (rate limit, 5xx, timeout). A rising number means add endpoints.
        rpc: rpcPoolStats(),
        marketTape: tape?.status() ?? null,
        // Calls to the free market APIs since the start: flat while visitors grow means the caches are doing their work.
        marketSources: dexData.health().sources.map((s) => ({ id: s.id, calls: s.calls, failures: s.failures, rateLimited: s.rateLimited })),
      })
    }

    if (url.pathname === '/cctp/attestation' || url.pathname === '/cctp/fees') {
      // A narrow window onto Circle's attestation service: only the two routes the bridge needs, only for the chains the app offers,
      // so this is not an open proxy. The answers are cached for a few seconds so many tabs cost Circle one request.
      const env = url.searchParams.get('env') as CctpEnv | null
      const domain = Number(url.searchParams.get('domain'))
      if (env !== 'mainnet' || (domain !== ARC_DOMAIN && !CCTP_ROUTES.some((r) => r.env === env && r.domain === domain))) return json({ error: { code: 'INPUT_INVALID', message: 'env must be mainnet, and domain a supported source chain.' } }, 400)
      // Fees can be asked for a burn on Arc too (Arc to another chain): then `dst` names that other chain. Otherwise the burn ends on Arc.
      const dstRaw = url.searchParams.get('dst')
      const dst = dstRaw === null ? ARC_DOMAIN : Number(dstRaw)
      if (url.pathname === '/cctp/fees' && (dst === domain || (dst !== ARC_DOMAIN && !CCTP_ROUTES.some((r) => r.env === env && r.domain === dst)) || (dst === ARC_DOMAIN && domain === ARC_DOMAIN))) return json({ error: { code: 'INPUT_INVALID', message: 'dst must be a supported chain other than the source.' } }, 400)
      const isFees = url.pathname === '/cctp/fees'
      const txHash = url.searchParams.get('tx') ?? ''
      if (!isFees && !/^0x[0-9a-fA-F]{64}$/.test(txHash)) return json({ error: { code: 'INPUT_INVALID', message: 'tx must be a 32-byte transaction hash.' } }, 400)
      const target = isFees ? `${IRIS_HOST[env]}/v2/burn/USDC/fees/${domain}/${dst}` : `${IRIS_HOST[env]}/v2/messages/${domain}?transactionHash=${txHash.toLowerCase()}`
      const body = await irisGet(target, isFees).catch(() => undefined)
      if (body === undefined) return json({ error: { code: 'ATTESTATION_UNAVAILABLE', message: "Circle's attestation service did not answer. Try again in a moment." } }, 502)
      if (isFees) return json({ rows: Array.isArray(body) ? body.filter((r: unknown) => typeof (r as { finalityThreshold?: unknown })?.finalityThreshold === 'number' && typeof (r as { minimumFee?: unknown })?.minimumFee === 'number').map((r) => ({ finalityThreshold: (r as { finalityThreshold: number }).finalityThreshold, minimumFee: (r as { minimumFee: number }).minimumFee })) : [] })
      return json(parseIris(body))
    }

    if (url.pathname === '/relay/status' || isRelaySubmit) {
      // Gasless use: the trader signs, this server pays the gas. See server/relay.ts for what it will and will not forward.
      const net = netOf(url)
      if (!net) return badNetwork()
      const relayer = relayers.get(net) ?? relayers.set(net, new Relayer(net)).get(net)!
      if (url.pathname === '/relay/status') {
        const st = await relayer.status()
        // The relayer wallet's balance is for operators; a visitor only needs to know whether it is on.
        return json({ enabled: st.enabled, reason: st.reason, forwarder: st.forwarder, orders: st.orders, mint: st.mint, bridgeReceiver: bridgeReceiverFor(net) ?? null, ...(operator ? { relayer: st.relayer, balanceUsdc: st.balanceUsdc, usedToday: st.usedToday, dailyCap: st.dailyCap } : {}) })
      }
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) {
        return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not use the gasless service.' } }, 403)
      }
      let body: unknown
      try {
        body = await req.json()
      } catch {
        return json({ error: { code: 'INPUT_INVALID', message: 'The body must be JSON.' } }, 400)
      }
      if (url.pathname === '/relay/watch') {
        // The browser hands over a confirmed burn so the server can finish it even if the tab is closed. See server/bridge-watch.ts.
        const b = (body ?? {}) as { domain?: unknown; tx?: unknown }
        const result = bridgeWatcherFor(net).add(typeof b.domain === 'number' ? b.domain : -1, typeof b.tx === 'string' ? b.tx : '')
        if (result === 'invalid') return json({ error: { code: 'INPUT_INVALID', message: 'domain must be a supported source chain and tx a 32-byte transaction hash.' } }, 400)
        if (result === 'full') return json({ error: { code: 'WATCH_FULL', message: 'The server is following as many deposits as it can. Your browser will finish this one.' } }, 503)
        return json({ ok: true, watching: true })
      }
      if (url.pathname === '/relay/mint') {
        const minted = await relayer.mint(body, { ip: key })
        if (!minted.ok) {
          logEvent({ kind: 'error', ok: false, detail: `mint ${net}: ${minted.message}`.slice(0, 200) })
          return json({ error: { code: minted.status === 409 ? 'ALREADY_MINTED' : 'MINT_REFUSED', message: minted.message } }, minted.status)
        }
        logEvent({ kind: 'admin', ok: true, detail: `relay ${net}: minted bridged USDC` })
        return json({ ok: true, hash: minted.hash, recipient: minted.recipient, amount: minted.amount.toString() })
      }
      const out = await relayer.submit(body, { ip: key })
      if (!out.ok) {
        logEvent({ kind: 'error', ok: false, detail: `relay ${net}: ${out.message}`.slice(0, 200) })
        return json({ error: { code: out.status === 422 ? 'WOULD_REVERT' : 'RELAY_REFUSED', message: out.message } }, out.status)
      }
      logEvent({ kind: 'admin', ok: true, detail: `relay ${net}: ${out.action}` })
      return json({ ok: true, hash: out.hash })
    }

    if (isTranscribe) {
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) {
        return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not use the voice service.' } }, 403)
      }
      const voice = currentVoice()
      if (!voice) return json({ error: { code: 'AGENT_VOICE_DISABLED', message: 'Voice input is not switched on for this backend.' } }, 503)
      if (Number(req.headers.get('content-length') ?? 0) > voice.maxBytes) return json({ error: { code: 'AUDIO_TOO_LARGE', message: `Keep it under ${voice.maxSeconds} seconds.` } }, 413)
      const type = req.headers.get('content-type')
      if (!audioExtension(type)) return json({ error: { code: 'AUDIO_TYPE', message: 'Send the clip as webm, ogg, mp4, mp3 or wav audio.' } }, 415)
      // The clip lives in this request's memory only: it is forwarded for transcription and never stored.
      const audio = new Uint8Array(await req.arrayBuffer())
      if (audio.byteLength < 1_000) return json({ text: '', language: null })
      if (audio.byteLength > voice.maxBytes) return json({ error: { code: 'AUDIO_TOO_LARGE', message: `Keep it under ${voice.maxSeconds} seconds.` } }, 413)
      // Who is asking comes first: the day's clips are reserved per wallet (a signed-in wallet up to its share, callers with no
      // sign-in together up to theirs), so an anonymous script cannot use up the day for everyone (M3-4).
      const speaker = await userSessions.verify(bearerToken(req.headers.get('authorization')))
      if (speaker) {
        const w = await allowRequest('voiceWallet', speaker.address)
        if (!w.allowed) return json({ error: { code: 'RATE_LIMITED', message: 'Too many voice clips from this wallet. Try again in a moment.' } }, 429, { 'retry-after': String(w.retryAfter) })
      }
      const slot = await voiceBudget.reserve(speaker?.address)
      if (slot !== 'ok') return json({ error: { code: 'AGENT_VOICE_BUDGET', message: budgetMessage('voice', slot) } }, 429)
      const symbols = (url.searchParams.get('symbols') ?? '').split(',').slice(0, 20)
      const heard = Date.now()
      try {
        const out = await transcribe(voice, audio, type as string, { symbols, language: cleanLanguage(url.searchParams.get('language')) })
        logEvent({ kind: 'voice', ok: true, ms: Date.now() - heard, provider: voice.provider, model: voice.model, wallet: speaker?.address, lang: out.language, detail: out.text ? null : 'no speech heard' })
        return json({ text: out.text, language: out.language }, 200, { 'cache-control': 'no-store' })
      } catch {
        logEvent({ kind: 'voice', ok: false, ms: Date.now() - heard, provider: voice.provider, model: voice.model, wallet: speaker?.address, detail: 'the speech service did not answer' })
        metrics.http.upstreamErrors += 1
        return json({ error: { code: 'AGENT_VOICE_UNAVAILABLE', message: 'The speech service did not answer. Typing still works.' } }, 502)
      }
    }

    if (isChat) {
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) {
        return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not use the chat service.' } }, 403)
      }
      if (!llmStore.get().enabled) return json({ error: { code: 'AGENT_CHAT_DISABLED', message: 'The optional chat model is not switched on for this backend.' } }, 503)
      // A message with its page, account snapshot and recent lines; Bangla takes three bytes a letter.
      if (Number(req.headers.get('content-length') ?? 0) > 24_000) return json({ error: { code: 'INPUT_INVALID', message: 'Message too large.' } }, 413)
      let body: unknown
      try {
        const raw = await req.text()
        if (raw.length > 24_000) return json({ error: { code: 'INPUT_INVALID', message: 'Message too large.' } }, 413)
        body = JSON.parse(raw)
      } catch {
        return json({ error: { code: 'INPUT_INVALID', message: 'Body must be JSON: { "text": string, "tokens": string[], "quote": string }' } }, 400)
      }
      const input = parseAgentChatInput(body)
      if (!input) return json({ error: { code: 'INPUT_INVALID', message: 'A message of 1 to 300 characters and a short token list are required.' } }, 400)
      // A signed-in wallet's own saved conversation is the context: the last turns come from the database, so the browser cannot
      // forge them. Without a sign-in, the browser's short history is used (it is quoted as data either way).
      const who = await userSessions.verify(bearerToken(req.headers.get('authorization')))
      if (who) {
        try {
          const db = await chatDb()
          if (db) {
            const saved = await recentContext(db, who.address, 12)
            // "New chat" on the page: only what came after that message is this conversation.
            const mark = input.after ? saved.findIndex((m) => m.id === input.after) : -1
            const recent = saved.slice(mark + 1)
            // The message being asked is usually already saved as the newest turn; the model gets it separately, so it is not repeated.
            let hist = cleanHistory(recent.map((m) => ({ role: m.role, content: m.content }))) ?? []
            const newest = hist[hist.length - 1]
            if (newest && newest.role === 'user' && newest.content === input.text) hist = hist.slice(0, -1)
            input.history = hist.length ? hist.slice(-10) : undefined
          }
        } catch {
          /* the saved history is a convenience: without it the model still answers from this one message */
        }
      } else if (input.history) {
        input.history = input.history.slice(-10)
      }
      if (who) {
        const w = await allowRequest('chatWallet', who.address)
        if (!w.allowed) return json({ error: { code: 'RATE_LIMITED', message: 'Too many questions from this wallet. Try again in a moment.' } }, 429, { 'retry-after': String(w.retryAfter) })
      }
      // What the model is told about the market, and which figures the answer shows.
      const used = await chatContext(input)
      const streaming = (req.headers.get('accept') ?? '').includes('text/event-stream')
      const payload = (a: CachedAnswer) => ({ reply: a.out.reply, command: a.out.command, suggestions: a.out.suggestions ?? [], risk: a.out.risk ?? null, prefill: a.out.prefill ?? null, used, via: a.via })
      const asked = Date.now()
      const logChat = (chain: ChainResult & { busy?: boolean }) =>
        logEvent({ kind: 'chat', ok: Boolean(chain.out), ms: Date.now() - asked, provider: chain.used?.provider, model: chain.used?.model ?? llmStore.get().primary?.model, stream: streaming, lang: input.language, wallet: who?.address, tokensIn: chain.usage?.tokensIn, tokensOut: chain.usage?.tokensOut, detail: chain.busy ? 'model queue full' : chain.out ? (viaOf(chain) === 'fallback' ? 'answered by the fallback' : null) : (chain.attempts[chain.attempts.length - 1]?.error ?? 'no answer') })
      const busy = { code: 'AGENT_CHAT_BUSY', message: 'The chat model is busy. Try again in a moment; the built-in rules still work.' }
      const unavailable = { code: 'AGENT_CHAT_UNAVAILABLE', message: 'The chat model did not answer. The built-in rules still work.' }

      // The same question with the same live data a moment ago (or being answered right now) costs no new model call.
      const key = answerKey(llmStore.get(), input)
      const cached = await answers.find(key)
      if (cached) {
        logEvent({ kind: 'chat', ok: true, ms: Date.now() - asked, stream: streaming, lang: input.language, wallet: who?.address, detail: 'answered from the cache' })
        return streaming ? new Response(sseEvent('delta', { text: cached.out.reply }) + sseEvent('done', payload(cached)), { headers: SSE_HEADERS }) : json(payload(cached))
      }
      const slot = await chatBudget.reserve(who?.address)
      if (slot !== 'ok') return json({ error: { code: 'AGENT_CHAT_BUDGET', message: budgetMessage('chat', slot) } }, 429)
      const settle = answers.claim(key)

      // Streaming (Accept: text/event-stream): the reply text is sent word by word as the model writes it, then one "done" event with
      // the checked answer. Everything is async, so any number of streams run side by side without one holding up another.
      if (streaming) {
        const enc = new TextEncoder()
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            activeStreams += 1
            const send = (event: string, data: unknown) => {
              try {
                controller.enqueue(enc.encode(sseEvent(event, data)))
              } catch {
                /* the visitor went away */
              }
            }
            // A comment line every 8 seconds while the model is silent (some models think for ten seconds or more before the first word).
            // Without it the server, and any proxy in front of it, sees an idle connection and cuts it.
            const beat = setInterval(() => {
              try {
                controller.enqueue(enc.encode(': keep-alive\n\n'))
              } catch {
                /* the visitor went away */
              }
            }, 8_000)
            let answer: CachedAnswer | null = null
            try {
              const chain = await runChain(llmStore.get(), input, { usage: llmUsage, health: llmHealth, onDelta: (text) => send('delta', { text }), signal: req.signal })
              logChat(chain)
              if (chain.busy) send('error', busy)
              else if (!chain.out) {
                metrics.http.upstreamErrors += 1
                send('error', unavailable)
              } else {
                answer = { out: chain.out, via: viaOf(chain) }
                send('done', payload(answer))
              }
            } catch {
              send('error', unavailable)
            } finally {
              settle(answer)
              activeStreams -= 1
              clearInterval(beat)
              try {
                controller.close()
              } catch {
                /* already closed */
              }
            }
          },
        })
        return new Response(stream, { headers: SSE_HEADERS })
      }

      let answer: CachedAnswer | null = null
      try {
        const chain = await runChain(llmStore.get(), input, { usage: llmUsage, health: llmHealth })
        logChat(chain)
        if (chain.busy) return json({ error: busy }, 503, { 'retry-after': '3' })
        if (!chain.out) {
          metrics.http.upstreamErrors += 1
          return json({ error: unavailable }, 502)
        }
        answer = { out: chain.out, via: viaOf(chain) }
        return json(payload(answer))
      } finally {
        settle(answer)
      }
    }

    if (url.pathname === '/admin/auth/status') {
      // The same answer for every address: whether a wallet is an admin is only learned by signing in as it (see admin-auth.ts challenge()).
      return json({ configured: sessions.configured })
    }
    if (url.pathname === '/admin/auth/challenge') {
      const a = url.searchParams.get('address')
      if (!validOwner(a)) return json({ error: { code: 'INPUT_INVALID', message: 'A wallet address is required.' } }, 400)
      const where = signInContext(req, url.searchParams.get('chainId'), true)
      if (!where.ok) return where.res
      const c = await sessions.challengeAsync(a, where.ctx)
      if (!c.ok) return json({ error: { code: c.code, message: c.message } }, 400)
      return json({ message: c.message, nonce: c.nonce })
    }
    if (url.pathname === '/admin/auth/login' && req.method === 'POST') {
      let body: { address?: unknown; nonce?: unknown; signature?: unknown } = {}
      try {
        body = (await req.json()) as typeof body
      } catch {
        return json({ error: { code: 'INPUT_INVALID', message: 'Body must be JSON.' } }, 400)
      }
      if (typeof body.address !== 'string' || typeof body.nonce !== 'string' || typeof body.signature !== 'string') return json({ error: { code: 'INPUT_INVALID', message: 'address, nonce and signature are required.' } }, 400)
      // A browser on another site cannot finish a sign-in either (the message already names the real site; this is the second lock).
      const where = signInContext(req, null, true)
      if (!where.ok) return where.res
      const r = await sessions.login(body.address, body.nonce, body.signature)
      if (!r.ok) return json({ error: { code: r.code, message: r.message } }, 401)
      return json({ token: r.token, address: r.address, expiresAt: r.expiresAt })
    }
    if (url.pathname === '/admin/auth/logout' && req.method === 'POST') {
      await sessions.logoutAsync(bearerToken(req.headers.get('authorization')))
      return json({ ok: true })
    }
    if (isAdminPath && !isLlmAdmin) {
      if (!operator) return json({ error: { code: 'FORBIDDEN', message: 'Admin access required.' } }, 403)
      if (url.pathname === '/admin/session') return json({ kind: session ? 'wallet' : 'token', address: session?.address ?? null, expiresAt: session?.expiresAt ?? null })
      const handled = await adminApi(req, url, actorOf(session?.address))
      if (handled) return handled

      if (url.pathname === '/admin/system' && req.method === 'GET') return json(await systemView())
      const control = /^\/admin\/system\/(arc)\/(keeper|indexer)\/(restart|pause|resume)$/.exec(url.pathname)
      if (control && req.method === 'POST') {
        if (!apiNets.includes(control[1] as NetKey)) return badNetwork()
        const outcome = await controlComponent(control[1] as NetKey, control[2] as Component, control[3] as 'restart' | 'pause' | 'resume')
        logEvent({ kind: 'admin', ok: outcome.ok, detail: `${actorOf(session?.address)}: ${control[1]} ${control[2]} ${control[3]}${outcome.ok ? '' : ` refused: ${outcome.message.slice(0, 120)}`}` })
        if (!outcome.ok) return json({ error: { code: 'CONTROL_UNAVAILABLE', message: outcome.message } }, 409)
        return json({ ok: true, message: outcome.message })
      }

      if (url.pathname === '/admin/bridge' && req.method === 'GET') {
        // The bridge receiver's ledger (every finished deposit and the fee it took, read from the chain), its settings, Circle's current
        // rates and the relayer that mints for travellers. Nothing here is estimated.
        const net = netOf(url)
        if (!net) return badNetwork()
        const days = Math.min(90, Math.max(7, Math.floor(Number(url.searchParams.get('days'))) || 30))
        const relayer = relayers.get(net) ?? relayers.set(net, new Relayer(net)).get(net)!
        const [view, st] = await Promise.all([bridgeStatsFor(net).view(days), relayer.status()])
        return json({ ...view, relayer: { mintEnabled: st.mint.enabled, mintReason: st.mint.reason, address: st.relayer, balanceUsdc: st.balanceUsdc, usedToday: st.usedToday, dailyCap: st.dailyCap } })
      }

      if (url.pathname === '/admin/user') {
        // One wallet seen from the admin side: its counts and volume from the indexer, and how much it used the agent. Counts and times only, never what it wrote.
        const net = netOf(url)
        if (!net) return badNetwork()
        const wallet = url.searchParams.get('address')
        if (!validOwner(wallet)) return json({ error: { code: 'INPUT_INVALID', message: 'address must be a 0x wallet address.' } }, 400)
        const idx = indexerDb(NETS[net].chainId)
        if (!idx) return json({ error: { code: 'INDEXER_DISABLED', message: `No history for ${NETS[net].label} yet. Set INDEXER_ENABLED=true and the order contract address for that network.` } }, 503)
        const usdc = getUsdc(idx.chainId)?.address
        if (!usdc) return json({ error: { code: 'NO_USDC', message: 'No USDC is known for the indexed chain.' } }, 500)
        const rows = await userRows(idx.db, idx.chainId, wallet, idx.contract)
        const detail = computeUserStats(rows.events, rows.swaps, wallet, { usdc, nowSec: Math.floor(Date.now() / 1000), days: 30 })
        const cdb = await chatDb()
        const [chat, agent, connection] = cdb ? await Promise.all([chatStatsFor(cdb, wallet).catch(() => null), walletEventStats(cdb, wallet, Date.now() - 30 * 24 * 3_600_000).catch(() => null), walletProfiles(cdb, wallet).then((p) => p[0] ?? null).catch(() => null)]) : [null, null, null]
        return json({ address: wallet.toLowerCase(), chainId: idx.chainId, profile: detail.profile, stats: detail.stats, chat, agent, connection })
      }

      if (url.pathname === '/admin/platform/stats' || url.pathname === '/admin/platform/users') {
        const asUsers = url.pathname === '/admin/platform/users'
        const reply = (b: unknown) => (asUsers ? json(pageUsers(b as PlatformBody, url)) : json(b))
        const net = netOf(url)
        if (!net) return badNetwork()
        const idx = indexerDb(NETS[net].chainId)
        if (!idx) return json({ error: { code: 'INDEXER_DISABLED', message: `No history for ${NETS[net].label} yet. Set INDEXER_ENABLED=true and the order contract address for that network.` } }, 503)
        const days = Math.min(90, Math.max(7, Math.floor(Number(url.searchParams.get('days'))) || 30))
        const topUsers = asUsers ? 1000 : Math.min(1000, Math.max(10, Math.floor(Number(url.searchParams.get('users'))) || 100))
        const cacheKey = `${net}:${days}:${topUsers}:${asUsers}`
        const hit = statsCache.get(cacheKey)
        if (hit && Date.now() - hit.at < 20_000) return reply(hit.body)
        const usdc = getUsdc(idx.chainId)?.address
        if (!usdc) return json({ error: { code: 'NO_USDC', message: 'No USDC is known for the indexed chain.' } }, 500)
        const feedKey = `${idx.chainId}:${idx.contract}`
        let feed = statsFeeds.get(feedKey)
        if (!feed) statsFeeds.set(feedKey, (feed = new StatsFeed({ db: idx.db, chainId: idx.chainId, contract: idx.contract, usdc })))
        const nowSec = Math.floor(Date.now() / 1000)
        await feed.refresh(platform.fee?.bps ?? null)
        const stats = feed.stats({ nowSec, days, topUsers })
        const recipient = platform.fee?.recipient ?? null
        let balanceUnits: string | null = null
        if (recipient) {
          try {
            balanceUnits = (await publicClientFor(idx.chainId).readContract({ address: usdc as Address, abi: erc20Abi, functionName: 'balanceOf', args: [recipient as Address] })).toString()
          } catch {
            balanceUnits = null
          }
        }
        let tokens: FeeToken[] = []
        if (recipient) {
          try {
            const client = publicClientFor(idx.chainId)
            const seen = feed.tokens()
            const cands = candidateTokens(seen.swapSell, seen.fee, usdc)
            tokens = await feeWalletTokens((a) => client.multicall(a as never) as never, recipient as Address, cands)
          } catch {
            tokens = []
          }
        }
        const cdb = await chatDb()
        const profiles = cdb ? await walletProfiles(cdb).catch(() => []) : []
        const traded = feed.walletActivity()
        const body = {
          chainId: idx.chainId,
          generatedAt: nowSec,
          stats,
          wallets: countWallets(traded, profiles, nowSec),
          ...(asUsers ? { listed: listUsers(stats.topUsers, traded, profiles) } : {}),
          fee: { bps: platform.fee?.bps ?? null, recipient, problem: platform.problem ?? null, balanceUnits, tokens },
          indexer: await indexerView(net),
          feed: feed.status(),
        }
        statsCache.set(cacheKey, { at: Date.now(), body })
        if (statsCache.size > 12) statsCache.delete(statsCache.keys().next().value as string)
        return reply(body)
      }

      if (url.pathname === '/admin/secrets' && req.method === 'GET') return json(secretStore.status())
      if (url.pathname.startsWith('/admin/secrets/')) {
        const name = decodeURIComponent(url.pathname.slice('/admin/secrets/'.length))
        if (!isSecretName(name)) return json({ error: { code: 'NOT_FOUND', message: 'Unknown key name.' } }, 404)
        if (!secretStore.enabled) return json({ error: { code: 'SECRETS_DISABLED', message: 'Set SECRETS_ENCRYPTION_KEY (at least 16 characters) on the server to save keys from the dashboard.' } }, 409)
        if (req.method === 'PUT') {
          let body: { value?: unknown } = {}
          try {
            body = (await req.json()) as typeof body
          } catch {
            return json({ error: { code: 'INPUT_INVALID', message: 'Body must be JSON.' } }, 400)
          }
          if (!validSecretValue(body.value)) return json({ error: { code: 'INPUT_INVALID', message: 'A key is 8 to 512 characters with no spaces.' } }, 400)
          secretStore.set(name, body.value)
          logEvent({ kind: 'admin', ok: true, detail: `${actorOf(session?.address)}: key ${name} saved` })
          return json(secretStore.status())
        }
        if (req.method === 'DELETE') {
          secretStore.remove(name)
          logEvent({ kind: 'admin', ok: true, detail: `${actorOf(session?.address)}: key ${name} removed` })
          return json(secretStore.status())
        }
      }
      return json({ error: { code: 'NOT_FOUND', message: 'Unknown route' } }, 404)
    }

    if (isLlmAdmin) {
      if (!operator) return json({ error: { code: 'FORBIDDEN', message: 'Operator access required.' } }, 403)
      const handledLlm = await adminApi(req, url, actorOf(session?.address))
      if (handledLlm) return handledLlm
      if (url.pathname === '/admin/agent-llm' && req.method === 'GET') {
        return json({ config: llmStore.get(), providers: providerOverview(), usage: llmUsage.snapshot(), dailyBudgetLeft: chatBudget.remaining })
      }
      if (url.pathname === '/admin/agent-llm' && req.method === 'PUT') {
        let body: unknown
        try {
          body = await req.json()
        } catch {
          return json({ error: { code: 'INPUT_INVALID', message: 'Body must be JSON.' } }, 400)
        }
        const next = sanitizeLlmConfig(body)
        const asked = (body as { enabled?: unknown })?.enabled === true
        if (asked && !next.enabled) return json({ error: { code: 'INPUT_INVALID', message: 'Choose a valid provider and model for the first slot before switching the chat model on.' } }, 400)
        const saved = llmStore.set(next)
        logEvent({ kind: 'admin', ok: true, provider: saved.primary?.provider, model: saved.primary?.model, detail: `${actorOf(session?.address)}: chat model ${saved.enabled ? 'on' : 'off'}, first ${saved.primary ? `${saved.primary.provider}/${saved.primary.model}` : 'none'}, fallback ${saved.fallback ? `${saved.fallback.provider}/${saved.fallback.model}` : 'none'}` })
        return json({ config: saved })
      }
      if (url.pathname === '/admin/agent-llm/test' && req.method === 'POST') {
        let body: { provider?: unknown; model?: unknown } = {}
        try {
          body = (await req.json()) as typeof body
        } catch {
          return json({ error: { code: 'INPUT_INVALID', message: 'Body must be JSON.' } }, 400)
        }
        const one = sanitizeLlmConfig({ enabled: true, primary: { provider: body.provider, model: body.model } })
        if (!one.primary) return json({ error: { code: 'INPUT_INVALID', message: 'Unknown provider or invalid model name.' } }, 400)
        const probe = await runChain(one, { text: 'buy 5 dollars of bitcoin', tokens: ['tBTC', 'tETH'], quote: 'USDC' }, { timeoutMs: 15_000, retries: 0 })
        const a = probe.attempts[0]
        return json({ ok: Boolean(probe.out), ms: a?.ms ?? 0, error: probe.out ? null : (a?.error ?? 'no answer'), command: probe.out?.command ?? null })
      }
      if (url.pathname === '/admin/agent-llm/models' && req.method === 'GET') {
        const provider = url.searchParams.get('provider') as ProviderId | null
        if (provider !== 'openrouter') return json({ models: PROVIDERS.find((p) => p.id === provider)?.presets.map((p) => ({ id: p.model, name: p.label, perMillion: 0, free: false })) ?? [] })
        if (!openRouterModels || Date.now() - openRouterModels.at > 3_600_000) {
          try {
            const res = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(10_000) })
            if (!res.ok) throw new Error('model list unavailable')
            openRouterModels = { at: Date.now(), models: pickCheapModels(await res.json()) }
          } catch {
            if (!openRouterModels) return json({ error: { code: 'MODEL_LIST_UNAVAILABLE', message: 'OpenRouter did not answer. Type a model name instead.' } }, 502)
          }
        }
        return json({ models: openRouterModels.models })
      }
      return json({ error: { code: 'NOT_FOUND', message: 'Unknown route' } }, 404)
    }

    if (url.pathname === '/market/top') {
      // The busiest markets among the tradable tokens that have a pool on Arc: what the Trade page's cards show. A token without a pool is not in it.
      const chainId = Number(url.searchParams.get('chainId'))
      if (!Number.isInteger(chainId) || !dexData.supports(chainId) || !tokenList.supports(chainId)) return json({ markets: [] })
      tape?.start()
      try {
        return await cachedJson(`top:${chainId}`, 15, 300, async () => {
          const listed = await tokenList.get(chainId)
          const names = new Map(listed.map((t) => [t.address.toLowerCase(), t.name]))
          const pools = await live.topMarkets(chainId, listed, { limit: 8 })
          return { markets: pools.map((p) => ({ ...p, name: names.get(p.token) ?? p.symbol })) }
        })
      } catch {
        metrics.http.upstreamErrors += 1
        return json({ error: { code: 'MARKET_DATA_UNAVAILABLE', message: 'Market data is temporarily unavailable.' } }, 502)
      }
    }

    if (['/market/board', '/market/spark', '/market/sparks', '/market/trend', '/market/activity'].includes(url.pathname)) {
      // The Markets page: every token on Arc with a real pool (price, change, volume, liquidity), a sparkline with 24h high and low per token,
      // and an hourly volume trend of the busiest pools. Real pool data only; a token without a pool is not listed.
      const chainId = Number(url.searchParams.get('chainId'))
      if (!Number.isInteger(chainId) || !dexData.supports(chainId) || !tokenList.supports(chainId)) return json({ markets: [], totalVolume24hUsd: 0, totalLiquidityUsd: 0, chainId, sparks: {}, waiting: [] })
      tape?.start()
      warmSparks(chainId)
      try {
        if (url.pathname === '/market/spark') {
          const token = url.searchParams.get('token') ?? ''
          if (!/^0x[0-9a-fA-F]{40}$/.test(token)) return json({ error: { code: 'INPUT_INVALID', message: 'a token address is required' } }, 400)
          return await cachedJson(`spark:${chainId}:${token.toLowerCase()}`, 10, 300, async () => (await live.dayLine(chainId, token)) ?? sparks.one(chainId, token))
        }
        if (url.pathname === '/market/sparks') return await cachedJson(`sparks:${chainId}`, 10, 300, async () => dayLines(chainId, (await boardOf(chainId)).markets))
        if (url.pathname === '/market/trend') return await cachedJson(`trend:${chainId}`, 30, 600, async () => trendFor(live, await boardOf(chainId)))
        if (url.pathname === '/market/activity') return await cachedJson(`activity:${chainId}`, 60, 1800, async () => activityFor(live, chainId, await tokenList.get(chainId), await boardOf(chainId)))
        return json(await boardOf(chainId), 200, { 'cache-control': 'public, max-age=5' })
      } catch {
        metrics.http.upstreamErrors += 1
        return json({ error: { code: 'MARKET_DATA_UNAVAILABLE', message: 'Market data is temporarily unavailable.' } }, 502)
      }
    }

    if (url.pathname === '/market/token' || url.pathname === '/market/candles' || url.pathname === '/market/trades') {
      const chainId = Number(url.searchParams.get('chainId'))
      const token = (url.searchParams.get('token') ?? '').toLowerCase()
      if (!Number.isInteger(chainId) || !/^0x[0-9a-f]{40}$/.test(token)) return json({ error: { code: 'INPUT_INVALID', message: 'chainId and a token address are required' } }, 400)
      if (!dexData.supports(chainId)) return json({ market: null, reason: 'unsupported_chain' })
      tape?.start()
      try {
        if (url.pathname === '/market/token') return await cachedJson(`token:${chainId}:${token}`, 3, 120, () => live.tokenView(chainId, token))
        if (url.pathname === '/market/trades') {
          return await cachedJson(`trades:${chainId}:${token}`, 2, 60, async () => {
            const out = await live.trades(chainId, token)
            return { trades: out.trades, indexed: out.indexed, symbol: out.pool?.symbol ?? null, quoteSymbol: out.pool?.quoteSymbol ?? null, reason: out.pool ? undefined : 'no_pool' }
          })
        }
        const tf = url.searchParams.get('tf') ?? '1h'
        if (!TIMEFRAME_IDS.includes(tf as Timeframe)) return json({ error: { code: 'INPUT_INVALID', message: `tf must be one of ${TIMEFRAME_IDS.join(', ')}` } }, 400)
        return await cachedJson(`candles:${chainId}:${token}:${tf}`, tf === '1m' || tf === '5m' ? 3 : 10, 300, async () => {
          const out = await live.candles(chainId, token, tf as Timeframe)
          if (!out) return { market: null, candles: [], reason: 'no_pool' }
          // The 24h range from hourly candles, the same one the Markets page shows: daily and weekly bars cannot tell it. From the
          // chain when it can say; else a 5m, 15m or 1h read has just fed the store, and the others ask it for the hourly bars.
          const stats = (await live.dayLine(chainId, token)) ?? (tf === '5m' || tf === '15m' || tf === '1h' ? await sparks.read(chainId, token, out.pool.priceUsd) : await sparks.one(chainId, token))
          const day = stats && stats.high !== null && stats.low !== null ? { high: stats.high, low: stats.low } : null
          return { market: out.pool, candles: out.candles, stale: out.stale, source: out.source, day }
        })
      } catch (e) {
        if (e instanceof ChartBusyError) return json({ error: { code: 'CHART_BUSY', message: e.message } }, 503, { 'retry-after': '15' })
        metrics.http.upstreamErrors += 1
        return json({ error: { code: 'MARKET_DATA_UNAVAILABLE', message: 'Chart data is temporarily unavailable.' } }, 502)
      }
    }

    if (url.pathname === '/news') {
      // Announcements and the changelog, published entries only. The admin writes them (/admin/news).
      const db = await chatDb()
      try {
        return json(db ? await publicNews(db) : builtinNewsFeed(), 200, { 'cache-control': 'public, max-age=30' })
      } catch {
        return json({ error: { code: 'NEWS_UNAVAILABLE', message: 'News could not be read right now.' } }, 503)
      }
    }

    if (url.pathname === '/tokens') {
      const chainId = Number(url.searchParams.get('chainId'))
      if (!Number.isInteger(chainId) || !tokenList.supports(chainId)) return json({ tokens: [] })
      try {
        return await cachedJson(`tokens:${chainId}`, 300, 86_400, async () => ({ tokens: await tokenList.get(chainId) }))
      } catch {
        metrics.http.upstreamErrors += 1
        return json({ error: { code: 'TOKEN_LIST_UNAVAILABLE', message: 'The token list is temporarily unavailable.' } }, 502)
      }
    }

    if (url.pathname === '/history' || url.pathname === '/swaps' || url.pathname === '/activity' || url.pathname === '/pnl' || url.pathname === '/stats' || url.pathname === '/admin-events') {
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) {
        return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not use the history service.' } }, 403)
      }
      // A swap report names its chain in the body; every other request names it in the query (default network if absent).
      const reqNet = isSwapReport ? null : netOf(url)
      if (!isSwapReport && !reqNet) return badNetwork()
      const idx = reqNet ? indexerDb(NETS[reqNet].chainId) : null

      if (isSwapReport) {
        if (indexedChainIds().length === 0) return json({ error: { code: 'INDEXER_DISABLED', message: 'The indexer is not running on this backend.' } }, 503)
        // Body is only a transaction hash; everything stored is re-derived from the chain.
        let body: { chainId?: unknown; hash?: unknown }
        try {
          body = (await req.json()) as { chainId?: unknown; hash?: unknown }
        } catch {
          return json({ error: { code: 'INPUT_INVALID', message: 'Body must be JSON: { "chainId": number, "hash": "0x..." }' } }, 400)
        }
        const sidx = typeof body.chainId === 'number' ? indexerDb(body.chainId) : null
        if (!sidx) return json({ error: { code: 'CHAIN_NOT_INDEXED', message: `This backend indexes: ${indexedChainIds().join(', ') || 'no chain yet'}.` } }, 400)
        if (typeof body.hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(body.hash)) return json({ error: { code: 'INPUT_INVALID', message: 'hash must be a 32-byte hex string' } }, 400)
        const verdict = await recordSwap(sidx.db, sidx.reader, { chainId: sidx.chainId, hash: body.hash as `0x${string}`, allowedTargets: swapTargetsFor(sidx.chainId) })
        if (!verdict.ok) return json({ error: { code: verdict.code, message: verdict.message } }, verdict.code === 'NOT_FOUND' ? 404 : 422)
        return json({ recorded: true }, 201)
      }
      if (!idx) return json({ error: { code: 'INDEXER_DISABLED', message: `No history is being indexed for ${NETS[reqNet ?? defaultNet].label} on this backend.` } }, 503)

      if (url.pathname === '/admin-events') {
        // Owner actions are public chain data; the admin page uses them to list tokens, routers and pending changes.
        return json({ events: await adminEventsFor(idx.db, { chainId: idx.chainId, contract: idx.contract, limit: clampLimit(url.searchParams.get('limit'), 200, 500) }) })
      }
      if (url.pathname === '/stats') {
        const ix = await indexerView(reqNet ?? defaultNet)
        return json({ chainId: idx.chainId, indexer: { cursor: ix.cursor, head: ix.head, lagBlocks: ix.lagBlocks }, events: await eventCounts(idx.db, idx.chainId, idx.contract), swaps: await swapCount(idx.db, idx.chainId) })
      }
      const owner = url.searchParams.get('owner')
      if (!validOwner(owner)) return json({ error: { code: 'INPUT_INVALID', message: 'owner must be an address' } }, 400)
      // With ?page the list is cut on the server (page 1 is the newest, default 20 rows, at most 50) and the total comes back.
      if (url.pathname === '/pnl') {
        // ?days=N keeps the figures to the last N calendar days (UTC, today included). Anything else means the whole log.
        const days = pnlDays(url.searchParams.get('days'))
        const since = days > 0 ? (Math.floor(Date.now() / 86_400_000) - (days - 1)) * 86_400 : 0
        // Everything is read from the indexer in one go and worked out together; a few seconds of cache means a hundred people asking at once cost one read.
        const body = await pnlCache.get(`${idx.chainId}:${owner.toLowerCase()}:${since}`, async () => {
          const all = await activityAll(idx.db, { chainId: idx.chainId, contract: idx.contract, owner, cap: PNL_ROW_CAP })
          const rows = await decodeAll(idx, owner, all.rows)
          // Gas only for the newest rows: each is one receipt read, remembered for good once it succeeds.
          await gasLookupFor(idx.chainId).fill(rows.slice(0, PNL_GAS_ROWS))
          return computePnl(rows, getUsdc(idx.chainId)?.address ?? '', all.truncated, since)
        })
        return json(body, 200, { 'cache-control': 'private, max-age=5' })
      }
      if (url.searchParams.has('page') || url.pathname === '/activity') {
        const pageLimit = clampLimit(url.searchParams.get('limit'), PAGE_DEFAULT, PAGE_MAX)
        const pageNo = clampPage(url.searchParams.get('page'))
        if (url.pathname === '/swaps') {
          const r = await swapsPage(idx.db, { chainId: idx.chainId, owner, page: pageNo, limit: pageLimit })
          return json({ swaps: r.rows, page: r.page, limit: r.limit, total: r.total, pages: r.pages })
        }
        if (url.pathname === '/history') {
          const r = await historyPage(idx.db, { chainId: idx.chainId, contract: idx.contract, owner, page: pageNo, limit: pageLimit })
          return json({ events: r.rows, page: r.page, limit: r.limit, total: r.total, pages: r.pages })
        }
        const withGas = url.searchParams.get('gas') === '1'
        const body = await activityCache.get(`${idx.chainId}:${owner.toLowerCase()}:${pageNo}:${pageLimit}:${withGas ? 1 : 0}`, async () => {
          const r = await activityPage(idx.db, { chainId: idx.chainId, contract: idx.contract, owner, page: pageNo, limit: pageLimit })
          const rows = await decodeAll(idx, owner, r.rows)
          if (withGas) await gasLookupFor(idx.chainId).fill(rows)
          return { rows, page: r.page, limit: r.limit, total: r.total, pages: r.pages }
        })
        return json(body, 200, { 'cache-control': 'private, max-age=5' })
      }
      const limit = clampLimit(url.searchParams.get('limit'))
      if (url.pathname === '/swaps') return json({ swaps: await swapsFor(idx.db, { chainId: idx.chainId, owner, limit }) })
      const beforeRaw = url.searchParams.get('before')
      const before = beforeRaw && /^[0-9]{1,12}$/.test(beforeRaw) ? Number(beforeRaw) : undefined
      const events = await historyFor(idx.db, { chainId: idx.chainId, contract: idx.contract, owner, limit, before })
      return json({ events, next: events.length === limit ? events[events.length - 1].blockNumber : null })
    }

    if (isUserAuth || isChatStore || isStrategyStore) {
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) {
        return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not use the agent conversation.' } }, 403)
      }
      const readBody = async (): Promise<Record<string, unknown> | null> => {
        const text = await req.text()
        if (text.length > 60_000) return null
        try {
          const b: unknown = JSON.parse(text)
          return typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : null
        } catch {
          return null
        }
      }
      if (url.pathname === '/auth/user/challenge') {
        const b = await readBody()
        if (!b || typeof b.address !== 'string') return json({ error: { code: 'INPUT_INVALID', message: 'Body must be { "address": "0x..." }.' } }, 400)
        const where = signInContext(req, b.chainId, false)
        if (!where.ok) return where.res
        const c = await userSessions.challenge(b.address, where.ctx)
        if (!c.ok) return json({ error: { code: 'INPUT_INVALID', message: c.message } }, 400)
        return json({ message: c.message, nonce: c.nonce })
      }
      if (url.pathname === '/auth/user/login') {
        const b = await readBody()
        if (!b || typeof b.address !== 'string' || typeof b.nonce !== 'string' || typeof b.signature !== 'string') return json({ error: { code: 'INPUT_INVALID', message: 'Body must be { address, nonce, signature, chainId? }.' } }, 400)
        const r = await userSessions.login(b.address, b.nonce, b.signature, typeof b.chainId === 'number' ? b.chainId : undefined)
        if (!r.ok) return json({ error: { code: r.code, message: r.message } }, 401)
        return json({ token: r.token, address: r.address, expiresAt: r.expiresAt })
      }
      if (url.pathname === '/auth/user/logout') {
        await userSessions.logout(bearerToken(req.headers.get('authorization')))
        return json({ ok: true })
      }
      if (isStrategyStore) {
        const who = await userSessions.verify(bearerToken(req.headers.get('authorization')))
        if (!who) return json({ error: { code: 'SIGN_IN_REQUIRED', message: 'Sign in with your wallet to read or save your strategies.' } }, 401)
        const db = await chatDb()
        if (!db) return json({ error: { code: 'STRATEGY_STORAGE_DISABLED', message: 'This backend has no database, so strategies are kept on this device only.' } }, 503)
        const noStore = { 'cache-control': 'no-store' }
        const sub = url.pathname.slice('/strategies'.length).replace(/^\//, '')
        if (sub === 'logs') {
          if (req.method === 'GET') {
            const chainId = parseChainId(url.searchParams.get('chainId'))
            if (chainId === null) return json({ error: { code: 'INPUT_INVALID', message: 'chainId is required.' } }, 400)
            return json(await listLogs(db, who.address, chainId, { strategyId: url.searchParams.get('strategyId'), page: Number(url.searchParams.get('page')) || 1, limit: clampLimit(url.searchParams.get('limit'), 20, MAX_STRATEGY_PAGE) }), 200, noStore)
          }
          if (req.method === 'POST') {
            const parsed = parseLogs(await readBody())
            if (!parsed.ok) return json({ error: { code: 'INPUT_INVALID', message: parsed.message } }, 400)
            return json(await appendLogs(db, who.address, parsed.value.chainId, parsed.value.logs), 201)
          }
          return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'GET or POST.' } }, 405)
        }
        if (sub === '') {
          if (req.method === 'GET') {
            const chainId = parseChainId(url.searchParams.get('chainId'))
            if (chainId === null) return json({ error: { code: 'INPUT_INVALID', message: 'chainId is required.' } }, 400)
            return json(await listStrategies(db, who.address, chainId, { status: url.searchParams.get('status'), page: Number(url.searchParams.get('page')) || 1, limit: clampLimit(url.searchParams.get('limit'), 10, MAX_STRATEGY_PAGE) }), 200, noStore)
          }
          if (req.method === 'POST') {
            const parsed = parseStrategyBatch(await readBody(), who.address)
            if (!parsed.ok) return json({ error: { code: 'INPUT_INVALID', message: parsed.message } }, 400)
            const results: Record<string, string> = {}
            for (const s of parsed.value.strategies) results[s.id] = await saveStrategy(db, who.address, s)
            return json({ results }, 200)
          }
          return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'GET or POST.' } }, 405)
        }
        if (/^[A-Za-z0-9_-]{6,64}$/.test(sub)) {
          if (req.method === 'PUT') {
            const b = await readBody()
            const parsed = parseStrategyBatch(b && { chainId: b.chainId, strategies: [b.strategy] }, who.address)
            if (!parsed.ok) return json({ error: { code: 'INPUT_INVALID', message: parsed.message } }, 400)
            const s = parsed.value.strategies[0]
            if (s.id !== sub) return json({ error: { code: 'INPUT_INVALID', message: 'The id in the path and in the strategy differ.' } }, 400)
            const outcome = await saveStrategy(db, who.address, s)
            return json({ outcome }, outcome === 'foreign' ? 403 : 200)
          }
          if (req.method === 'DELETE') {
            const outcome = await removeStrategy(db, who.address, sub)
            return json({ outcome }, outcome === 'missing' ? 404 : outcome === 'active' ? 409 : 200)
          }
          return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'PUT or DELETE.' } }, 405)
        }
        return json({ error: { code: 'NOT_FOUND', message: 'No such strategy route.' } }, 404)
      }
      if (url.pathname === '/chat') {
        const who = await userSessions.verify(bearerToken(req.headers.get('authorization')))
        if (!who) return json({ error: { code: 'SIGN_IN_REQUIRED', message: 'Sign in with your wallet to read or save the conversation.' } }, 401)
        const db = await chatDb()
        if (!db) return json({ error: { code: 'CHAT_STORAGE_DISABLED', message: 'This backend has no database, so the conversation is kept on this device only.' } }, 503)
        if (req.method === 'GET') {
          const page = await latestMessages(db, who.address, clampLimit(url.searchParams.get('limit'), DEFAULT_PAGE, MAX_PAGE), url.searchParams.get('before'))
          return json(page, 200, { 'cache-control': 'no-store' })
        }
        if (req.method === 'POST') {
          const b = await readBody()
          const parsed = parseNewMessages(b)
          if (!parsed.ok) return json({ error: { code: 'INPUT_INVALID', message: parsed.message } }, 400)
          const saved = await appendMessages(db, who.address, parsed.messages)
          return json(saved, 201)
        }
        return json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'GET or POST. Messages are never edited or deleted.' } }, 405)
      }
    }

    if (rpcMatch) {
      const net = rpcMatch[1] as NetKey
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) {
        return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not use the RPC proxy.' } }, 403)
      }
      if (!apiNets.includes(net)) return badNetwork()
      const text = await req.text()
      if (text.length > MAX_BODY_CHARS) return json({ error: { code: 'BODY_TOO_LARGE', message: 'Request body is too large.' } }, 413)
      let body: unknown
      try {
        body = JSON.parse(text)
      } catch {
        return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400)
      }
      const { status, reply } = await rpcProxyFor(net).handle(body)
      return json(reply, status, { 'cache-control': 'no-store' })
    }

    if (url.pathname === '/price' || url.pathname === '/quote') {
      if (!originAllowed(req.headers.get('origin'), req.headers.get('referer'), allowedOrigins)) {
        return json({ error: { code: 'ORIGIN_NOT_ALLOWED', message: 'This origin may not use the quote service.' } }, 403)
      }
      const parsed = parseQuoteRequest(url.searchParams, (id) => gateway.supportsChain(id))
      if (isApiError(parsed)) return json({ error: { code: parsed.code, message: parsed.message } }, parsed.status)
      try {
        if (url.pathname === '/price') {
          // The price does not depend on who asks, so the cache key leaves the wallet out and every
          // user of the same pair and size shares one gateway round trip. The wallet's own allowance is
          // read separately and added to the response.
          const cacheKey = [parsed.chainId, parsed.sellToken, parsed.buyToken, parsed.sellAmount, parsed.slippageBps].join(':').toLowerCase()
          let fresh = false
          const shared = await priceCache.get(cacheKey, async () => {
            fresh = true
            return gateway.best('price', withFee({ ...parsed, taker: NEUTRAL_TAKER }))
          })
          if (fresh) metrics.http.cacheMisses += 1
          else metrics.http.cacheHits += 1
          const allowanceKey = ['a', parsed.chainId, parsed.taker, parsed.sellToken, (shared.body as { spender?: string })?.spender ?? ''].join(':').toLowerCase()
          const out = await allowanceCache.get(allowanceKey + ':' + cacheKey, () => withTakerAllowance(shared, parsed, readAllowance))
          return json(out.body, out.status, { 'x-cache': fresh ? 'miss' : 'hit' })
        }
        // A firm quote may be asked of one provider: the route whose router the wallet has just approved.
        const provider = url.searchParams.get('provider')
        if (provider && !gateway.ids().includes(provider)) return json({ error: { code: 'INPUT_INVALID', message: 'provider is not one of the quote providers' } }, 400)
        const out = await gateway.best('quote', withFee(parsed), { provider: provider ?? undefined })
        return json(out.body, out.status)
      } catch {
        metrics.http.upstreamErrors += 1
        return json({ error: { code: 'UPSTREAM_UNREACHABLE', message: 'Could not reach the quote providers.' } }, 502)
      }
    }

    return json({ error: { code: 'NOT_FOUND', message: 'Unknown route' } }, 404)
  },
})

console.log(
  `[api] listening on :${server.port} (providers: ${gateway.status().map((p) => `${p.id}=${p.configured ? 'on' : 'no key'}`).join(', ')}, trusted proxy hops ${trustedHops}, ` +
    `origin gate ${allowedOrigins.length ? 'on' : 'off'}, operator auth ${adminToken ? 'token' : 'loopback only'})`,
)
// docker stop sends SIGTERM: stop taking new requests, let the ones in flight finish for a moment, then leave.
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    console.log(`[api] ${sig}: shutting down`)
    void server.stop()
    sparks.stop()
    tape?.stop()
    setTimeout(() => process.exit(0), 3_000).unref()
  })
}
if (!adminToken) console.warn('[api] ADMIN_TOKEN is not set: /metrics and detailed /health are limited to direct loopback requests. Set it in production.')
// Tell operators when a quote provider's breaker opens or closes.
setInterval(() => {
  for (const p of gateway.status()) {
    if (p.configured) void alerter.set(`gateway:${p.id}`, p.breaker === 'open', `quote provider ${p.id} is failing and has been taken out of rotation`)
  }
}, 15_000).unref()

// Alerts for what a dead process cannot report about itself (a worker that stopped or keeps restarting, indexer lag, relayer gas,
// every RPC endpoint failing). One API replica looks at a time; the others find the lock taken.
const WATCHDOG_MS = Math.max(5_000, Number(process.env.WATCHDOG_INTERVAL_MS) || 20_000)
let relayerFactsCache: { at: number; facts: RelayerFacts[] } = { at: 0, facts: [] }
/** The relayer's wallet balance is an RPC read, so it is refreshed once a minute. */
async function relayerFacts(): Promise<RelayerFacts[]> {
  if (Date.now() - relayerFactsCache.at < 60_000) return relayerFactsCache.facts
  const rows = await Promise.all(
    apiNets.map(async (n): Promise<RelayerFacts | null> => {
      const st = await (relayers.get(n) ?? relayers.set(n, new Relayer(n)).get(n)!).status()
      return st.relayer ? { net: n, label: NETS[n].label, balanceUsdc: st.balanceUsdc, usedToday: st.usedToday, dailyCap: st.dailyCap } : null
    }),
  )
  relayerFactsCache = { at: Date.now(), facts: rows.filter((r): r is RelayerFacts => r !== null) }
  return relayerFactsCache.facts
}
if (process.env.WATCHDOG_ENABLED !== 'false') {
  startWatchdog({
    intervalMs: WATCHDOG_MS,
    mayRun: async () => (await renewLock('watchdog', lockOwner, WATCHDOG_MS * 3)) || (await tryLock('watchdog', lockOwner, WATCHDOG_MS * 3)),
    collect: async () => factsFrom(await systemView(), await relayerFacts(), rpcPoolStats()),
  })
}

if (monolith) {
  void startLocalIndexer()
  startLocalKeeper()
} else {
  // Workers do the indexing; this process only reads the database for /history and the statistics.
  void initIndexerReadonly(apiNets)
}
