import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { privateKeyToAccount } from 'viem/accounts'
import { parseSiweMessage } from 'viem/siwe'

/**
 * The real backend as a child process, checked through the sign-in routes: the message each one writes (EIP-4361, naming the site and
 * the chain), the browsers it turns away, and a full admin sign-in with a real signature. Two servers: one with ALLOWED_ORIGINS set to
 * the public site, one without it (the state of a fresh install).
 */
setDefaultTimeout(60_000)
const admin = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')
const stranger = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a')
const SITE = 'https://tactora.xyz'

interface Backend {
  base: string
  proc: ReturnType<typeof Bun.spawn>
  dir: string
}
async function start(allowedOrigins: string): Promise<Backend> {
  const dir = mkdtempSync(path.join(tmpdir(), 'tactora-signin-'))
  const port = 5500 + Math.floor(Math.random() * 400)
  const base = `http://127.0.0.1:${port}`
  const proc = Bun.spawn(['bun', 'run', 'server/index.ts'], {
    env: {
      ...process.env,
      API_PORT: String(port),
      PLATFORM_ADMIN_ADDRESSES: admin.address,
      ALLOWED_ORIGINS: allowedOrigins,
      ADMIN_TOKEN: '',
      GATEWAY_PROVIDERS: 'none',
      KEEPER_ENABLED: 'false',
      INDEXER_ENABLED: 'false',
      REDIS_URL: '',
      TRUSTED_PROXY_HOPS: '0',
      RATE_LIMIT_SCALE: '100',
      DATA_DIR: dir,
      DATABASE_URL: `sqlite://${path.join(dir, 'signin.db').split(path.sep).join('/')}`,
    },
    stdout: 'ignore',
    stderr: 'ignore',
  })
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/health`)).ok) return { base, proc, dir }
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  proc.kill()
  throw new Error('backend did not start')
}
function stop(b: Backend | undefined) {
  b?.proc.kill()
  try {
    if (b) rmSync(b.dir, { recursive: true, force: true })
  } catch {
    /* a file may still be open on Windows */
  }
}

let set: Backend
let open: Backend
beforeAll(async () => {
  ;[set, open] = await Promise.all([start(`${SITE},https://www.tactora.xyz`), start('')])
})
afterAll(() => {
  stop(set)
  stop(open)
})

type Json = Record<string, unknown> & { message?: string; nonce?: string; token?: string; error?: { code?: string; message?: string } }
const call = async (b: Backend, p: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) => {
  const res = await fetch(`${b.base}${p}`, { method: init.method ?? 'GET', headers: { 'content-type': 'application/json', ...(init.headers ?? {}) }, body: init.body === undefined ? undefined : JSON.stringify(init.body) })
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Json }
}
const challenge = (b: Backend, headers: Record<string, string> = {}, query = '') => call(b, `/admin/auth/challenge?address=${admin.address}${query}`, { headers })
const loginAs = (b: Backend, address: string, nonce: string, signature: string, headers: Record<string, string> = {}) => call(b, '/admin/auth/login', { method: 'POST', headers, body: { address, nonce, signature } })
const login = (b: Backend, nonce: string, signature: string, headers: Record<string, string> = {}) => loginAs(b, admin.address, nonce, signature, headers)

describe('admin sign-in with ALLOWED_ORIGINS set', () => {
  test('the message names the site the browser is on, the checksummed address and the chain', async () => {
    const r = await challenge(set, { origin: SITE })
    expect(r.status).toBe(200)
    expect(r.body.message?.startsWith(`tactora.xyz wants you to sign in with your Ethereum account:\n${admin.address}\n`)).toBe(true)
    expect(parseSiweMessage(r.body.message ?? '')).toMatchObject({ domain: 'tactora.xyz', uri: SITE, version: '1', nonce: r.body.nonce })
    const www = await challenge(set, { origin: 'https://www.tactora.xyz' })
    expect(parseSiweMessage(www.body.message ?? '')).toMatchObject({ domain: 'www.tactora.xyz', uri: 'https://www.tactora.xyz' })
  })

  test('the chain is the wallet\'s own when it is one of Arc\'s, else the default', async () => {
    const chain = async (q: string) => parseSiweMessage((await challenge(set, { origin: SITE }, q)).body.message ?? '').chainId
    const none = await chain('')
    expect(none === 5042002 || none === 5042).toBe(true)
    expect(await chain('&chainId=5042')).toBe(5042)
    expect(await chain('&chainId=5042002')).toBe(5042002)
    expect(await chain('&chainId=1')).toBe(none)
    expect(await chain('&chainId=abc')).toBe(none)
  })

  test('a page on another site cannot ask for a challenge or finish a sign-in', async () => {
    for (const origin of ['https://evil.example', 'https://tactora.xyz.evil.example', 'null']) {
      const r = await challenge(set, { origin })
      expect(r.status).toBe(403)
      expect(r.body.error?.code).toBe('ORIGIN_NOT_ALLOWED')
    }
    expect((await challenge(set, { referer: 'https://evil.example/claim-your-airdrop' })).status).toBe(403)
    // A good challenge, signed by the real admin, still does not open a session from the wrong site.
    const c = await challenge(set, { origin: SITE })
    const signature = await admin.signMessage({ message: c.body.message ?? '' })
    const refused = await login(set, c.body.nonce ?? '', signature, { origin: 'https://evil.example' })
    expect(refused.status).toBe(403)
    expect(refused.body.error?.code).toBe('ORIGIN_NOT_ALLOWED')
    expect((await login(set, c.body.nonce ?? '', signature, { origin: SITE })).status).toBe(200)
  })

  test('a client with no browser headers still gets a message that names the real site, whatever Host it sends', async () => {
    const r = await challenge(set)
    expect(parseSiweMessage(r.body.message ?? '').domain).toBe('tactora.xyz')
  })

  test('a signature over a message that names another site opens nothing', async () => {
    const c = await challenge(set, { origin: SITE })
    const lookAlike = (c.body.message ?? '').replace('tactora.xyz wants', 'tactora-login.example wants').replace(`URI: ${SITE}`, 'URI: https://tactora-login.example')
    expect(lookAlike).not.toBe(c.body.message)
    const r = await login(set, c.body.nonce ?? '', await admin.signMessage({ message: lookAlike }), { origin: SITE })
    expect(r.status).toBe(401)
    expect(r.body.error?.code).toBe('SIGNATURE_INVALID')
  })

  test('the real flow works: sign the message, get a session, and the session reaches the admin API', async () => {
    const c = await challenge(set, { origin: SITE })
    const r = await login(set, c.body.nonce ?? '', await admin.signMessage({ message: c.body.message ?? '' }), { origin: SITE })
    expect(r.status).toBe(200)
    const session = await call(set, '/admin/session', { headers: { authorization: `Bearer ${r.body.token}` } })
    expect(session.status).toBe(200)
    expect(session.body).toMatchObject({ kind: 'wallet', address: admin.address.toLowerCase() })
  })

  test('a wallet that is not an admin is told nothing: the same challenge, the same refusal as a wrong signature', async () => {
    const asked = (a: string) => call(set, `/admin/auth/challenge?address=${a}`, { headers: { origin: SITE } })
    const [mine, theirs] = [await asked(admin.address), await asked(stranger.address)]
    expect([mine.status, theirs.status]).toEqual([200, 200])
    expect(Object.keys(theirs.body).sort()).toEqual(Object.keys(mine.body).sort())
    // The stranger signs its own challenge correctly and is refused exactly as an admin with a bad signature would be.
    const bad = await login(set, mine.body.nonce ?? '', await admin.signMessage({ message: 'something else' }), { origin: SITE })
    const refused = await loginAs(set, stranger.address, theirs.body.nonce ?? '', await stranger.signMessage({ message: theirs.body.message ?? '' }), { origin: SITE })
    expect([bad.status, refused.status]).toEqual([401, 401])
    expect(refused.body.error).toEqual(bad.body.error)
  })

  test('the status answers the same for an admin and for anyone else', async () => {
    const a = await call(set, `/admin/auth/status?address=${admin.address}`)
    const b = await call(set, `/admin/auth/status?address=${stranger.address}`)
    expect(a.body).toEqual(b.body)
    expect(a.body).toEqual({ configured: true })
  })

  test('the agent sign-in writes the same kind of message and turns the wrong site away', async () => {
    const ok = await call(set, '/auth/user/challenge', { method: 'POST', headers: { origin: SITE }, body: { address: stranger.address, chainId: 5042 } })
    expect(ok.status).toBe(200)
    expect(parseSiweMessage(ok.body.message ?? '')).toMatchObject({ domain: 'tactora.xyz', address: stranger.address, chainId: 5042, nonce: ok.body.nonce })
    const bad = await call(set, '/auth/user/challenge', { method: 'POST', headers: { origin: 'https://evil.example' }, body: { address: stranger.address } })
    expect(bad.status).toBe(403)
    // And the full agent sign-in still works with a real signature.
    const done = await call(set, '/auth/user/login', { method: 'POST', headers: { origin: SITE }, body: { address: stranger.address, nonce: ok.body.nonce, signature: await stranger.signMessage({ message: ok.body.message ?? '' }), chainId: 5042 } })
    expect(done.status).toBe(200)
    expect(typeof done.body.token).toBe('string')
  })
})

describe('admin sign-in with ALLOWED_ORIGINS empty', () => {
  test('works on a local host (here 127.0.0.1) and names it, port included', async () => {
    const r = await challenge(open)
    expect(r.status).toBe(200)
    expect(parseSiweMessage(r.body.message ?? '').domain).toBe(new URL(open.base).host)
    const done = await login(open, r.body.nonce ?? '', await admin.signMessage({ message: r.body.message ?? '' }))
    expect(done.status).toBe(200)
  })

  test('is refused for a browser that reports a public origin, and says which setting to change', async () => {
    const r = await challenge(open, { origin: SITE })
    expect(r.status).toBe(403)
    expect(r.body.error?.code).toBe('ORIGIN_NOT_SET')
    expect(r.body.error?.message).toContain('ALLOWED_ORIGINS')
    const c = await challenge(open)
    const refused = await login(open, c.body.nonce ?? '', await admin.signMessage({ message: c.body.message ?? '' }), { origin: SITE })
    expect(refused.status).toBe(403)
  })

  test('the agent sign-in still works without the list', async () => {
    const ok = await call(open, '/auth/user/challenge', { method: 'POST', body: { address: stranger.address } })
    expect(ok.status).toBe(200)
    expect(parseSiweMessage(ok.body.message ?? '').domain).toBe(new URL(open.base).host)
    // A public site with no list set (a fresh install behind a proxy) keeps its chat sign-in, naming the origin that asked.
    const pub = await call(open, '/auth/user/challenge', { method: 'POST', headers: { origin: SITE }, body: { address: stranger.address } })
    expect(pub.status).toBe(200)
    expect(parseSiweMessage(pub.body.message ?? '').domain).toBe('tactora.xyz')
  })
})
