import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { privateKeyToAccount } from 'viem/accounts'
import { blankStrategy } from '../src/trading/agent/strategy'
import { StrategyStore, describeChange } from '../src/trading/agent/strategyStore'
import { syncRetryDelay } from '../src/trading/agent/strategySync'

/**
 * The real backend as a child process with its own database file, and the real browser-side store talking to it through `fetch`:
 * a strategy built on one "device" is found on another, a change of status and its log lines are kept, a retry changes nothing,
 * and another wallet can neither read nor overwrite them.
 */
const PORT = 4400 + Math.floor(Math.random() * 400)
const BASE = `http://127.0.0.1:${PORT}`
const CHAIN = 5042002
const dir = mkdtempSync(path.join(tmpdir(), 'tactora-strategy-'))
let proc: ReturnType<typeof Bun.spawn>

const alice = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')
const bob = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a')

async function waitReady(): Promise<void> {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('backend did not start')
}

beforeAll(async () => {
  proc = Bun.spawn([process.execPath, 'run', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(PORT),
      ADMIN_TOKEN: 'integration-test-admin-token',
      GATEWAY_PROVIDERS: 'none',
      KEEPER_ENABLED: 'false',
      INDEXER_ENABLED: 'false',
      DATABASE_URL: `sqlite://${path.join(dir, 'strategies.db').split(path.sep).join('/')}`,
      REDIS_URL: '',
      TRUSTED_PROXY_HOPS: '0',
      ALLOWED_ORIGINS: '',
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  await waitReady()
}, 40_000)

afterAll(() => {
  proc?.kill()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* the database file may still be open on Windows */
  }
})

async function signIn(account: typeof alice): Promise<string> {
  const c = (await (await fetch(`${BASE}/auth/user/challenge`, { method: 'POST', body: JSON.stringify({ address: account.address }) })).json()) as { message: string; nonce: string }
  const signature = await account.signMessage({ message: c.message })
  const r = await fetch(`${BASE}/auth/user/login`, { method: 'POST', body: JSON.stringify({ address: account.address, nonce: c.nonce, signature }) })
  expect(r.status).toBe(200)
  return ((await r.json()) as { token: string }).token
}
const auth = (t: string) => ({ authorization: `Bearer ${t}` })

/** A browser: its own storage, talking to the backend. */
function device(token: string | null, wallet: string) {
  const mem = new Map<string, string>()
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
  const toBackend = (input: string, init?: RequestInit) => fetch(`${BASE}${input.replace(/^\/api/, '')}`, init)
  const store = new StrategyStore(CHAIN, 'USDC', storage, toBackend)
  return { store, connect: () => store.connect({ wallet: wallet.toLowerCase(), token: () => token }), storage }
}

const until = async (cond: () => boolean | Promise<boolean>, what: string, ms = 6000) => {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await cond()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error(`timed out waiting for ${what}`)
}

const draft = (name: string, at = Date.now()) => ({ ...blankStrategy({ quote: 'USDC', token: 'WETH' }), name, createdAt: at, updatedAt: at })

describe('strategies in the database (integration)', () => {
  test('a strategy and its log reach the database and another device finds them', async () => {
    const token = await signIn(alice)
    const a = device(token, alice.address)
    a.connect()
    const s = draft('Buy the dip')
    a.store.upsert(s)
    a.store.apply(s.id, 'request_activation', { owner: alice.address.toLowerCase() })
    a.store.apply(s.id, 'confirm', { txHashes: ['0x' + 'ab'.repeat(32)] })
    await until(() => a.store.syncState() === 'synced', 'the first device to finish saving')

    // Another browser, nothing stored, same wallet.
    const b = device(token, alice.address)
    b.connect()
    await until(() => b.store.list().length === 1, 'the second device to read the account')
    expect(b.store.list()[0].status).toBe('active')
    expect(b.store.list()[0].name).toBe('Buy the dip')
    const logs = await b.store.loadLogs(s.id, 1, 10)
    expect(logs.source).toBe('account')
    expect(logs.logs.map((l) => l.kind).sort()).toEqual(['activated', 'activation_requested', 'created'])
    expect(logs.total).toBe(3)
  })

  test('the list is paged and filtered by status on the server', async () => {
    const token = await signIn(alice)
    const a = device(token, alice.address)
    a.connect()
    for (let i = 0; i < 14; i++) {
      const s = draft(`Page test ${i}`, Date.now() + i)
      a.store.upsert(s)
      if (i % 2 === 0) a.store.apply(s.id, 'cancel')
    }
    await until(() => a.store.syncState() === 'synced', 'saving')
    const res = await fetch(`${BASE}/strategies?chainId=${CHAIN}&status=cancelled&limit=4&page=2`, { headers: auth(token) })
    const page = (await res.json()) as { items: { status: string }[]; page: number; pages: number; total: number; counts: Record<string, number> }
    expect(page.items.length).toBe(3)
    expect(page.items.every((x) => x.status === 'cancelled')).toBe(true)
    expect(page.page).toBe(2)
    expect(page.pages).toBe(2)
    expect(page.total).toBe(7)
    expect(page.counts.all).toBeGreaterThanOrEqual(15)
  })

  test('sending the same thing again changes nothing, and an older copy never wins', async () => {
    const token = await signIn(alice)
    const s = draft('Idempotent', 1_800_000_000_000)
    const post = (body: unknown) => fetch(`${BASE}/strategies`, { method: 'POST', headers: { ...auth(token), 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<{ results: Record<string, string> }>)
    expect((await post({ chainId: CHAIN, strategies: [s] })).results[s.id]).toBe('saved')
    expect((await post({ chainId: CHAIN, strategies: [s] })).results[s.id]).toBe('unchanged')
    expect((await post({ chainId: CHAIN, strategies: [{ ...s, updatedAt: s.updatedAt - 5000, name: 'Old name' }] })).results[s.id]).toBe('stale')
    const line = { id: 'idem-line-0001', strategyId: s.id, kind: 'note', message: 'once', meta: {} }
    const logPost = () => fetch(`${BASE}/strategies/logs`, { method: 'POST', headers: { ...auth(token), 'content-type': 'application/json' }, body: JSON.stringify({ chainId: CHAIN, logs: [line] }) }).then((r) => r.json() as Promise<{ saved: number }>)
    expect((await logPost()).saved).toBe(1)
    expect((await logPost()).saved).toBe(0)
    const logs = (await (await fetch(`${BASE}/strategies/logs?chainId=${CHAIN}&strategyId=${s.id}`, { headers: auth(token) })).json()) as { total: number }
    expect(logs.total).toBe(1)
  })

  test('another wallet cannot read, overwrite, log to or remove a strategy', async () => {
    const ta = await signIn(alice)
    const tb = await signIn(bob)
    const s = draft('Alice only', 1_800_000_001_000)
    await fetch(`${BASE}/strategies`, { method: 'POST', headers: { ...auth(ta), 'content-type': 'application/json' }, body: JSON.stringify({ chainId: CHAIN, strategies: [s] }) })
    const list = (await (await fetch(`${BASE}/strategies?chainId=${CHAIN}&limit=50`, { headers: auth(tb) })).json()) as { items: { id: string }[] }
    expect(list.items.some((x) => x.id === s.id)).toBe(false)
    const put = await fetch(`${BASE}/strategies/${s.id}`, { method: 'PUT', headers: { ...auth(tb), 'content-type': 'application/json' }, body: JSON.stringify({ chainId: CHAIN, strategy: { ...s, name: 'Hijacked', updatedAt: s.updatedAt + 1 } }) })
    expect(put.status).toBe(403)
    const logRes = await fetch(`${BASE}/strategies/logs`, { method: 'POST', headers: { ...auth(tb), 'content-type': 'application/json' }, body: JSON.stringify({ chainId: CHAIN, logs: [{ strategyId: s.id, kind: 'note', message: 'x' }] }) })
    expect(((await logRes.json()) as { refused: number }).refused).toBe(1)
    expect((await fetch(`${BASE}/strategies/${s.id}`, { method: 'DELETE', headers: auth(tb) })).status).toBe(404)
    // A strategy that names another wallet as owner is refused outright.
    const forged = await fetch(`${BASE}/strategies`, { method: 'POST', headers: { ...auth(tb), 'content-type': 'application/json' }, body: JSON.stringify({ chainId: CHAIN, strategies: [{ ...draft('Forged'), owner: alice.address }] }) })
    expect(forged.status).toBe(400)
  })

  test('without a sign-in nothing is readable or writable', async () => {
    expect((await fetch(`${BASE}/strategies?chainId=${CHAIN}`)).status).toBe(401)
    expect((await fetch(`${BASE}/strategies`, { method: 'POST', body: '{}' })).status).toBe(401)
    expect((await fetch(`${BASE}/strategies/logs?chainId=${CHAIN}`, { headers: auth('not-a-token') })).status).toBe(401)
  })

  test('a deleted strategy leaves the other device too, and its log stays in the database', async () => {
    const token = await signIn(alice)
    const a = device(token, alice.address)
    a.connect()
    const s = draft('Delete me', Date.now())
    a.store.upsert(s)
    a.store.apply(s.id, 'cancel')
    await until(() => a.store.syncState() === 'synced', 'saving')
    const b = device(token, alice.address)
    b.connect()
    await until(() => b.store.get(s.id) !== undefined, 'the second device to load it')
    expect(a.store.remove(s.id)).toBe(true)
    await until(async () => ((await (await fetch(`${BASE}/strategies?chainId=${CHAIN}&limit=50`, { headers: auth(token) })).json()) as { items: { id: string }[] }).items.every((x) => x.id !== s.id), 'the removal to reach the database')
    const c = device(token, alice.address)
    c.connect()
    await until(() => c.store.syncState() === 'synced', 'the third device to read the account')
    expect(c.store.get(s.id)).toBeUndefined()
    const logs = (await (await fetch(`${BASE}/strategies/logs?chainId=${CHAIN}&strategyId=${s.id}`, { headers: auth(token) })).json()) as { total: number }
    expect(logs.total).toBeGreaterThan(0)
  })

  test('while offline the store keeps working and sends everything once the backend answers', async () => {
    const token = await signIn(alice)
    let up = false
    const mem = new Map<string, string>()
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) }
    const store = new StrategyStore(CHAIN, 'USDC', storage, (input, init) => (up ? fetch(`${BASE}${input.replace(/^\/api/, '')}`, init) : Promise.reject(new Error('Failed to fetch'))))
    store.connect({ wallet: alice.address.toLowerCase(), token: () => token })
    const s = draft('Written offline', Date.now())
    store.upsert(s)
    await until(() => store.syncState() === 'offline', 'the store to notice it is offline')
    expect(store.get(s.id)?.name).toBe('Written offline')
    up = true
    await until(() => store.syncState() === 'synced', 'the store to catch up', 12_000)
    const list = (await (await fetch(`${BASE}/strategies?chainId=${CHAIN}&limit=50`, { headers: auth(token) })).json()) as { items: { id: string }[] }
    expect(list.items.some((x) => x.id === s.id)).toBe(true)
  })
})

describe('what a change writes to the log', () => {
  const base = draft('Log test', 1000)
  test('a first save, then each step of the life cycle, in plain words', () => {
    expect(describeChange(undefined, base)?.kind).toBe('created')
    expect(describeChange(base, { ...base, status: 'pending', updatedAt: 2000 })?.kind).toBe('activation_requested')
    expect(describeChange({ ...base, status: 'pending' }, { ...base, status: 'active', updatedAt: 3000 })?.kind).toBe('activated')
    expect(describeChange({ ...base, status: 'active' }, { ...base, status: 'paused', pausedAs: 'dca', updatedAt: 4000 })?.kind).toBe('paused')
    expect(describeChange({ ...base, status: 'paused' }, { ...base, status: 'active', updatedAt: 5000 })?.kind).toBe('resumed')
    expect(describeChange({ ...base, status: 'pending' }, { ...base, status: 'draft', updatedAt: 6000, lastError: 'It failed.' })?.kind).toBe('activation_failed')
    expect(describeChange({ ...base, status: 'active' }, { ...base, status: 'cancelled', updatedAt: 7000 })?.kind).toBe('cancelled')
    expect(describeChange({ ...base, status: 'active' }, { ...base, status: 'completed', updatedAt: 8000 })?.kind).toBe('completed')
  })
  test('finding its orders on chain is logged, a plain edit is not', () => {
    const next = { ...base, status: 'active' as const, linked: { orders: ['7'], dcas: [] }, updatedAt: 2000 }
    expect(describeChange({ ...base, status: 'active' }, next)?.message).toMatch(/order #7/)
    expect(describeChange(base, { ...base, name: 'Renamed', updatedAt: 2000 })).toBeNull()
  })
  test('the same step has the same key, so a repeat is stored once', () => {
    const a = describeChange(base, { ...base, status: 'pending', updatedAt: 2000 })
    const b = describeChange(base, { ...base, status: 'pending', updatedAt: 2000 })
    expect(a?.key).toBe(b?.key)
  })
  test('the pause after a failed sync grows and is capped', () => {
    expect(syncRetryDelay(1, () => 0)).toBe(2000)
    expect(syncRetryDelay(3, () => 0)).toBe(8000)
    expect(syncRetryDelay(40, () => 0)).toBe(120_000)
  })
})
