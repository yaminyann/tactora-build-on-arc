import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { privateKeyToAccount } from 'viem/accounts'

/**
 * The real backend as a child process, with stand-ins for the language model and the speech service, checked through the admin routes
 * an operator's panel uses: access control, the overview, the event log (model calls with tokens, voice clips, admin actions), chat
 * statistics that show counts but never text, the server log (paged, filtered, live), the voice switch, the self-test and the cache reset.
 */
setDefaultTimeout(60_000)
const TOKEN = 'admin-test-token'
const dir = mkdtempSync(path.join(tmpdir(), 'tactora-admin-'))
const alice = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')

let sttCalls = 0
const stub: Server = createServer((req, res) => {
  const parts: Buffer[] = []
  req.on('data', (c: Buffer) => parts.push(c))
  req.on('end', () => {
    const raw = Buffer.concat(parts).toString('latin1')
    if (req.url?.includes('/audio/transcriptions')) {
      sttCalls += 1
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ text: '', language: 'english', segments: [] }))
      return
    }
    const wantsStream = raw.includes('"stream":true')
    const answer = JSON.stringify({ reply: 'Hello from the stand-in.', command: null })
    if (!wantsStream) {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ choices: [{ message: { content: answer } }], usage: { prompt_tokens: 1000, completion_tokens: 20 } }))
      return
    }
    res.setHeader('content-type', 'text/event-stream')
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(0, 20) } }] })}\n\n`)
    setTimeout(() => {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer.slice(20) } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 20 } })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
    }, 60)
  })
})

let proc: ReturnType<typeof Bun.spawn>
let BASE = ''
const auth = { authorization: `Bearer ${TOKEN}` }
const get = async (p: string, h: Record<string, string> = auth) => fetch(`${BASE}${p}`, { headers: h })
const getJson = async <T = Record<string, unknown>>(p: string) => (await (await get(p)).json()) as T
const send = (method: string, p: string, body?: unknown) => fetch(`${BASE}${p}`, { method, headers: { ...auth, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })

beforeAll(async () => {
  await new Promise<void>((r) => stub.listen(0, '127.0.0.1', r))
  const modelPort = (stub.address() as { port: number }).port
  const port = 5100 + Math.floor(Math.random() * 300)
  BASE = `http://127.0.0.1:${port}`
  proc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(port),
      ADMIN_TOKEN: TOKEN,
      GATEWAY_PROVIDERS: 'none',
      KEEPER_ENABLED: 'false',
      INDEXER_ENABLED: 'false',
      REDIS_URL: '',
      TRUSTED_PROXY_HOPS: '0',
      ALLOWED_ORIGINS: '',
      RATE_LIMIT_SCALE: '100',
      DATA_DIR: dir,
      DATABASE_URL: `sqlite://${path.join(dir, 'admin.db').split(path.sep).join('/')}`,
      AGENT_LLM_URL: `http://127.0.0.1:${modelPort}`,
      AGENT_LLM_MODEL: 'stand-in',
      GROQ_API_KEY: 'fake-key-for-tests',
      AGENT_STT_URL: `http://127.0.0.1:${modelPort}/v1/audio/transcriptions`,
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('backend did not start')
})
afterAll(() => {
  proc?.kill()
  stub.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* the database file may still be open on Windows */
  }
})

const ask = async (text: string, stream: boolean, wallet?: string) => {
  const res = await fetch(`${BASE}/agent-chat`, { method: 'POST', headers: { 'content-type': 'application/json', ...(stream ? { accept: 'text/event-stream' } : {}), ...(wallet ? { authorization: `Bearer ${wallet}` } : {}) }, body: JSON.stringify({ text, tokens: ['tBTC'], quote: 'USDC', language: 'banglish' }) })
  await res.text()
  return res.status
}
const settle = () => new Promise((r) => setTimeout(r, 400))

async function signIn(): Promise<string> {
  const c = (await (await fetch(`${BASE}/auth/user/challenge`, { method: 'POST', body: JSON.stringify({ address: alice.address }) })).json()) as { message: string; nonce: string }
  const signature = await alice.signMessage({ message: c.message })
  return ((await (await fetch(`${BASE}/auth/user/login`, { method: 'POST', body: JSON.stringify({ address: alice.address, nonce: c.nonce, signature }) })).json()) as { token: string }).token
}

describe('access', () => {
  test('every admin route refuses a visitor and accepts the operator', async () => {
    for (const p of ['/admin/overview', '/admin/logs', '/admin/events', '/admin/chat/threads', '/admin/voice', '/admin/agent-llm/catalog?provider=openai']) {
      expect((await get(p, {})).status, p).toBe(403)
      expect((await get(p, { authorization: 'Bearer wrong' })).status, p).toBe(403)
      expect((await get(p)).status, p).toBe(200)
    }
    // One wallet's page and the user list: admin only, input checked, and a clear answer when there is no indexer.
    const who = alice.address
    expect((await get(`/admin/user?address=${who}`, {})).status).toBe(403)
    expect((await get('/admin/user?address=nope')).status).toBe(400)
    expect((await get(`/admin/user?address=${who}`)).status).toBe(503)
    expect((await get('/admin/platform/users', {})).status).toBe(403)
    expect((await fetch(`${BASE}/admin/selftest`, { method: 'POST' })).status).toBe(403)
    expect((await fetch(`${BASE}/admin/cache/clear`, { method: 'POST' })).status).toBe(403)
  })
})

describe('model calls are logged with their cost facts, never their text', () => {
  test('a streamed and a plain call each leave one event with model, time, language and tokens', async () => {
    const token = await signIn()
    expect(await ask('amar balance koto ache, secret-words-12345', true, token)).toBe(200)
    expect(await ask('another private question 98765', false)).toBe(200)
    await settle()
    const ev = await getJson<{ rows: Record<string, unknown>[]; total: number }>('/admin/events?kind=chat')
    expect(ev.total).toBe(2)
    const streamed = ev.rows.find((r) => r.stream === true)!
    const plain = ev.rows.find((r) => r.stream === false)!
    expect(streamed).toMatchObject({ ok: true, provider: 'custom', model: 'stand-in', lang: 'banglish', tokensIn: 1000, tokensOut: 20, wallet: alice.address.toLowerCase() })
    expect(plain).toMatchObject({ ok: true, wallet: null, tokensIn: 1000 })
    expect(typeof streamed.ms).toBe('number')
    const everything = JSON.stringify(await getJson('/admin/events?limit=100')) + JSON.stringify(await getJson('/admin/events/stats'))
    expect(everything).not.toContain('secret-words')
    expect(everything).not.toContain('private question')
    expect(everything).not.toContain('Hello from the stand-in')
  })

  test('statistics add up per model, with tokens', async () => {
    const s = await getJson<{ models: { model: string; calls: number; tokensIn: number; tokensOut: number }[]; byKind: Record<string, { total: number }>; wallets: number }>('/admin/events/stats?hours=24')
    expect(s.byKind.chat.total).toBe(2)
    expect(s.models.find((m) => m.model === 'stand-in')).toMatchObject({ calls: 2, tokensIn: 2000, tokensOut: 40 })
    expect(s.wallets).toBe(1)
  })

  test('the live usage counters also carry time and tokens', async () => {
    const o = await getJson<{ llm: { usage: { rows: { model: string; calls: number; tokensIn: number; avgMs: number | null }[] } } }>('/admin/overview')
    expect(o.llm.usage.rows.find((r) => r.model === 'stand-in')).toMatchObject({ calls: 2, tokensIn: 2000 })
  })
})

describe('overview', () => {
  test('says whether the system works, with the facts behind it', async () => {
    const o = await getJson<{ uptimeSeconds: number; health: { ok: boolean; problems: unknown[] }; runtime: { rssMb: number }; llm: { primary: unknown; gate: unknown }; voice: unknown; chat: unknown; streams: { active: number }; logs: { size: number } }>('/admin/overview')
    expect(typeof o.uptimeSeconds).toBe('number')
    expect(o.health).toHaveProperty('ok')
    expect(Array.isArray(o.health.problems)).toBe(true)
    expect(o.runtime.rssMb).toBeGreaterThan(10)
    expect(o.llm).toMatchObject({ enabled: true, mode: 'single', gate: { running: 0, queued: 0, max: 16 } })
    expect(o.llm.primary).toEqual({ provider: 'custom', model: 'stand-in' })
    expect(o.voice).toMatchObject({ enabled: true, keyPresent: true, provider: 'groq' })
    expect(o.chat).toMatchObject({ messages: 0, wallets: 0 })
    expect(o.streams.active).toBe(0)
    expect(o.logs.size).toBeGreaterThan(0)
  })
})

describe('chat statistics: counts, never content', () => {
  test('messages, wallets, voice messages and a paged thread list', async () => {
    const token = await signIn()
    const messages = [
      { role: 'user', content: 'a private message one', metadata: {} },
      { role: 'agent', content: 'a private reply', metadata: {} },
      { role: 'user', content: 'spoken words', metadata: { voice: true } },
    ]
    const saved = await fetch(`${BASE}/chat`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ messages }) })
    expect(saved.status).toBe(201)
    await new Promise((r) => setTimeout(r, 11_000)) // the statistics are cached for 10 seconds
    const stats = await getJson<{ messages: number; wallets: number; today: number; voice: number }>('/admin/chat/stats')
    expect(stats).toMatchObject({ messages: 3, wallets: 1, today: 3, voice: 1 })
    const threads = await getJson<{ rows: { wallet: string; messages: number; voice: number; firstAt: number; lastAt: number }[]; total: number; pages: number; page: number }>('/admin/chat/threads?limit=20')
    expect(threads).toMatchObject({ total: 1, pages: 1, page: 1 })
    expect(threads.rows[0]).toMatchObject({ wallet: alice.address.toLowerCase(), messages: 3, voice: 1 })
    const raw = JSON.stringify(threads)
    expect(raw).not.toContain('private')
    expect(raw).not.toContain('spoken words')
    expect((await getJson<{ total: number }>('/admin/chat/threads?q=zzzz')).total).toBe(0)
    expect((await getJson<{ total: number }>(`/admin/chat/threads?q=${alice.address.slice(2, 8)}`)).total).toBe(1)
  })
})

describe('server log', () => {
  test('the start-up lines are there, with level, source, paging and filters', async () => {
    const l = await getJson<{ rows: { level: string; source: string; message: string; id: number }[]; total: number; page: number; pages: number; sources: string[]; counts: Record<string, number> }>('/admin/logs?limit=5&page=1')
    expect(l.rows.length).toBeLessThanOrEqual(5)
    expect(l.total).toBeGreaterThan(0)
    expect(l.sources).toContain('api')
    const all = await getJson<{ rows: { message: string }[]; total: number }>('/admin/logs?limit=200&q=listening')
    expect(all.rows.some((r) => r.message.includes('listening on'))).toBe(true)
    expect((await getJson<{ total: number }>('/admin/logs?level=error&q=definitely-not-a-line')).total).toBe(0)
    expect((await getJson<{ page: number }>('/admin/logs?page=9999')).page).toBeGreaterThanOrEqual(1)
  })

  test('the live view sends the recent lines first and stays open', async () => {
    const ctl = new AbortController()
    const res = await fetch(`${BASE}/admin/logs/stream?after=0`, { headers: auth, signal: ctl.signal })
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const reader = res.body!.getReader()
    let text = ''
    const dec = new TextDecoder()
    for (let i = 0; i < 5 && !text.includes('event: log'); i++) text += dec.decode((await reader.read()).value)
    ctl.abort()
    expect(text).toContain('event: log')
    expect(text).toMatch(/"message":"/)
    // Opening a stream without the token is refused.
    expect((await get('/admin/logs/stream', {})).status).toBe(403)
  })
})

describe('voice switch', () => {
  test('an operator can turn voice off and on; the clip endpoint and health follow; each change is on the audit log', async () => {
    const before = await getJson<{ enabled: boolean; keyPresent: boolean; switchedOn: boolean }>('/admin/voice')
    expect(before).toMatchObject({ enabled: true, keyPresent: true, switchedOn: true })
    const clip = new Uint8Array(4000)
    const post = () => fetch(`${BASE}/agent/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm' }, body: clip })
    expect((await post()).status).toBe(200)

    expect((await send('PUT', '/admin/voice', { enabled: false })).status).toBe(200)
    expect((await post()).status).toBe(503)
    const health = (await (await fetch(`${BASE}/health`)).json()) as { agentVoice: { enabled: boolean } }
    expect(health.agentVoice.enabled).toBe(false)
    expect(await getJson('/admin/voice')).toMatchObject({ enabled: false, keyPresent: true, switchedOn: false })
    expect((await send('POST', '/admin/voice/test')).status).toBe(409)

    expect((await send('PUT', '/admin/voice', { enabled: true })).status).toBe(200)
    expect((await post()).status).toBe(200)
    expect((await send('PUT', '/admin/voice', { enabled: 'yes' })).status).toBe(400)
    const test = (await (await send('POST', '/admin/voice/test')).json()) as { ok: boolean; ms: number }
    expect(test.ok).toBe(true)
    expect(sttCalls).toBeGreaterThanOrEqual(3)

    await settle()
    const audit = await getJson<{ rows: { detail: string }[] }>('/admin/events?kind=admin')
    const lines = audit.rows.map((r) => r.detail)
    expect(lines.some((d) => d.includes('voice input switched off'))).toBe(true)
    expect(lines.some((d) => d.includes('voice input switched on'))).toBe(true)
    expect(lines.every((d) => d.startsWith('operator token'))).toBe(true)
    const voiceEvents = await getJson<{ rows: { kind: string; ok: boolean }[] }>('/admin/events?kind=voice')
    expect(voiceEvents.rows.length).toBeGreaterThanOrEqual(2)
  })
})

describe('model controls', () => {
  test('a model test is streamed: first word time, total time, tokens, and a line in the event log', async () => {
    const r = (await (await send('POST', '/admin/agent-llm/test', { provider: 'custom', model: 'stand-in' })).json()) as { ok: boolean; ms: number; firstWordMs: number | null; tokensIn: number | null; tokensOut: number | null; command: string | null }
    expect(r).toMatchObject({ ok: true, tokensIn: 1000, tokensOut: 20, command: null })
    expect(typeof r.firstWordMs).toBe('number')
    expect(r.ms).toBeGreaterThan(0)
    expect((await send('POST', '/admin/agent-llm/test', { provider: 'nope', model: 'x' })).status).toBe(400)
    await settle()
    const t = await getJson<{ rows: { ok: boolean; model: string }[] }>('/admin/events?kind=test')
    expect(t.rows.some((e) => e.model === 'stand-in' && e.ok)).toBe(true)
  })

  test('changing the chat model is recorded; other providers answer with their presets', async () => {
    const next = { enabled: true, primary: { provider: 'custom', model: 'stand-in' }, fallback: null }
    expect((await send('PUT', '/admin/agent-llm', next)).status).toBe(200)
    const cat = await getJson<{ kind: string; presets: { id: string; cost: string }[] }>('/admin/agent-llm/catalog?provider=openai')
    expect(cat.kind).toBe('presets')
    expect(cat.presets.length).toBeGreaterThan(0)
    expect(cat.presets[0]).toHaveProperty('cost')
    await settle()
    const audit = await getJson<{ rows: { detail: string }[] }>('/admin/events?kind=admin&limit=50')
    expect(audit.rows.some((r) => r.detail.includes('chat model on') && r.detail.includes('custom/stand-in'))).toBe(true)
  })
})

describe('self-test and controls', () => {
  test('the self-test runs real checks and names the ones that failed', async () => {
    const r = (await (await send('POST', '/admin/selftest')).json()) as { ok: boolean; checks: { id: string; ok: boolean; skipped: boolean; ms: number; detail: string }[] }
    const by = Object.fromEntries(r.checks.map((c) => [c.id, c]))
    expect(by.database).toMatchObject({ ok: true, skipped: false })
    expect(by.model).toMatchObject({ ok: true, skipped: false })
    expect(by.model.detail).toContain('custom/stand-in')
    expect(by.voice).toMatchObject({ ok: true, skipped: false })
    expect(by.redis.skipped).toBe(true)
    // Whatever else was checked (the chain connection needs the internet) is reported either way, never hidden.
    for (const c of r.checks) expect(typeof c.detail).toBe('string')
    await settle()
    const t = await getJson<{ rows: { detail: string }[] }>('/admin/events?kind=test&limit=50')
    expect(t.rows.some((e) => e.detail.startsWith('self-test'))).toBe(true)
  })

  test('clearing the caches works and is logged', async () => {
    const r = (await (await send('POST', '/admin/cache/clear')).json()) as { ok: boolean; cleared: number }
    expect(r.ok).toBe(true)
    expect(r.cleared).toBeGreaterThanOrEqual(0)
    await settle()
    const audit = await getJson<{ rows: { detail: string }[] }>('/admin/events?kind=admin&limit=50')
    expect(audit.rows.some((e) => e.detail.includes('cleared'))).toBe(true)
  })
})
