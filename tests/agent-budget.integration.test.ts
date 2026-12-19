import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'

/**
 * M3-4 against the real backend as a child process, a stand-in language model and a stand-in speech service: the day's chat calls and
 * voice clips are reserved per wallet first. With 20 calls a day, a wallet may use 2 (10 percent) and callers with no sign-in may use 5 together (25 percent). A script that never
 * signs in therefore cannot use up the day: signed-in wallets still get answers after it is turned away.
 */
setDefaultTimeout(60_000)
const model: Server = createServer((req, res) => {
  req.resume()
  req.on('end', () => {
    res.setHeader('content-type', 'application/json')
    if (req.url?.startsWith('/stt')) return void res.end(JSON.stringify({ text: 'buy one tBTC', language: 'en' }))
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: 'Fine.', command: null }) } }] }))
  })
})

const dir = mkdtempSync(path.join(tmpdir(), 'tactora-budget-'))
const port = 5200 + Math.floor(Math.random() * 300)
const base = `http://127.0.0.1:${port}`
let proc: ReturnType<typeof Bun.spawn> | undefined

beforeAll(async () => {
  await new Promise<void>((resolve) => model.listen(0, '127.0.0.1', resolve))
  const modelPort = (model.address() as { port: number }).port
  proc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(port),
      ADMIN_TOKEN: 'integration-test-admin-token',
      GATEWAY_PROVIDERS: 'none',
      KEEPER_ENABLED: 'false',
      INDEXER_ENABLED: 'false',
      REDIS_URL: '',
      TRUSTED_PROXY_HOPS: '0',
      ALLOWED_ORIGINS: '',
      RATE_LIMIT_SCALE: '100',
      DATA_DIR: dir,
      DATABASE_URL: `sqlite://${path.join(dir, 'budget.db').split(path.sep).join('/')}`,
      AGENT_LLM_URL: `http://127.0.0.1:${modelPort}`,
      AGENT_LLM_MODEL: 'stand-in',
      AGENT_LLM_DAILY_CALLS: '20',
      GROQ_API_KEY: 'test-speech-key',
      AGENT_STT_URL: `http://127.0.0.1:${modelPort}/stt`,
      AGENT_STT_DAILY_CALLS: '20',
      AGENT_BUDGET_WALLET_PERCENT: '10',
      AGENT_BUDGET_ANON_PERCENT: '25',
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) return
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error('backend did not start')
})
afterAll(() => {
  proc?.kill()
  model.close()
  try {
    rmSync(dir, { recursive: true, force: true })
  } catch {
    /* the database file may still be open on Windows */
  }
})

const payload = JSON.stringify({ text: 'tell me about stop loss', tokens: ['tBTC'], quote: 'USDC', language: 'en' })
type Reply = { status: number; error?: { code?: string; message?: string }; reply?: string }
async function ask(token?: string): Promise<Reply> {
  const res = await fetch(`${base}/agent-chat`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: payload })
  return { status: res.status, ...((await res.json().catch(() => ({}))) as object) }
}
const clip = new Uint8Array(4_000)
async function speak(token?: string): Promise<Reply> {
  const res = await fetch(`${base}/agent/transcribe`, { method: 'POST', headers: { 'content-type': 'audio/webm', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: clip })
  return { status: res.status, ...((await res.json().catch(() => ({}))) as object) }
}
async function signIn(): Promise<string> {
  const account = privateKeyToAccount(generatePrivateKey())
  const c = (await (await fetch(`${base}/auth/user/challenge`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: account.address }) })).json()) as { message: string; nonce: string }
  const signature = await account.signMessage({ message: c.message })
  const l = (await (await fetch(`${base}/auth/user/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: account.address, nonce: c.nonce, signature }) })).json()) as { token: string }
  expect(typeof l.token).toBe('string')
  return l.token
}

describe('the voice budget is reserved per wallet first, and the sign-in is looked at before the clip is counted', () => {
  test('callers with no sign-in stop at their allowance; a signed-in wallet is still heard, up to its own share', async () => {
    const anon: Reply[] = []
    for (let i = 0; i < 6; i++) anon.push(await speak())
    expect(anon.map((a) => a.status)).toEqual([200, 200, 200, 200, 200, 429])
    expect(anon[5]?.error?.code).toBe('AGENT_VOICE_BUDGET')
    expect(anon[5]?.error?.message).toContain('not signed in')
    const token = await signIn()
    const heard = [await speak(token), await speak(token)]
    expect(heard.map((a) => a.status)).toEqual([200, 200])
    const stopped = await speak(token)
    expect(stopped.status).toBe(429)
    expect(stopped.error?.message).toContain('This wallet has used its share')
  })
})

describe('the chat budget is reserved per wallet first', () => {
  test('callers with no sign-in are turned away at their own allowance, and the day is not used up', async () => {
    const answers: Reply[] = []
    for (let i = 0; i < 6; i++) answers.push(await ask())
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200, 429])
    expect(answers[5]?.error?.code).toBe('AGENT_CHAT_BUDGET')
    expect(answers[5]?.error?.message).toContain('not signed in')
  })

  test('a signed-in wallet still gets its share after that, then is stopped at it, and another wallet is unaffected', async () => {
    const first = await signIn()
    const second = await signIn()
    expect([(await ask(first)).status, (await ask(first)).status]).toEqual([200, 200])
    const stopped = await ask(first)
    expect(stopped.status).toBe(429)
    expect(stopped.error?.code).toBe('AGENT_CHAT_BUDGET')
    expect(stopped.error?.message).toContain('This wallet has used its share')
    expect((await ask(second)).status).toBe(200)
  })

  test('the whole day still ends: once 20 calls are counted nobody is answered', async () => {
    // 5 anonymous + 2 + 1 so far = 8. Ten more wallets of 2 each would pass 20, so the 20th call is the last one counted.
    let counted = 8
    const wallets: string[] = []
    while (counted < 20) {
      const token = await signIn()
      wallets.push(token)
      for (let i = 0; i < 2 && counted < 20; i++) {
        expect((await ask(token)).status).toBe(200)
        counted += 1
      }
    }
    const late = await ask(await signIn())
    expect(late.status).toBe(429)
    expect(late.error?.message).toContain('daily limit')
  })
})
