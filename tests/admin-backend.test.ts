import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { LogBuffer, captureConsole, scrub } from '../server/admin-log'
import { openDb, type Db } from '../server/indexer/db'
import { eventStats, pruneEvents, queryEvents, recordEvent, RETENTION_MS } from '../server/agent-events'
import { costOfTokens, parseCatalog, queryCatalog, suggest } from '../server/openrouter-catalog'
import { findProblems, silentWav } from '../server/admin-api'
import { SettingsStore } from '../server/admin-settings'

describe('server log buffer', () => {
  test('keeps the last N lines, newest first when read, with level and source', () => {
    const b = new LogBuffer(5)
    for (let i = 1; i <= 8; i++) b.push(i % 4 === 0 ? 'error' : i % 2 === 0 ? 'warn' : 'info', `[keeper@arc] line ${i}`, 1000 + i)
    expect(b.size).toBe(5)
    const page = b.query({ limit: 50 })
    expect(page.rows.map((r) => r.message)).toEqual(['line 8', 'line 7', 'line 6', 'line 5', 'line 4'])
    expect(page.rows[0]).toMatchObject({ level: 'error', source: 'keeper@arc' })
    expect(b.sources()).toEqual(['keeper@arc'])
  })

  test('filters by level (and worse), source and text, and pages on the server', () => {
    const b = new LogBuffer(500)
    for (let i = 0; i < 120; i++) b.push(i % 10 === 0 ? 'error' : 'info', `[${i % 2 ? 'indexer' : 'api'}] event ${i}`)
    expect(b.query({ level: 'error' }).total).toBe(12)
    expect(b.query({ source: 'indexer' }).total).toBe(60)
    expect(b.query({ q: 'EVENT 11' }).total).toBe(11) // 11, 110 to 119
    const p3 = b.query({ page: 3, limit: 50 })
    expect(p3.pages).toBe(3)
    expect(p3.rows).toHaveLength(20)
    expect(b.query({ page: 99, limit: 50 }).page).toBe(3)
    expect(b.query({ limit: 9999 }).limit).toBe(200)
  })

  test('a viewer that reconnects gets only what came after the last line it saw', () => {
    const b = new LogBuffer(50)
    const seen = [b.push('info', 'a'), b.push('info', 'b'), b.push('info', 'c')]
    expect(b.since(seen[0].id).map((e) => e.message)).toEqual(['b', 'c'])
    const live: string[] = []
    const off = b.subscribe((e) => live.push(e.message))
    b.push('info', 'd')
    off()
    b.push('info', 'e')
    expect(live).toEqual(['d'])
  })

  test('keys, tokens and secrets never reach the buffer', () => {
    expect(scrub('using sk-abcdefghijklmnop1234 now')).not.toContain('abcdefghijklmnop')
    expect(scrub('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig')).toContain('Bearer [token]')
    expect(scrub('GEMINI AIzaSyA1234567890abcdefghijklmnop')).not.toContain('AIzaSyA1234')
    expect(scrub('api_key=abcd1234efgh5678ijkl')).toContain('[hidden]')
    expect(scrub('private key: 0x' + 'ab'.repeat(32))).toContain('[hidden]')
    // Ordinary public values are kept: a transaction hash is not a secret.
    expect(scrub('tx 0x' + 'cd'.repeat(32))).toContain('cd'.repeat(32))
    const b = new LogBuffer(10)
    b.push('error', '[api] failed with Bearer abcdefghijklmnopqrstuv')
    expect(b.query().rows[0].message).not.toContain('abcdefghijklmnopqrstuv')
  })

  test('console output is copied in, and still printed', () => {
    const printed: string[] = []
    const fake = { log: (...a: unknown[]) => void printed.push(a.join(' ')), info: (...a: unknown[]) => void printed.push(a.join(' ')), warn: (...a: unknown[]) => void printed.push(a.join(' ')), error: (...a: unknown[]) => void printed.push(a.join(' ')) } as Pick<Console, 'log' | 'info' | 'warn' | 'error'>
    const b = new LogBuffer(10)
    captureConsole(fake, b)
    fake.log('[indexer@arc] synced 12 blocks')
    fake.error(new Error('boom'))
    expect(printed).toEqual(['[indexer@arc] synced 12 blocks', 'Error: boom'])
    expect(b.query().rows.map((r) => [r.level, r.source, r.message])).toEqual([
      ['error', 'api', 'boom'],
      ['info', 'indexer@arc', 'synced 12 blocks'],
    ])
  })
})

/** Set PG_TEST_URL=postgres://... to run the event log tests on Postgres. */
const PG = process.env.PG_TEST_URL
let shared: Db | null = null
async function freshDb(): Promise<Db> {
  const db = PG ? (shared ??= await openDb(PG)) : await openDb('sqlite://:memory:')
  if (PG) await db`delete from agent_events`
  return db
}
const settle = () => new Promise((r) => setTimeout(r, 80))
const W1 = '0x00000000000000000000000000000000000a11ce'
const W2 = '0x0000000000000000000000000000000000000b0b'

describe('event log (database)', () => {
  test('saves what happened, never anything typed, and pages newest first', async () => {
    const db = await freshDb()
    for (let i = 0; i < 25; i++) recordEvent(db, { kind: 'chat', ok: i % 5 !== 0, ms: 100 + i, provider: 'openrouter', model: 'm1', stream: true, lang: 'en', wallet: i % 2 ? W1 : W2, tokensIn: 1000, tokensOut: 100, at: 1_000_000 + i, detail: i % 5 === 0 ? 'timeout' : null })
    await settle()
    const p1 = await queryEvents(db, { limit: 10 })
    expect(p1.total).toBe(25)
    expect(p1.pages).toBe(3)
    expect(p1.rows[0].at).toBe(1_000_024)
    expect(p1.rows[0]).toMatchObject({ kind: 'chat', stream: true, provider: 'openrouter', model: 'm1', tokensIn: 1000 })
    expect((await queryEvents(db, { page: 3, limit: 10 })).rows).toHaveLength(5)
    expect((await queryEvents(db, { page: 99, limit: 10 })).page).toBe(3)
    // The columns hold no text field for a message or a reply.
    const cols = Object.keys(p1.rows[0])
    expect(cols).not.toContain('text')
    expect(cols).not.toContain('content')
  })

  test('filters: failures only, one kind, part of a wallet', async () => {
    const db = await freshDb()
    recordEvent(db, { kind: 'chat', ok: true, wallet: W1, at: 1 })
    recordEvent(db, { kind: 'chat', ok: false, wallet: W1, at: 2, detail: 'busy' })
    recordEvent(db, { kind: 'voice', ok: true, wallet: W2, at: 3 })
    recordEvent(db, { kind: 'admin', ok: true, at: 4, detail: '0x1234..abcd: voice input switched off' })
    await settle()
    expect((await queryEvents(db, { ok: false })).total).toBe(1)
    expect((await queryEvents(db, { kind: 'voice' })).total).toBe(1)
    expect((await queryEvents(db, { wallet: 'a11c' })).total).toBe(2)
    expect((await queryEvents(db, { wallet: 'b0b' })).total).toBe(1)
    // Anything typed into the filter is reduced to hex characters and bound as a value: an injection attempt cannot change the query, and the table is still there.
    await queryEvents(db, { wallet: "'; drop table agent_events; --" })
    expect((await queryEvents(db, {})).total).toBe(4)
  })

  test('an event with a bad wallet value is saved without it, and control characters are removed', async () => {
    const db = await freshDb()
    recordEvent(db, { kind: 'error', ok: false, wallet: 'not-a-wallet', detail: 'line one\nline two\u0007', at: 5 })
    await settle()
    const [row] = (await queryEvents(db, {})).rows
    expect(row.wallet).toBeNull()
    expect(row.detail).toBe('line one line two ')
  })

  test('totals per kind and per model, tokens added up', async () => {
    const db = await freshDb()
    const now = Date.now()
    recordEvent(db, { kind: 'chat', ok: true, ms: 200, provider: 'openrouter', model: 'a', tokensIn: 1000, tokensOut: 100, wallet: W1, at: now })
    recordEvent(db, { kind: 'chat', ok: true, ms: 400, provider: 'openrouter', model: 'a', tokensIn: 2000, tokensOut: 300, wallet: W2, at: now })
    recordEvent(db, { kind: 'chat', ok: false, ms: 900, provider: 'openrouter', model: 'b', wallet: W1, at: now })
    recordEvent(db, { kind: 'voice', ok: true, ms: 500, provider: 'groq', model: 'w', at: now })
    recordEvent(db, { kind: 'chat', ok: true, ms: 1, provider: 'openrouter', model: 'old', at: now - 10 * 3_600_000 })
    await settle()
    const s = await eventStats(db, now - 3_600_000)
    expect(s.byKind.chat).toEqual({ total: 3, failed: 1, avgMs: 500 })
    expect(s.byKind.voice.total).toBe(1)
    expect(s.models.find((m) => m.model === 'a')).toMatchObject({ calls: 2, failures: 0, avgMs: 300, tokensIn: 3000, tokensOut: 400 })
    expect(s.models.find((m) => m.model === 'b')).toMatchObject({ calls: 1, failures: 1 })
    expect(s.models.some((m) => m.model === 'old')).toBe(false)
    expect(s.wallets).toBe(2)
  })

  test('rows older than the retention window are deleted, newer ones stay', async () => {
    const db = await freshDb()
    const now = Date.now()
    recordEvent(db, { kind: 'chat', ok: true, at: now - RETENTION_MS - 1000 })
    recordEvent(db, { kind: 'chat', ok: true, at: now - 1000 })
    await settle()
    expect(await pruneEvents(db, now)).toBe(1)
    expect((await queryEvents(db, {})).total).toBe(1)
  })

  test('recording with no database is a quiet no-op', () => {
    expect(() => recordEvent(null, { kind: 'chat', ok: true })).not.toThrow()
  })
})

const raw = (over: Record<string, unknown>) => ({ id: 'x/y', name: 'X Y', context_length: 32_000, pricing: { prompt: '0.0000001', completion: '0.0000004' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] }, supported_parameters: ['response_format', 'temperature'], ...over })

describe('OpenRouter catalog', () => {
  const models = parseCatalog({
    data: [
      raw({ id: 'google/gemma-4-31b-it:free', name: 'Gemma 4 31B', context_length: 131_072, pricing: { prompt: '0', completion: '0' }, supported_parameters: ['response_format'] }),
      raw({ id: 'openai/gpt-4o-mini', name: 'GPT-4o mini', context_length: 128_000, pricing: { prompt: '0.00000015', completion: '0.0000006' }, supported_parameters: ['structured_outputs', 'response_format'] }),
      raw({ id: 'mistralai/mistral-nemo', name: 'Mistral Nemo', pricing: { prompt: '0.00000003', completion: '0.00000007' }, supported_parameters: ['temperature'] }),
      raw({ id: 'deepseek/deepseek-r1', name: 'R1', pricing: { prompt: '0.0000005', completion: '0.000002' }, supported_parameters: ['reasoning', 'response_format'] }),
      raw({ id: 'vendor/preview-model-preview', name: 'Preview', pricing: { prompt: '0.00000001', completion: '0.00000001' } }),
      raw({ id: 'vendor/small-context', name: 'Tiny', context_length: 4_000, pricing: { prompt: '0.00000001', completion: '0.00000001' } }),
      raw({ id: 'vendor/image-gen', name: 'Image', architecture: { input_modalities: ['text'], output_modalities: ['image'] } }),
      raw({ id: 'bad id with spaces', name: 'Bad' }),
      raw({ id: 'vendor/no-price', pricing: { prompt: '-1', completion: 'x' } }),
      null,
    ],
  })

  test('only readable text models with a price are kept; prices become dollars per million and per 1,000 messages', () => {
    expect(models.map((m) => m.id)).toEqual(['google/gemma-4-31b-it:free', 'openai/gpt-4o-mini', 'mistralai/mistral-nemo', 'deepseek/deepseek-r1', 'vendor/preview-model-preview', 'vendor/small-context'])
    const mini = models.find((m) => m.id === 'openai/gpt-4o-mini')!
    expect(mini).toMatchObject({ inPerM: 0.15, outPerM: 0.6, free: false, json: true, reasoning: false })
    // 1,200 tokens in at $0.15/M plus 150 out at $0.60/M is $0.00027 a message, so $0.27 for 1,000.
    expect(mini.per1000).toBeCloseTo(0.27, 4)
    expect(models.find((m) => m.id.endsWith(':free'))).toMatchObject({ free: true, per1000: 0 })
    expect(models.find((m) => m.id === 'deepseek/deepseek-r1')!.reasoning).toBe(true)
    expect(parseCatalog(null)).toEqual([])
    expect(parseCatalog({ data: 'no' })).toEqual([])
  })

  test('suggestions: free ones first, then the cheapest paid ones that list JSON output; never reasoning, preview or tiny-context models', () => {
    const s = suggest(models, 4)
    const ids = s.map((x) => x.model.id)
    expect(ids[0]).toBe('google/gemma-4-31b-it:free')
    expect(ids).toContain('openai/gpt-4o-mini')
    expect(ids).not.toContain('deepseek/deepseek-r1')
    expect(ids).not.toContain('vendor/preview-model-preview')
    expect(ids).not.toContain('vendor/small-context')
    expect(s[0].reasons[0]).toContain('Free')
    expect(s.find((x) => x.model.id === 'openai/gpt-4o-mini')!.reasons.join(' ')).toMatch(/per 1,000 messages/)
    // A model that does not list JSON output is not picked as a paid suggestion.
    expect(ids).not.toContain('mistralai/mistral-nemo')
  })

  test('search, filters, sort and pages happen on the server', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ ...models[1], id: `v/m${String(i).padStart(2, '0')}`, name: `Model ${i}`, per1000: 40 - i, context: 1000 * i }))
    const p1 = queryCatalog(many, { limit: 15 })
    expect(p1.total).toBe(40)
    expect(p1.pages).toBe(3)
    expect(p1.rows[0].per1000).toBe(1) // cheapest first
    expect(queryCatalog(many, { limit: 15, page: 3 }).rows).toHaveLength(10)
    expect(queryCatalog(many, { q: 'm07' }).rows.map((m) => m.id)).toEqual(['v/m07'])
    expect(queryCatalog(many, { sort: 'context', limit: 3 }).rows.map((m) => m.context)).toEqual([39000, 38000, 37000])
    expect(queryCatalog(models, { onlyFree: true }).total).toBe(1)
    expect(queryCatalog(models, { noReasoning: true }).rows.some((m) => m.reasoning)).toBe(false)
    expect(queryCatalog(models, { onlyJson: true }).rows.every((m) => m.json)).toBe(true)
    expect(queryCatalog(many, { page: 99, limit: 15 }).page).toBe(3)
  })

  test('the cost of a day of calls comes from the tokens used and the listed price, or is unknown', () => {
    expect(costOfTokens(1_000_000, 100_000, { inPerM: 0.15, outPerM: 0.6 })).toBeCloseTo(0.21, 6)
    expect(costOfTokens(5, 5, undefined)).toBeNull()
  })
})

describe('what is wrong right now', () => {
  const healthy = {
    database: { ok: true },
    chatDbOk: true,
    redis: { configured: true, ok: true },
    networks: [{ label: 'Arc Testnet', keeper: { enabled: true, running: true, balanceUsdc: 5 }, indexer: { enabled: true, running: true, lagBlocks: 2 } }],
    llm: { enabled: true, calls: 20, failures: 1 },
    voice: { enabled: true, calls: 10, failures: 0 },
    logErrors5m: 0,
    lagMs: 5,
    budgets: { chatLeft: 100, voiceLeft: 100 },
  }
  test('nothing wrong gives an empty list', () => {
    expect(findProblems(healthy)).toEqual([])
  })
  test('each failure is named in plain words with the right severity', () => {
    const p = findProblems({
      ...healthy,
      chatDbOk: false,
      redis: { configured: true, ok: false },
      networks: [{ label: 'Arc Testnet', keeper: { enabled: true, running: false, balanceUsdc: 0.2 }, indexer: { enabled: true, running: true, lagBlocks: 900 } }],
      llm: { enabled: true, calls: 10, failures: 8 },
      voice: { enabled: true, calls: 6, failures: 5 },
      logErrors5m: 14,
      lagMs: 600,
      budgets: { chatLeft: 0, voiceLeft: 0 },
    })
    const ids = p.map((x) => x.id)
    for (const id of ['db-chat', 'redis', 'keeper-Arc Testnet', 'keeper-gas-Arc Testnet', 'lag-Arc Testnet', 'llm-failing', 'voice-failing', 'log-errors', 'lag', 'chat-budget', 'voice-budget']) expect(ids).toContain(id)
    expect(p.find((x) => x.id === 'redis')!.severity).toBe('error')
    expect(p.find((x) => x.id === 'lag-Arc Testnet')!.severity).toBe('warn')
  })
  test('a network that waits for its order contract address is a setup step, not a failure', () => {
    const wait = { enabled: true, running: false, lastError: 'Orders contract address is not configured for Arc Mainnet (VITE_ORDERS_ADDRESS_ARC_MAINNET).' }
    expect(findProblems({ ...healthy, networks: [{ label: 'Arc Mainnet', keeper: wait, indexer: wait }] })).toEqual([])
    expect(findProblems({ ...healthy, networks: [{ label: 'Arc Testnet', keeper: { enabled: true, running: false, lastError: 'Keeper private key is not set.' }, indexer: { enabled: true, running: true } }] }).map((x) => x.id)).toEqual(['keeper-Arc Testnet'])
  })
  test('a keeper that an operator paused is not reported as broken; a model with few calls is not judged', () => {
    const p = findProblems({ ...healthy, networks: [{ label: 'Arc', keeper: { enabled: true, paused: true, running: false }, indexer: { enabled: false } }], llm: { enabled: true, calls: 3, failures: 3 } })
    expect(p).toEqual([])
  })
  test('redis that is not configured is fine', () => {
    expect(findProblems({ ...healthy, redis: { configured: false, ok: false } })).toEqual([])
  })
  test('a worker container that stopped publishes nothing, and that is reported (it used to look "switched off")', () => {
    const dead = { enabled: false, running: false, worker: false, paused: false, leader: false }
    const split = { ...healthy, distributed: true, networks: [{ label: 'Arc Testnet', contract: '0xabc', keeper: dead, indexer: { ...dead } }] }
    expect(findProblems(split).map((x) => x.id)).toEqual(['keeper-missing-Arc Testnet', 'indexer-missing-Arc Testnet'])
    expect(findProblems(split).every((x) => x.severity === 'error')).toBe(true)
    // Not for a network with no contract yet, a paused worker, one process, or while redis itself is down.
    expect(findProblems({ ...split, networks: [{ label: 'Arc Mainnet', contract: null, keeper: dead, indexer: dead }] })).toEqual([])
    expect(findProblems({ ...split, networks: [{ label: 'Arc Testnet', contract: '0xabc', keeper: { ...dead, paused: true }, indexer: { enabled: true, running: true, worker: true } }] })).toEqual([])
    expect(findProblems({ ...split, distributed: false })).toEqual([])
    expect(findProblems({ ...split, redis: { configured: true, ok: false } }).map((x) => x.id)).toEqual(['redis'])
  })
})

describe('speech test clip', () => {
  test('a valid one-second silent WAV', () => {
    const w = silentWav(1, 16_000)
    expect(String.fromCharCode(...w.slice(0, 4))).toBe('RIFF')
    expect(String.fromCharCode(...w.slice(8, 12))).toBe('WAVE')
    expect(w.byteLength).toBe(44 + 32_000)
    expect(w.slice(44).every((b) => b === 0)).toBe(true)
  })
})

describe('operator settings', () => {
  test('voice is on by default, the switch is saved to disk and survives a restart', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tactora-settings-'))
    try {
      const file = path.join(dir, 'admin-settings.json')
      const a = new SettingsStore(file)
      expect(a.get().voiceEnabled).toBe(true)
      a.set({ voiceEnabled: false }, 123)
      expect(new SettingsStore(file).get()).toEqual({ voiceEnabled: false, updatedAt: 123 })
      expect(new SettingsStore(path.join(dir, 'missing.json')).get().voiceEnabled).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
