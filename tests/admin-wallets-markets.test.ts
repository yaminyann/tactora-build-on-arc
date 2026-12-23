import { describe, expect, test } from 'bun:test'
import { createAdminApi, findProblems, type AdminDeps } from '../server/admin-api'
import { marketsView, probeSources, sourceProblems } from '../server/admin-markets'
import { eventStats } from '../server/agent-events'
import { openDb } from '../server/indexer/db'
import { DexData } from '../server/market/dex'
import { countWallets, listUsers, parseWalletReport, recordWalletReport, saveWalletProfile, walletProfiles, walletStats, type WalletProfile } from '../server/wallet-events'
import { passkeyErrorCode } from '../src/wallet/passkeyErrors'
import { walletKindOf } from '../src/wallet/report'

const WALLET_A = '0x' + 'a1'.repeat(20)
const WALLET_B = '0x' + 'b2'.repeat(20)
const CIR = '0x171a4217b86a807a64eb94757db6849fb4bdbaa0'
const WETH = '0x4200000000000000000000000000000000000006'
const USDC = '0x3600000000000000000000000000000000000000'
const listed = [
  { address: CIR, symbol: 'cirBTC', name: 'Circle BTC' },
  { address: WETH, symbol: 'WETH', name: 'Wrapped Ether' },
  { address: USDC, symbol: 'USDC', name: 'USD Coin' },
]

const settle = () => Bun.sleep(80)

describe('wallet reports from the browser', () => {
  test('a valid report becomes an event with fixed words only', () => {
    const r = parseWalletReport({ connector: 'passkey', action: 'register', ok: false, error: 'cancelled', wallet: WALLET_A.toUpperCase().replace('0X', '0x'), ms: 1234.4 })
    expect(r).toEqual({ ok: true, event: { kind: 'wallet', ok: false, wallet: WALLET_A, ms: 1234, provider: 'passkey', model: 'register', detail: 'cancelled' } })
    const connected = parseWalletReport({ connector: 'injected', action: 'connected', wallet: WALLET_B })
    expect(connected).toMatchObject({ ok: true, event: { ok: true, provider: 'injected', model: 'connected', detail: null } })
  })

  test('anything outside the lists is refused, so no free text is ever stored', () => {
    expect(parseWalletReport(null).ok).toBe(false)
    expect(parseWalletReport([]).ok).toBe(false)
    expect(parseWalletReport({ connector: 'my-wallet', action: 'connected' }).ok).toBe(false)
    expect(parseWalletReport({ connector: 'passkey', action: 'drain' }).ok).toBe(false)
    expect(parseWalletReport({ connector: 'injected', action: 'register' }).ok).toBe(false) // passkey steps only
    expect(parseWalletReport({ connector: 'passkey', action: 'login', ok: false, error: 'Circle said 155509 for user bob' }).ok).toBe(false)
    expect(parseWalletReport({ connector: 'passkey', action: 'login', wallet: 'not-an-address' }).ok).toBe(false)
    // A failure without an error word is stored as "other"; a silly time is dropped, not stored.
    expect(parseWalletReport({ connector: 'passkey', action: 'login', ok: false, ms: -5 })).toMatchObject({ ok: true, event: { detail: 'other', ms: null } })
  })

  test('the browser side maps connectors to the same kinds and codes', () => {
    expect(walletKindOf('circlePasskey')).toBe('passkey')
    expect(walletKindOf('walletConnect')).toBe('walletconnect')
    expect(walletKindOf('coinbaseWalletSDK')).toBe('coinbase')
    expect(walletKindOf('io.metamask', 'injected')).toBe('injected')
    expect(walletKindOf('something-else')).toBe('other')
    expect(passkeyErrorCode({ name: 'NotAllowedError' })).toBe('cancelled')
    expect(passkeyErrorCode({ message: 'x', details: 'error 155509' })).toBe('mainnet_policy')
    expect(passkeyErrorCode({ message: 'Failed to fetch' })).toBe('network')
    expect(passkeyErrorCode(new Error('boom'))).toBe('other')
  })

  test('stats count connections per kind, the passkey funnel, the reasons and a daily series', async () => {
    const db = await openDb('sqlite://:memory:')
    const send = (b: unknown) => {
      const p = parseWalletReport(b)
      if (!p.ok) throw new Error(p.message)
      recordWalletReport(db, p.event)
    }
    send({ connector: 'passkey', action: 'register', ok: true, ms: 4000 })
    send({ connector: 'passkey', action: 'connected', wallet: WALLET_A })
    send({ connector: 'passkey', action: 'login', ok: false, error: 'cancelled', ms: 2000 })
    send({ connector: 'passkey', action: 'login', ok: false, error: 'domain', ms: 100 })
    send({ connector: 'injected', action: 'connected', wallet: WALLET_B })
    send({ connector: 'injected', action: 'connected', wallet: WALLET_B })
    await settle()
    const s = await walletStats(db, Date.now() - 3_600_000, 7)
    expect(s.wallets).toBe(2)
    expect(s.connectors).toEqual([
      { connector: 'injected', connects: 2, wallets: 1 },
      { connector: 'passkey', connects: 1, wallets: 1 },
    ])
    expect(s.passkey.register).toEqual({ total: 1, failed: 0 })
    expect(s.passkey.login).toEqual({ total: 2, failed: 2 })
    expect(s.passkey.errors.map((e) => e.code).sort()).toEqual(['cancelled', 'domain'])
    expect(s.passkey.avgMs).toBe(2033)
    expect(s.passkey.lastOkAt).not.toBeNull()
    expect(s.passkey.lastFailAt).not.toBeNull()
    expect(s.daily).toHaveLength(7)
    expect(s.daily[6]).toMatchObject({ connects: 3, passkey: 1 })
    expect(s.recent).toHaveLength(6)
    // Wallet events are not Agent use: they stay out of the Agent event totals.
    expect((await eventStats(db, 0)).byKind.wallet).toBeUndefined()
  })
})

describe('which wallet is which, for the user counts', () => {
  const NOW = 2_000_000_000
  const OLD = NOW - 30 * 86_400
  const profile = (address: string, kind: WalletProfile['kind'], lastSeen: number): WalletProfile => ({ address, kind, firstSeen: OLD, lastSeen })

  test('a successful connection stores the kind of the address once; a failed one or a passkey step stores nothing', async () => {
    const db = await openDb('sqlite://:memory:')
    const send = (body: unknown) => {
      const p = parseWalletReport(body)
      if (!p.ok) throw new Error(p.message)
      recordWalletReport(db, p.event)
    }
    send({ connector: 'passkey', action: 'connected', wallet: WALLET_A.toUpperCase().replace('0X', '0x') })
    send({ connector: 'passkey', action: 'connected', wallet: WALLET_A })
    send({ connector: 'injected', action: 'connected', wallet: WALLET_B, ok: false })
    send({ connector: 'passkey', action: 'register', ok: true })
    await settle()
    expect(await walletProfiles(db)).toEqual([expect.objectContaining({ address: WALLET_A.toLowerCase(), kind: 'passkey' })])
  })

  test('the latest connection names the kind, the first one keeps the date', async () => {
    const db = await openDb('sqlite://:memory:')
    await saveWalletProfile(db, WALLET_A, 'injected', 1_000_000)
    await saveWalletProfile(db, WALLET_A, 'walletconnect', 5_000_000)
    expect(await walletProfiles(db, WALLET_A)).toEqual([{ address: WALLET_A.toLowerCase(), kind: 'walletconnect', firstSeen: 1000, lastSeen: 5000 }])
    expect(await walletProfiles(db, WALLET_B)).toEqual([])
  })

  test('traders and connections are merged by address, and recent means either one', () => {
    const traded = new Map([['0xa', OLD], ['0xb', OLD]])
    const profiles = [profile('0xa', 'passkey', NOW - 60), profile('0xc', 'injected', OLD)]
    const c = countWallets(traded, profiles, NOW)
    expect(c).toMatchObject({ all: 3, traded: 2, connectedOnly: 1, active7d: 1 })
    expect(c.byKind.passkey).toEqual({ all: 1, traded: 1, active7d: 1 })
    expect(c.byKind.unknown).toEqual({ all: 1, traded: 1, active7d: 0 })
    expect(c.byKind.injected).toEqual({ all: 1, traded: 0, active7d: 0 })
  })

  test('a trader beyond the listed rows is not listed again as connected only', () => {
    const top = [{ address: '0xa', orders: 1, filled: 0, dcaPlans: 0, dcaRuns: 0, swaps: 0, volumeUnits: '5', firstSeen: OLD, lastSeen: OLD }]
    const everyTrader = new Map([['0xa', OLD], ['0xb', OLD]])
    const rows = listUsers(top, everyTrader, [profile('0xb', 'passkey', NOW), profile('0xc', 'passkey', NOW)])
    expect(rows.map((r) => [r.address, r.kind, r.traded])).toEqual([['0xa', 'unknown', true], ['0xc', 'passkey', false]])
  })
})

describe('coin data health and view', () => {
  const geckoBody = { data: [], included: [] }

  test('DexData counts calls, failures, rate limits and timing per service, and passes answers on untouched', async () => {
    let n = 0
    const fn = ((url: string) => {
      n += 1
      if (url.includes('dexscreener')) return Promise.resolve(n === 1 ? new Response('[]', { status: 200 }) : new Response('{}', { status: 429 }))
      return Promise.reject(new Error('network down'))
    }) as unknown as typeof fetch
    let t = 1000
    const dex = new DexData({ fetchFn: fn, now: () => (t += 50) })
    await dex.pool(5042, CIR) // dexscreener ok (empty: no pool), cached
    await expect(dex.pool(5042, WETH)).rejects.toThrow() // dexscreener 429, then gecko down
    const h = dex.health()
    const ds = h.sources.find((s) => s.id === 'dexscreener')!
    const gk = h.sources.find((s) => s.id === 'geckoterminal')!
    expect(ds).toMatchObject({ calls: 2, failures: 1, rateLimited: 1, lastError: 'answered 429' })
    expect(ds.lastOkAt).not.toBeNull()
    expect(ds.avgMs).toBeGreaterThan(0)
    expect(gk.calls).toBeGreaterThanOrEqual(1)
    expect(gk.failures).toBe(gk.calls)
    expect(gk.lastError).toBe('network down')
    expect(h.gecko.perMinute).toBe(24)
    expect(h.caches.pools).toBeGreaterThanOrEqual(1)
  })

  test('a service that fails half the time becomes a problem in the overview rules; a healthy one does not', () => {
    const healthy = { id: 'dexscreener' as const, calls: 50, failures: 2, rateLimited: 0, lastOkAt: 1, lastErrorAt: null, lastError: null, lastMs: 100, avgMs: 100 }
    const failing = { ...healthy, id: 'geckoterminal' as const, calls: 20, failures: 14, rateLimited: 9, lastError: 'answered 429' }
    expect(sourceProblems([healthy])).toEqual([])
    const out = sourceProblems([healthy, failing])
    expect(out).toHaveLength(1)
    expect(out[0].message).toContain('GeckoTerminal failed 14 of 20')
    expect(out[0].message).toContain('9 rate limited')
    const base = { database: { ok: true }, chatDbOk: true, redis: undefined, networks: [], llm: { enabled: false, calls: 0, failures: 0 }, voice: { enabled: false, calls: 0, failures: 0 }, logErrors5m: 0, lagMs: 0, budgets: { chatLeft: 10, voiceLeft: 10 } }
    expect(findProblems({ ...base, sources: [failing] }).map((p) => p.id)).toContain('market-geckoterminal')
    expect(findProblems({ ...base, passkey: { total: 10, failed: 7 } }).map((p) => p.id)).toContain('passkey-failing')
    expect(findProblems({ ...base, passkey: { total: 10, failed: 2 } })).toEqual([])
    expect(findProblems({ ...base, passkey: { total: 2, failed: 2 } })).toEqual([]) // too few attempts to say
  })

  test('the markets view counts listed coins and the ones without a pool, and says why when a part fails', async () => {
    const pairs = [
      {
        chainId: 'arc',
        dexId: 'uniswap-v3',
        url: 'https://dexscreener.com/arc/x',
        pairAddress: '0x82916bee18fcef517b26c72d7cb5f13694e1db41',
        baseToken: { address: CIR, symbol: 'cirBTC' },
        quoteToken: { address: USDC, symbol: 'USDC' },
        priceUsd: '47000',
        volume: { h24: 4_000_000 },
        liquidity: { usd: 9_000_000 },
        priceChange: { h24: 1.2 },
      },
    ]
    const fn = ((url: string) => Promise.resolve(url.includes('dexscreener') ? new Response(JSON.stringify(pairs), { status: 200 }) : new Response(JSON.stringify(geckoBody), { status: 200 }))) as unknown as typeof fetch
    const dex = new DexData({ fetchFn: fn })
    const v = await marketsView(dex, { supports: () => true, get: async () => listed }, 5042, 123)
    expect(v).toMatchObject({ chainId: 5042, generatedAt: 123, listed: 3, withPool: 1 })
    expect(v.board?.markets[0]).toMatchObject({ symbol: 'cirBTC', priceUsd: 47000, liquidityUsd: 9_000_000 })
    // WETH has no pool; USDC is a stablecoin (the quote of every market) and is not reported as missing one.
    expect(v.withoutPool.map((t) => t.symbol)).toEqual(['WETH'])
    expect(v.health.sources.find((s) => s.id === 'dexscreener')!.calls).toBeGreaterThan(0)

    const noChain = await marketsView(dex, { supports: () => false, get: async () => listed }, 5042002)
    expect(noChain.errors[0]).toContain('no market data source')
    expect(noChain.board).toBeNull()

    const brokenRegistry = await marketsView(dex, { supports: () => true, get: async () => Promise.reject(new Error('registry down')) }, 5042)
    expect(brokenRegistry.errors[0]).toContain('registry down')
  })

  test('the probe asks each source one question and reports success and failure separately', async () => {
    const fn = ((url: string) => {
      if (url.includes('dexscreener')) return Promise.resolve(new Response(JSON.stringify({ pairs: [{}, {}] }), { status: 200 }))
      if (url.includes('geckoterminal')) return Promise.resolve(new Response('{}', { status: 429 }))
      if (url.includes('coinbase')) return Promise.resolve(new Response(JSON.stringify({ price: '47000.5' }), { status: 200 }))
      if (url.includes('circle')) return Promise.resolve(new Response('{}', { status: 401 }))
      return Promise.reject(new Error('unexpected'))
    }) as unknown as typeof fetch
    const res = await probeSources({ fetchFn: fn, tokens: { supports: () => true, get: async () => listed }, circleUrl: 'https://modular-sdk.circle.com/v1' })
    const by = Object.fromEntries(res.map((r) => [r.id, r]))
    expect(by.dexscreener).toMatchObject({ ok: true, detail: '2 pairs in the answer' })
    expect(by.geckoterminal).toMatchObject({ ok: false, status: 429 })
    expect(by.geckoterminal.detail).toContain('rate limited')
    expect(by.coinbase.ok).toBe(true)
    expect(by.coinbase.detail).toContain('47,000.5')
    expect(by.registry).toMatchObject({ ok: true, detail: '3 tokens' })
    expect(by.circle).toMatchObject({ ok: true, status: 401 }) // an answer without a key still proves it is reachable
    const only = await probeSources({ fetchFn: fn, circleUrl: 'https://modular-sdk.circle.com/v1', only: ['circle'] })
    expect(only.map((r) => r.id)).toEqual(['circle'])
  })
})

describe('admin routes', () => {
  async function api() {
    const db = await openDb('sqlite://:memory:')
    const deps = {
      chatDb: async () => db,
      markets: async (chainId: number) => ({ chainId, listed: 3 }),
      probe: async () => [{ id: 'coinbase', label: 'Coinbase', ok: true, status: 200, ms: 5, detail: 'fine' }],
      sourceHealth: () => [],
      walletExtras: async () => ({ relayers: [{ network: 'arc-testnet', label: 'Arc Testnet', enabled: true }], circle: { ok: true, status: 401, ms: 9, detail: 'reachable' } }),
      settings: { get: () => ({ updatedAt: 0 }) },
    } as unknown as AdminDeps
    const handle = createAdminApi(deps)
    const call = async (method: string, path: string) => {
      const url = new URL(`http://x${path}`)
      const res = await handle(new Request(url, { method }), url, 'test')
      return res
    }
    return { db, call }
  }

  test('wallets: connection numbers and the relayers come together; markets and the probe answer; unknown paths fall through', async () => {
    const { db, call } = await api()
    const p = parseWalletReport({ connector: 'passkey', action: 'connected', wallet: WALLET_A })
    if (!p.ok) throw new Error('bad')
    recordWalletReport(db, p.event)
    await settle()
    const wallets = (await (await call('GET', '/admin/wallets?hours=24'))!.json()) as { hours: number; wallets: number; relayers: unknown[]; circle: { ok: boolean }; connectors: unknown[] }
    expect(wallets).toMatchObject({ hours: 24, wallets: 1 })
    expect(wallets.relayers).toHaveLength(1)
    expect(wallets.circle.ok).toBe(true)
    expect(wallets.connectors).toHaveLength(1)

    expect(await (await call('GET', '/admin/markets'))!.json()).toMatchObject({ chainId: 5042, listed: 3 })
    expect(await (await call('GET', '/admin/markets?chainId=5042002'))!.json()).toMatchObject({ chainId: 5042002 })
    const probe = (await (await call('POST', '/admin/markets/probe'))!.json()) as { results: { id: string }[] }
    expect(probe.results[0].id).toBe('coinbase')
    // The probe is an admin action and is written to the audit trail.
    await settle()
    const audit = (await db`select detail from agent_events where kind = 'admin'`) as { detail: string }[]
    expect(audit.some((r) => r.detail.includes('coin data probe'))).toBe(true)

    expect(await call('GET', '/admin/nothing-here')).toBeNull()
    expect(await call('POST', '/admin/wallets')).toBeNull() // reading only
  })

  test('the event list can be filtered to wallet events', async () => {
    const { db, call } = await api()
    const p = parseWalletReport({ connector: 'injected', action: 'connected', wallet: WALLET_B })
    if (!p.ok) throw new Error('bad')
    recordWalletReport(db, p.event)
    await settle()
    const page = (await (await call('GET', '/admin/events?kind=wallet'))!.json()) as { total: number; rows: { kind: string; provider: string }[] }
    expect(page.total).toBe(1)
    expect(page.rows[0]).toMatchObject({ kind: 'wallet', provider: 'injected' })
  })
})
