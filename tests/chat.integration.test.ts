import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { privateKeyToAccount } from 'viem/accounts'
import { SQL } from 'bun'

/** PG_TEST_URL=postgres://... runs the whole backend on Postgres instead of a SQLite file. */
const PG = process.env.PG_TEST_URL

/**
 * The real backend as a child process, with a database file of its own: a wallet signs in, saves messages, reads them back a page at a time,
 * and cannot reach another wallet's conversation. No network is needed (the signature is checked against the address itself).
 */
const PORT = 4000 + Math.floor(Math.random() * 400)
const BASE = `http://127.0.0.1:${PORT}`
const dir = mkdtempSync(path.join(tmpdir(), 'tactora-chat-'))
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
  if (PG) {
    // The server creates the tables; start from an empty conversation table so the counts below are exact.
    const clean = new SQL(PG)
    await clean`create table if not exists chat_messages (id text primary key, wallet_address text not null, role text not null, content text not null, metadata_json text not null default '{}', created_at bigint not null)`
    await clean`delete from chat_messages`
    await clean.close()
  }
  proc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(PORT),
      ADMIN_TOKEN: 'integration-test-admin-token',
      GATEWAY_PROVIDERS: 'none',
      KEEPER_ENABLED: 'false',
      INDEXER_ENABLED: 'false',
      DATABASE_URL: PG ?? `sqlite://${path.join(dir, 'chat.db').split(path.sep).join('/')}`,
      REDIS_URL: '',
      TRUSTED_PROXY_HOPS: '0',
      ALLOWED_ORIGINS: '',
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  await waitReady()
})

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

describe('agent conversation API (integration)', () => {
  test('without a sign-in nothing can be read or written', async () => {
    expect((await fetch(`${BASE}/chat`)).status).toBe(401)
    expect((await fetch(`${BASE}/chat`, { method: 'POST', body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) })).status).toBe(401)
    expect((await fetch(`${BASE}/chat`, { headers: auth('made-up-token') })).status).toBe(401)
  })

  test('a wrong signature does not sign in', async () => {
    const c = (await (await fetch(`${BASE}/auth/user/challenge`, { method: 'POST', body: JSON.stringify({ address: alice.address }) })).json()) as { message: string; nonce: string }
    const signature = await bob.signMessage({ message: c.message })
    const r = await fetch(`${BASE}/auth/user/login`, { method: 'POST', body: JSON.stringify({ address: alice.address, nonce: c.nonce, signature }) })
    expect(r.status).toBe(401)
  })

  test('messages are saved, read back newest page first, and older ones on request', async () => {
    const token = await signIn(alice)
    for (let batch = 0; batch < 4; batch++) {
      const messages = Array.from({ length: 20 }, (_, i) => ({ id: `msg-${String(batch * 20 + i).padStart(4, '0')}-x`, role: (i % 2 ? 'agent' : 'user') as 'user' | 'agent', content: `message ${batch * 20 + i}` }))
      const r = await fetch(`${BASE}/chat`, { method: 'POST', headers: auth(token), body: JSON.stringify({ messages }) })
      expect(r.status).toBe(201)
      await new Promise((res) => setTimeout(res, 5))
    }
    const p1 = (await (await fetch(`${BASE}/chat?limit=30`, { headers: auth(token) })).json()) as { messages: { content: string }[]; next: string | null }
    expect(p1.messages.length).toBe(30)
    expect(p1.messages[29].content).toBe('message 79')
    expect(p1.messages[0].content).toBe('message 50')
    expect(p1.next).not.toBeNull()
    const p2 = (await (await fetch(`${BASE}/chat?limit=30&before=${encodeURIComponent(p1.next!)}`, { headers: auth(token) })).json()) as { messages: { content: string }[]; next: string | null }
    expect(p2.messages[29].content).toBe('message 49')
    const p3 = (await (await fetch(`${BASE}/chat?limit=30&before=${encodeURIComponent(p2.next!)}`, { headers: auth(token) })).json()) as { messages: { content: string }[]; next: string | null }
    expect(p3.messages.length).toBe(20)
    expect(p3.next).toBeNull()
  })

  test('another wallet has its own empty thread, and sending the same id twice stores it once', async () => {
    const token = await signIn(bob)
    expect(((await (await fetch(`${BASE}/chat`, { headers: auth(token) })).json()) as { messages: unknown[] }).messages.length).toBe(0)
    const m = { messages: [{ id: 'dup-12345678', role: 'user', content: 'only once' }] }
    await fetch(`${BASE}/chat`, { method: 'POST', headers: auth(token), body: JSON.stringify(m) })
    await fetch(`${BASE}/chat`, { method: 'POST', headers: auth(token), body: JSON.stringify(m) })
    expect(((await (await fetch(`${BASE}/chat`, { headers: auth(token) })).json()) as { messages: unknown[] }).messages.length).toBe(1)
  })

  test('there is no way to delete or edit: DELETE and PUT are refused', async () => {
    const token = await signIn(alice)
    expect((await fetch(`${BASE}/chat`, { method: 'DELETE', headers: auth(token) })).status).toBe(405)
    expect((await fetch(`${BASE}/chat`, { method: 'PUT', headers: auth(token), body: '{}' })).status).toBe(405)
  })

  test('bad input is a clear 400, and an oversize message is refused', async () => {
    const token = await signIn(alice)
    expect((await fetch(`${BASE}/chat`, { method: 'POST', headers: auth(token), body: 'nope' })).status).toBe(400)
    expect((await fetch(`${BASE}/chat`, { method: 'POST', headers: auth(token), body: JSON.stringify({ messages: [{ role: 'user', content: 'x'.repeat(9000) }] }) })).status).toBe(400)
  })
})
