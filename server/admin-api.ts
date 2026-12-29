/**
 * The admin panel's own routes (everything under /admin/ that reports on or controls the Agent side of the backend): one overview that says
 * whether the system works, a self-test that proves it, the server log with a live tail, the event log (model calls, voice clips, admin actions),
 * chat statistics, the model catalog with suggestions, the voice switch and a cache reset.
 *
 * The caller has already checked that the request is from an admin. Nothing here returns a key, a message anyone typed, a reply, or audio:
 * chat statistics are counts and times per wallet, never content.
 */
import type { Db } from './indexer/db'
import { serverLog, type LogLevel } from './admin-log'
import { eventStats, queryEvents, recordEvent, type EventKind, type NewAgentEvent } from './agent-events'
import { providerOverview, runChain, sanitizeLlmConfig, type LlmConfigStore, type UsageTracker } from './agent-llm'
import type { ConcurrencyLimit } from './limiter'
import { LAG_BLOCKS_WARN } from './watchdog'
import { costOfTokens, parseCatalog, queryCatalog, suggest, type CatalogModel, type CatalogSort } from './openrouter-catalog'
import { transcribe, type VoiceConfig } from './agent-voice'
import type { SettingsStore } from './admin-settings'
import { TtlCache } from './scale'
import type { MarketsView, ProbeResult } from './admin-markets'
import { sourceProblems } from './admin-markets'
import type { SourceHealth } from './market/dex'
import { walletStats } from './wallet-events'
import { adminStrategies } from './admin-strategies'
import { parseChainId } from './strategy-store'
import { allNews, createNews, deleteNews, updateNews } from './news-store'
import { parseNewsInput } from '../src/content/news'

/** How a spoken message is marked in its saved metadata. Passed as a bound value: Bun's SQL returns nothing for a pattern with quotes written into the query text. */
const VOICE_MARK = '%"voice":true%'

const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra } })
const bad = (message: string, status = 400) => json({ error: { code: status === 503 ? 'UNAVAILABLE' : status === 404 ? 'NOT_FOUND' : 'INPUT_INVALID', message } }, status)

export interface VoiceState {
  config: VoiceConfig | null
  /** A speech key (or a named provider with its key) is present on the server. */
  keyPresent: boolean
  /** The operator switch. A server with no key stays off whatever this says. */
  switchedOn: boolean
}

interface SystemLike {
  redis?: { configured: boolean; ok: boolean; error: string | null }
  database?: { kind: string; ok: boolean; error: string | null }
  networks?: Record<string, { label: string; chainId: number; contract?: string | null; keeper?: Record<string, unknown>; indexer?: Record<string, unknown> }>
  gateway?: { id: string; configured: boolean; breaker: string }[]
  distributed?: boolean
}

export interface AdminDeps {
  chatDb: () => Promise<Db | null>
  llmStore: LlmConfigStore
  llmUsage: UsageTracker
  gate: ConcurrencyLimit
  gateMax: number
  budgets: { chat: () => number; voice: () => number }
  voice: () => VoiceState
  settings: SettingsStore
  systemView: () => Promise<unknown>
  activeStreams: () => number
  clearCaches: () => number
  rpcStats: () => unknown
  http: () => Record<string, number>
  startedAt: number
  blockNumber: (chainId: number) => Promise<bigint>
  /** The full OpenRouter model list, cached for an hour by the caller. */
  catalog: () => Promise<CatalogModel[]>
  /** The list if it is already in memory, without fetching. */
  catalogIfCached: () => CatalogModel[] | null
  catalogFetchedAt: () => number | null
  /** What the Markets page shows for a chain, with the health of the services behind it. */
  markets: (chainId: number) => Promise<MarketsView>
  /** Asks every coin data source one question and times it. */
  probe: () => Promise<ProbeResult[]>
  /** The two market services' own counters (cheap, in memory): the overview turns failures into problems. */
  sourceHealth: () => SourceHealth[]
  /** The gasless relayers and Circle's passkey service: what the wallets screen shows beside the connection numbers. */
  walletExtras: () => Promise<unknown>
}

// ---------- event-loop lag: how late a timer fires, a plain sign that the process is overloaded ----------
let lagNow = 0
let lagMax = 0
let lagWindowStart = Date.now()
let lagStarted = false
function startLagMonitor() {
  if (lagStarted) return
  lagStarted = true
  let last = performance.now()
  setInterval(() => {
    const now = performance.now()
    lagNow = Math.max(0, now - last - 500)
    last = now
    if (Date.now() - lagWindowStart > 60_000) {
      lagWindowStart = Date.now()
      lagMax = 0
    }
    lagMax = Math.max(lagMax, lagNow)
  }, 500).unref?.()
}

/** One second of silence as a WAV file: a clip the speech service can take, with nothing in it to transcribe. */
export function silentWav(seconds = 1, rate = 16_000): Uint8Array {
  const samples = seconds * rate
  const buf = new Uint8Array(44 + samples * 2)
  const v = new DataView(buf.buffer)
  const tag = (o: number, s: string) => [...s].forEach((c, i) => (buf[o + i] = c.charCodeAt(0)))
  tag(0, 'RIFF')
  v.setUint32(4, 36 + samples * 2, true)
  tag(8, 'WAVE')
  tag(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, 1, true)
  v.setUint32(24, rate, true)
  v.setUint32(28, rate * 2, true)
  v.setUint16(32, 2, true)
  v.setUint16(34, 16, true)
  tag(36, 'data')
  v.setUint32(40, samples * 2, true)
  return buf
}

export interface Problem {
  id: string
  severity: 'error' | 'warn'
  message: string
}

/** A worker that waits for the order contract address of a network has nothing to do yet: that is a setup step, not a failure. */
const waitsForContract = (w: Record<string, unknown>) => /not configured/i.test(String(w.lastError ?? ''))

/** What is wrong right now, in plain words, from the facts the overview already holds. An empty list means everything checked is fine. */
export function findProblems(f: {
  database: { ok: boolean; kind?: string } | undefined
  chatDbOk: boolean
  redis: { configured: boolean; ok: boolean } | undefined
  /** Workers run in their own containers, so a missing heartbeat means a missing worker. */
  distributed?: boolean
  networks: { label: string; contract?: string | null; keeper?: Record<string, unknown>; indexer?: Record<string, unknown> }[]
  llm: { enabled: boolean; calls: number; failures: number }
  voice: { enabled: boolean; calls: number; failures: number }
  logErrors5m: number
  lagMs: number
  budgets: { chatLeft: number; voiceLeft: number }
  sources?: SourceHealth[]
  passkey?: { total: number; failed: number }
}): Problem[] {
  const out: Problem[] = []
  if (!f.chatDbOk) out.push({ id: 'db-chat', severity: 'error', message: 'The conversation database is not reachable, so chats are not being saved.' })
  if (f.database && !f.database.ok) out.push({ id: 'db-index', severity: 'error', message: 'The indexer database is not answering.' })
  if (f.redis?.configured && !f.redis.ok) out.push({ id: 'redis', severity: 'error', message: 'Redis is configured but not answering: shared caches, rate limits and worker control are degraded.' })
  for (const n of f.networks) {
    const k = n.keeper ?? {}
    const i = n.indexer ?? {}
    // A worker container that is gone publishes nothing, and with no heartbeat the view reports it as switched off, so the two
    // rules below stay quiet. A network with an order contract must have both workers reporting (unless an operator paused one).
    if (f.distributed && f.redis?.configured && f.redis.ok && n.contract) {
      for (const [kind, w] of [['keeper', k], ['indexer', i]] as const) {
        if (w.worker === false && w.paused !== true) out.push({ id: `${kind}-missing-${n.label}`, severity: 'error', message: `${n.label}: the ${kind} is not reporting. ${kind === 'keeper' ? 'Orders will not execute' : 'History and reports go stale'} until its container runs again.` })
      }
    }
    if (k.enabled === true && k.paused !== true && k.running !== true && !waitsForContract(k)) out.push({ id: `keeper-${n.label}`, severity: 'error', message: `${n.label}: the keeper is not running, so orders will not execute.` })
    if (typeof k.balanceUsdc === 'number' && k.balanceUsdc >= 0 && k.balanceUsdc < 1) out.push({ id: `keeper-gas-${n.label}`, severity: 'warn', message: `${n.label}: the keeper wallet holds ${k.balanceUsdc.toFixed(2)} USDC, which is low for gas.` })
    if (i.enabled === true && i.paused !== true && i.running !== true && !waitsForContract(i)) out.push({ id: `indexer-${n.label}`, severity: 'error', message: `${n.label}: the indexer is not running, so history and reports go stale.` })
    if (typeof i.lagBlocks === 'number' && i.lagBlocks > LAG_BLOCKS_WARN) out.push({ id: `lag-${n.label}`, severity: 'warn', message: `${n.label}: the indexer is ${i.lagBlocks} blocks behind the chain.` })
  }
  if (f.llm.enabled && f.llm.calls >= 5 && f.llm.failures / f.llm.calls >= 0.5) out.push({ id: 'llm-failing', severity: 'error', message: `The chat model failed ${f.llm.failures} of ${f.llm.calls} calls today.` })
  if (f.voice.enabled && f.voice.calls >= 5 && f.voice.failures / f.voice.calls >= 0.5) out.push({ id: 'voice-failing', severity: 'warn', message: `Voice transcription failed ${f.voice.failures} of ${f.voice.calls} clips today.` })
  if (f.logErrors5m >= 10) out.push({ id: 'log-errors', severity: 'warn', message: `${f.logErrors5m} error lines in the server log in the last 5 minutes.` })
  if (f.lagMs > 250) out.push({ id: 'lag', severity: 'warn', message: `The server is slow to react (${Math.round(f.lagMs)} ms event-loop delay).` })
  if (f.sources) out.push(...sourceProblems(f.sources))
  if (f.passkey && f.passkey.total >= 5 && f.passkey.failed / f.passkey.total >= 0.6) out.push({ id: 'passkey-failing', severity: 'warn', message: `Passkey wallet: ${f.passkey.failed} of ${f.passkey.total} sign-ups and sign-ins failed in the last 24 hours. See Wallets for the reasons.` })
  if (f.budgets.chatLeft <= 0) out.push({ id: 'chat-budget', severity: 'warn', message: 'The daily chat model call limit is used up: the model is paused until tomorrow (UTC).' })
  if (f.budgets.voiceLeft <= 0) out.push({ id: 'voice-budget', severity: 'warn', message: 'The daily voice clip limit is used up.' })
  return out
}

const intParam = (url: URL, name: string, fallback: number, min: number, max: number) => {
  const n = Math.floor(Number(url.searchParams.get(name)))
  return Number.isFinite(n) && n >= min ? Math.min(n, max) : fallback
}

const LEVELS = new Set(['info', 'warn', 'error'])
const KINDS = new Set(['chat', 'voice', 'test', 'admin', 'error', 'wallet'])

export function createAdminApi(d: AdminDeps) {
  startLagMonitor()
  const chatStats = new TtlCache<unknown>(10_000, 20)
  const threadsCache = new TtlCache<unknown>(5_000, 200)
  const walletCache = new TtlCache<unknown>(15_000, 20)
  const marketsCache = new TtlCache<unknown>(20_000, 6)
  const strategyCache = new TtlCache<unknown>(10_000, 100)

  const record = async (e: NewAgentEvent) => recordEvent(await d.chatDb(), e)

  async function chatNumbers(db: Db) {
    const startOfDay = new Date().setUTCHours(0, 0, 0, 0)
    const [all, today, voice] = await Promise.all([
      db`select count(*) as n, count(distinct wallet_address) as w from chat_messages` as Promise<{ n: number | string; w: number | string }[]>,
      db`select count(*) as n from chat_messages where created_at >= ${startOfDay}` as Promise<{ n: number | string }[]>,
      db`select count(*) as n from chat_messages where metadata_json like ${VOICE_MARK}` as Promise<{ n: number | string }[]>,
    ])
    return { messages: Number(all[0]?.n ?? 0), wallets: Number(all[0]?.w ?? 0), today: Number(today[0]?.n ?? 0), voice: Number(voice[0]?.n ?? 0) }
  }

  async function overview() {
    const [system, db] = await Promise.all([d.systemView() as Promise<SystemLike>, d.chatDb()])
    let chat: Awaited<ReturnType<typeof chatNumbers>> | null = null
    let events: Awaited<ReturnType<typeof eventStats>> | null = null
    let chatDbOk = false
    if (db) {
      try {
        chat = (await chatStats.get('numbers', () => chatNumbers(db))) as typeof chat
        events = await eventStats(db, Date.now() - 24 * 3_600_000)
        chatDbOk = true
      } catch {
        chatDbOk = false
      }
    }
    const cfg = d.llmStore.get()
    const usage = d.llmUsage.snapshot()
    const catalog = d.catalogIfCached()
    const rows = usage.rows.map((r) => {
      const price = r.provider === 'openrouter' ? catalog?.find((m) => m.id === r.model) : undefined
      return { ...r, avgMs: r.calls > 0 ? Math.round(r.totalMs / r.calls) : null, costUsd: r.provider === 'openrouter' ? costOfTokens(r.tokensIn, r.tokensOut, price) : null }
    })
    const calls = rows.reduce((s, r) => s + r.calls, 0)
    const failures = rows.reduce((s, r) => s + r.failures, 0)
    const voice = d.voice()
    const vstats = events?.byKind.voice
    const mem = process.memoryUsage()
    const counts = serverLog.counts()
    const recentErrors = serverLog.query({ level: 'error', limit: 200 }).rows.filter((e) => Date.now() - e.at < 300_000).length
    const networks = Object.values(system.networks ?? {})
    let passkey: { total: number; failed: number } | undefined
    if (db && chatDbOk) {
      try {
        const w = (await walletCache.get('day', () => walletStats(db, Date.now() - 24 * 3_600_000))) as Awaited<ReturnType<typeof walletStats>>
        passkey = { total: w.passkey.register.total + w.passkey.login.total, failed: w.passkey.register.failed + w.passkey.login.failed }
      } catch {
        passkey = undefined
      }
    }
    const problems = findProblems({
      database: system.database,
      chatDbOk,
      redis: system.redis,
      distributed: system.distributed === true,
      networks,
      llm: { enabled: cfg.enabled, calls, failures },
      voice: { enabled: voice.config !== null, calls: vstats?.total ?? 0, failures: vstats?.failed ?? 0 },
      logErrors5m: recentErrors,
      lagMs: lagMax,
      budgets: { chatLeft: d.budgets.chat(), voiceLeft: d.budgets.voice() },
      sources: d.sourceHealth(),
      passkey,
    })
    return {
      now: Date.now(),
      uptimeSeconds: Math.floor((Date.now() - d.startedAt) / 1000),
      health: { ok: problems.every((p) => p.severity !== 'error'), problems },
      runtime: { rssMb: Math.round(mem.rss / 1048576), heapMb: Math.round(mem.heapUsed / 1048576), lagMs: Math.round(lagNow), lagMaxMs: Math.round(lagMax), pid: process.pid },
      http: d.http(),
      streams: { active: d.activeStreams() },
      llm: {
        enabled: cfg.enabled,
        mode: cfg.fallback ? 'fallback' : 'single',
        primary: cfg.primary,
        fallback: cfg.fallback,
        gate: { running: d.gate.running, queued: d.gate.queued, max: d.gateMax },
        budgetLeft: d.budgets.chat(),
        usage: { day: usage.day, rows },
        providers: providerOverview().map((p) => ({ id: p.id, label: p.label, ready: p.ready })),
      },
      voice: { enabled: voice.config !== null, keyPresent: voice.keyPresent, switchedOn: voice.switchedOn, provider: voice.config?.provider ?? null, model: voice.config?.model ?? null, maxSeconds: voice.config?.maxSeconds ?? null, dailyLeft: d.budgets.voice(), last24h: vstats ?? null },
      chat,
      events: events ? { byKind: events.byKind, wallets: events.wallets } : null,
      system: { distributed: system.distributed ?? false, redis: system.redis ?? null, database: system.database ?? null, gateway: system.gateway ?? [], networks: system.networks ?? {} },
      rpc: d.rpcStats(),
      logs: { size: serverLog.size, counts },
      sources: d.sourceHealth(),
      passkey: passkey ?? null,
    }
  }

  async function selfTest() {
    const checks: { id: string; name: string; ok: boolean; skipped: boolean; ms: number; detail: string }[] = []
    const run = async (id: string, name: string, fn: () => Promise<string>, skip?: string) => {
      if (skip) return void checks.push({ id, name, ok: true, skipped: true, ms: 0, detail: skip })
      const t = performance.now()
      try {
        const detail = await fn()
        checks.push({ id, name, ok: true, skipped: false, ms: Math.round(performance.now() - t), detail })
      } catch (e) {
        checks.push({ id, name, ok: false, skipped: false, ms: Math.round(performance.now() - t), detail: e instanceof Error ? e.message.slice(0, 200) : 'failed' })
      }
    }
    const system = (await d.systemView()) as SystemLike
    const db = await d.chatDb()
    await run('database', 'Database read and write', async () => {
      if (!db) throw new Error('no database is open')
      await db`select 1`
      const n = (await db`select count(*) as n from agent_events`) as { n: number | string }[]
      return `answers; ${Number(n[0]?.n ?? 0)} events logged`
    })
    await run('redis', 'Redis', async () => {
      if (!system.redis?.ok) throw new Error(system.redis?.error ?? 'not answering')
      return 'answers'
    }, system.redis?.configured ? undefined : 'Not configured (optional: one process needs no Redis)')
    for (const n of Object.values(system.networks ?? {})) {
      await run(`rpc-${n.chainId}`, `${n.label} chain connection`, async () => `latest block ${(await d.blockNumber(n.chainId)).toString()}`)
      const k = n.keeper ?? {}
      const i = n.indexer ?? {}
      await run(`keeper-${n.chainId}`, `${n.label} keeper`, async () => {
        if (k.running !== true) throw new Error(k.paused === true ? 'paused by an operator' : String(k.lastError ?? 'not running'))
        return `running${typeof k.balanceUsdc === 'number' && k.balanceUsdc >= 0 ? `, wallet ${k.balanceUsdc.toFixed(2)} USDC` : ''}`
      }, waitsForContract(k) ? 'Waiting for the order contract address of this network' : k.enabled === true || k.worker === true ? undefined : 'Keeper is off for this network')
      await run(`indexer-${n.chainId}`, `${n.label} indexer`, async () => {
        if (i.running !== true) throw new Error(i.paused === true ? 'paused by an operator' : String(i.lastError ?? 'not running'))
        const lag = typeof i.lagBlocks === 'number' ? i.lagBlocks : null
        if (lag !== null && lag > 200) throw new Error(`${lag} blocks behind`)
        return lag === null ? 'running' : `running, ${lag} blocks behind`
      }, waitsForContract(i) ? 'Waiting for the order contract address of this network' : i.enabled === true || i.worker === true ? undefined : 'Indexer is off for this network')
    }
    await run('markets', 'Coin data (Arc pools)', async () => {
      const v = await d.markets(5042)
      if (!v.board) throw new Error(v.errors[0] ?? 'no pool data')
      return `${v.withPool} of ${v.listed} listed coins have a pool${v.errors.length ? `; ${v.errors[0]}` : ''}`
    })
    const cfg = d.llmStore.get()
    await run('model', 'Chat model', async () => {
      const probe = await runChain(cfg, { text: 'balance', tokens: ['tBTC'], quote: 'USDC' }, { timeoutMs: 15_000, gate: d.gate })
      if (!probe.out) throw new Error(probe.busy ? 'the model is busy' : (probe.attempts[probe.attempts.length - 1]?.error ?? 'no answer'))
      const a = probe.attempts[probe.attempts.length - 1]
      return `${probe.used?.provider}/${probe.used?.model} answered in ${a?.ms ?? 0} ms`
    }, cfg.enabled && cfg.primary ? undefined : 'The chat model is switched off (built-in rules only)')
    const voice = d.voice()
    await run('voice', 'Speech to text', async () => {
      if (!voice.config) throw new Error('not configured')
      await transcribe(voice.config, silentWav(), 'audio/wav')
      return `${voice.config.provider} ${voice.config.model} accepted a test clip`
    }, voice.config ? undefined : voice.keyPresent && !voice.switchedOn ? 'Switched off by an operator' : 'No speech key on this server')
    const ok = checks.every((c) => c.ok)
    await record({ kind: 'test', ok, ms: checks.reduce((s, c) => s + c.ms, 0), detail: `self-test: ${checks.filter((c) => !c.ok).map((c) => c.id).join(', ') || 'all passed'}` })
    return { at: Date.now(), ok, checks }
  }

  /** Returns a response for an admin route this module owns, or null for any other path. */
  return async function handle(req: Request, url: URL, actor: string): Promise<Response | null> {
    const p = url.pathname
    const get = req.method === 'GET'
    const post = req.method === 'POST'

    if (p === '/admin/overview' && get) return json(await overview())
    if (p === '/admin/selftest' && post) return json(await selfTest())

    if (p === '/admin/logs' && get) {
      const level = url.searchParams.get('level') ?? ''
      return json({
        ...serverLog.query({ level: LEVELS.has(level) ? (level as LogLevel) : undefined, source: url.searchParams.get('source') || undefined, q: url.searchParams.get('q') ?? undefined, page: intParam(url, 'page', 1, 1, 100_000), limit: intParam(url, 'limit', 50, 1, 200) }),
        sources: serverLog.sources(),
        counts: serverLog.counts(),
        buffered: serverLog.size,
      })
    }
    if (p === '/admin/logs/stream' && get) {
      const enc = new TextEncoder()
      let unsubscribe = () => {}
      let beat: ReturnType<typeof setInterval> | undefined
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (event: string, data: unknown) => {
            try {
              controller.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`))
            } catch {
              /* the viewer went away */
            }
          }
          const after = Math.max(0, Math.floor(Number(url.searchParams.get('after'))) || 0)
          // A viewer that reconnects passes the last line it saw and gets only what came after.
          for (const e of serverLog.since(after, 100)) send('log', e)
          unsubscribe = serverLog.subscribe((e) => send('log', e))
          beat = setInterval(() => {
            try {
              controller.enqueue(enc.encode(': keep-alive\n\n'))
            } catch {
              /* closed */
            }
          }, 15_000)
          req.signal.addEventListener('abort', () => {
            unsubscribe()
            if (beat) clearInterval(beat)
            try {
              controller.close()
            } catch {
              /* already closed */
            }
          })
        },
        cancel() {
          unsubscribe()
          if (beat) clearInterval(beat)
        },
      })
      return new Response(stream, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no' } })
    }

    if (p === '/admin/events' && get) {
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      const kind = url.searchParams.get('kind') ?? ''
      const ok = url.searchParams.get('ok')
      return json(await queryEvents(db, { kind: KINDS.has(kind) ? (kind as EventKind) : undefined, ok: ok === '1' ? true : ok === '0' ? false : undefined, wallet: url.searchParams.get('wallet') ?? undefined, page: intParam(url, 'page', 1, 1, 100_000), limit: intParam(url, 'limit', 20, 1, 100) }))
    }
    if (p === '/admin/events/stats' && get) {
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      const hours = intParam(url, 'hours', 24, 1, 24 * 30)
      const stats = await eventStats(db, Date.now() - hours * 3_600_000)
      const catalog = d.catalogIfCached()
      return json({ ...stats, hours, models: stats.models.map((m) => ({ ...m, costUsd: m.provider === 'openrouter' ? costOfTokens(m.tokensIn, m.tokensOut, catalog?.find((c) => c.id === m.model)) : null })) })
    }

    if (p === '/admin/chat/stats' && get) {
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      return json(await chatStats.get('numbers', () => chatNumbers(db)))
    }
    if (p === '/admin/chat/threads' && get) {
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      const limit = intParam(url, 'limit', 20, 1, 100)
      const wallet = (url.searchParams.get('q') ?? '').toLowerCase().replace(/[^0-9a-fx]/g, '').slice(0, 42)
      const like = `%${wallet}%`
      const pageWanted = intParam(url, 'page', 1, 1, 100_000)
      if ((url.searchParams.get('q') ?? '').trim() !== '' && wallet === '') return json({ rows: [], page: 1, limit, total: 0, pages: 1 })
      // Counts and times per wallet only. What anyone wrote is private to that wallet and is not readable from here.
      const body = await threadsCache.get(`${wallet}:${pageWanted}:${limit}`, async () => {
        const t = (await db`select count(*) as n from (select 1 from chat_messages where (${wallet} = '' or wallet_address like ${like}) group by wallet_address) t`) as { n: number | string }[]
        const total = Number(t[0]?.n ?? 0)
        const pages = Math.max(1, Math.ceil(total / limit))
        const page = Math.min(pageWanted, pages)
        const rows = (await db`select wallet_address, count(*) as n, min(created_at) as first_at, max(created_at) as last_at, sum(case when metadata_json like ${VOICE_MARK} then 1 else 0 end) as voice
          from chat_messages where (${wallet} = '' or wallet_address like ${like}) group by wallet_address order by last_at desc limit ${limit} offset ${(page - 1) * limit}`) as { wallet_address: string; n: number | string; first_at: number | string; last_at: number | string; voice: number | string | null }[]
        return { rows: rows.map((r) => ({ wallet: r.wallet_address, messages: Number(r.n), voice: Number(r.voice ?? 0), firstAt: Number(r.first_at), lastAt: Number(r.last_at) })), page, limit, total, pages }
      })
      return json(body)
    }

    if (p === '/admin/voice' && get) {
      const v = d.voice()
      const db = await d.chatDb()
      const stats = db ? await eventStats(db, Date.now() - 24 * 3_600_000).catch(() => null) : null
      return json({ enabled: v.config !== null, keyPresent: v.keyPresent, switchedOn: v.switchedOn, provider: v.config?.provider ?? null, model: v.config?.model ?? null, maxSeconds: v.config?.maxSeconds ?? null, dailyCalls: v.config?.dailyCalls ?? null, dailyLeft: d.budgets.voice(), last24h: stats?.byKind.voice ?? null, updatedAt: d.settings.get().updatedAt })
    }
    if (p === '/admin/voice' && req.method === 'PUT') {
      let body: { enabled?: unknown } = {}
      try {
        body = (await req.json()) as typeof body
      } catch {
        return bad('Body must be JSON: { "enabled": boolean }')
      }
      if (typeof body.enabled !== 'boolean') return bad('enabled must be true or false.')
      d.settings.set({ voiceEnabled: body.enabled })
      await record({ kind: 'admin', ok: true, detail: `${actor}: voice input ${body.enabled ? 'switched on' : 'switched off'}` })
      const v = d.voice()
      return json({ enabled: v.config !== null, keyPresent: v.keyPresent, switchedOn: v.switchedOn })
    }
    if (p === '/admin/voice/test' && post) {
      const v = d.voice()
      if (!v.config) return bad(v.keyPresent ? 'Voice is switched off.' : 'There is no speech key on this server.', 409)
      const t = performance.now()
      try {
        await transcribe(v.config, silentWav(), 'audio/wav')
        const ms = Math.round(performance.now() - t)
        await record({ kind: 'test', ok: true, ms, provider: v.config.provider, model: v.config.model, detail: `${actor}: speech test` })
        return json({ ok: true, ms, error: null })
      } catch (e) {
        const ms = Math.round(performance.now() - t)
        const error = e instanceof Error ? e.message.slice(0, 160) : 'failed'
        await record({ kind: 'test', ok: false, ms, provider: v.config.provider, model: v.config.model, detail: `${actor}: speech test failed: ${error}` })
        return json({ ok: false, ms, error })
      }
    }

    if (p === '/admin/markets' && get) {
      // Coin data as the visitors see it. Pools exist on Arc Mainnet only, so that is the default; a chain with no source answers with a note, not an error.
      const chainId = intParam(url, 'chainId', 5042, 1, 1_000_000_000)
      return json(await marketsCache.get(`${chainId}`, () => d.markets(chainId)))
    }
    if (p === '/admin/markets/probe' && post) {
      const results = await d.probe()
      await record({ kind: 'admin', ok: results.every((r) => r.ok), detail: `${actor}: coin data probe: ${results.filter((r) => !r.ok).map((r) => r.id).join(', ') || 'all answered'}` })
      return json({ at: Date.now(), results })
    }
    if (p === '/admin/strategies' && get) {
      // Strategy Builder numbers and history for one network, optionally one wallet or one status. Read only.
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      const chainId = parseChainId(url.searchParams.get('chainId'))
      if (chainId === null) return bad('chainId must be a positive integer.')
      const wallet = url.searchParams.get('wallet') ?? ''
      if (wallet && !/^0x[0-9a-fA-F]{40}$/.test(wallet)) return bad('wallet must be a 0x address.')
      const q = { chainId, wallet, status: url.searchParams.get('status'), page: url.searchParams.get('page'), logPage: url.searchParams.get('logPage') }
      return json(await strategyCache.get(JSON.stringify(q), () => adminStrategies(db, q)))
    }

    if (p === '/admin/news' && get) {
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      return json({ posts: await allNews(db) })
    }
    const newsOne = /^\/admin\/news\/([a-z0-9-]{3,64})$/.exec(p)
    if ((p === '/admin/news' && post) || (newsOne && (req.method === 'PUT' || req.method === 'DELETE'))) {
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      if (req.method === 'DELETE') {
        if (!(await deleteNews(db, newsOne![1]!))) return bad('There is no such entry.', 404)
        await record({ kind: 'admin', ok: true, detail: `${actor}: removed news entry ${newsOne![1]}` })
        return json({ ok: true })
      }
      let body: unknown
      try {
        body = await req.json()
      } catch {
        return bad('Body must be JSON.')
      }
      const input = parseNewsInput(body)
      if (!input.ok) return bad(input.message)
      const saved = newsOne ? await updateNews(db, newsOne[1]!, input.value) : await createNews(db, input.value)
      if (!saved) return bad('There is no such entry.', 404)
      await record({ kind: 'admin', ok: true, detail: `${actor}: ${newsOne ? 'changed' : 'added'} ${saved.kind} "${saved.title.slice(0, 80)}"${saved.published ? '' : ' (draft)'}` })
      return json({ post: saved })
    }

    if (p === '/admin/wallets' && get) {
      const db = await d.chatDb()
      if (!db) return bad('No database is open.', 503)
      const hours = intParam(url, 'hours', 24 * 7, 1, 24 * 30)
      const [stats, extras] = await Promise.all([walletCache.get(`stats:${hours}`, () => walletStats(db, Date.now() - hours * 3_600_000)), d.walletExtras()])
      return json({ hours, ...(stats as object), ...(extras as object), at: Date.now() })
    }

    if (p === '/admin/cache/clear' && post) {
      const cleared = d.clearCaches()
      chatStats.clear()
      threadsCache.clear()
      walletCache.clear()
      marketsCache.clear()
      strategyCache.clear()
      await record({ kind: 'admin', ok: true, detail: `${actor}: cleared ${cleared} cached answers` })
      return json({ ok: true, cleared })
    }

    if (p === '/admin/agent-llm/catalog' && get) {
      const provider = url.searchParams.get('provider') ?? 'openrouter'
      if (provider !== 'openrouter') {
        const info = providerOverview().find((x) => x.id === provider)
        if (!info) return bad('Unknown provider.')
        return json({ kind: 'presets', provider, presets: info.presets.map((m) => ({ id: m.model, name: m.label, cost: m.cost })), note: info.note })
      }
      let models: CatalogModel[]
      try {
        models = await d.catalog()
      } catch {
        return json({ error: { code: 'MODEL_LIST_UNAVAILABLE', message: 'OpenRouter did not answer. Try again in a moment, or type a model name by hand.' } }, 502)
      }
      const sort = url.searchParams.get('sort')
      const page = queryCatalog(models, {
        q: url.searchParams.get('q') ?? undefined,
        sort: sort === 'name' || sort === 'context' || sort === 'cost' ? (sort as CatalogSort) : 'cost',
        onlyFree: url.searchParams.get('free') === '1',
        onlyJson: url.searchParams.get('json') === '1',
        noReasoning: url.searchParams.get('noreasoning') === '1',
        page: intParam(url, 'page', 1, 1, 10_000),
        limit: intParam(url, 'limit', 15, 1, 50),
      })
      const ready = providerOverview().find((x) => x.id === 'openrouter')?.ready ?? false
      return json({ kind: 'catalog', provider, ...page, suggested: suggest(models), fetchedAt: d.catalogFetchedAt(), keyReady: ready, totalAll: models.length })
    }

    if (p === '/admin/agent-llm/test' && post) {
      let body: { provider?: unknown; model?: unknown } = {}
      try {
        body = (await req.json()) as typeof body
      } catch {
        return bad('Body must be JSON.')
      }
      const one = sanitizeLlmConfig({ enabled: true, primary: { provider: body.provider, model: body.model } })
      if (!one.primary) return bad('Unknown provider or invalid model name.')
      // Streamed, so the test also shows how long the first word takes: what a visitor actually waits for.
      const t0 = performance.now()
      let first: number | null = null
      const probe = await runChain(one, { text: 'buy 5 dollars of bitcoin', tokens: ['tBTC', 'tETH'], quote: 'USDC' }, { timeoutMs: 20_000, gate: d.gate, retries: 0, onDelta: () => (first ??= Math.round(performance.now() - t0)) })
      const a = probe.attempts[0]
      const ok = Boolean(probe.out)
      await record({ kind: 'test', ok, ms: a?.ms ?? 0, provider: one.primary.provider, model: one.primary.model, stream: true, tokensIn: probe.usage?.tokensIn, tokensOut: probe.usage?.tokensOut, detail: `${actor}: model test${ok ? '' : `: ${a?.error ?? 'no answer'}`}` })
      return json({ ok, ms: a?.ms ?? 0, firstWordMs: first, error: ok ? null : probe.busy ? 'the model queue is full' : (a?.error ?? 'no answer'), command: probe.out?.command ?? null, reply: probe.out?.reply?.slice(0, 200) ?? null, tokensIn: probe.usage?.tokensIn ?? null, tokensOut: probe.usage?.tokensOut ?? null })
    }

    return null
  }
}

export { parseCatalog }
