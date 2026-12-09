import { describe, expect, test } from 'bun:test'
import { checkPasskeyDomain, passkeyDomainMessage, rpIdMatchesHost } from '../src/wallet/circle'

const env = { VITE_CIRCLE_CLIENT_KEY: 'TEST_CLIENT_KEY:abc:def', VITE_CIRCLE_CLIENT_URL: 'https://circle.test/v1' }
const reply = (status: number, body: unknown) => (() => Promise.resolve(new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch

describe('passkey domain rule', () => {
  test('a passkey works on its own host and on sub-domains, nowhere else', () => {
    expect(rpIdMatchesHost('tactora.xyz', 'tactora.xyz')).toBe(true)
    expect(rpIdMatchesHost('tactora.xyz', 'app.tactora.xyz')).toBe(true)
    expect(rpIdMatchesHost('tactora.xyz', 'localhost')).toBe(false)
    expect(rpIdMatchesHost('tactora.xyz', 'eviltactora.xyz')).toBe(false)
    expect(rpIdMatchesHost('', 'tactora.xyz')).toBe(false)
  })
})

describe('passkey domain check', () => {
  test('a key that allows this host and makes passkeys for it is fine', async () => {
    const r = await checkPasskeyDomain('tactora.xyz', reply(200, { result: { rpId: 'tactora.xyz' } }), env)
    expect(r).toEqual({ ok: true, rpId: 'tactora.xyz', host: 'tactora.xyz' })
    expect(passkeyDomainMessage(r)).toBeNull()
  })
  test('Circle refusing the host is told apart and names the setting to change', async () => {
    const r = await checkPasskeyDomain('shop.example', reply(401, { error: { code: -32600, message: 'Invalid credentials.' } }), env)
    expect(r).toEqual({ ok: false, reason: 'rejected', host: 'shop.example' })
    const m = passkeyDomainMessage(r)
    expect(m?.body).toMatch(/Allowed Domain to shop\.example/)
  })
  test('a host Circle accepts but whose passkeys belong elsewhere is caught before the browser fails', async () => {
    const r = await checkPasskeyDomain('localhost', reply(200, { result: { rpId: 'tactora.xyz' } }), env)
    expect(r).toEqual({ ok: false, reason: 'domain', host: 'localhost', rpId: 'tactora.xyz' })
    expect(passkeyDomainMessage(r)?.body).toMatch(/allows localhost but makes passkeys for tactora\.xyz/)
  })
  test('no answer is not a verdict, and it is asked again next time', async () => {
    let calls = 0
    const f = (() => {
      calls += 1
      return calls === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(new Response(JSON.stringify({ result: { rpId: 'a.test' } })))
    }) as unknown as typeof fetch
    const first = await checkPasskeyDomain('a.test', f, env)
    expect(first).toMatchObject({ ok: false, reason: 'unreachable' })
    expect(passkeyDomainMessage(first)).toBeNull()
    await Promise.resolve()
    expect((await checkPasskeyDomain('a.test', f, env)).ok).toBe(true)
  })
  test('no Client Key means nothing to check', async () => {
    expect(await checkPasskeyDomain('tactora.xyz', reply(200, {}), {})).toMatchObject({ ok: false, reason: 'unreachable' })
  })
  test('the request is read only and carries the host the way the SDK does', async () => {
    let seen: { body?: string; headers?: Record<string, string> } = {}
    const f = ((_u: string, init: RequestInit) => {
      seen = { body: String(init.body), headers: init.headers as Record<string, string> }
      return Promise.resolve(new Response(JSON.stringify({ result: { rpId: 'x.test' } })))
    }) as unknown as typeof fetch
    await checkPasskeyDomain('x.test', f, env)
    expect(JSON.parse(seen.body ?? '{}').method).toBe('rp_getLoginOptions')
    expect(seen.headers?.['X-AppInfo']).toContain('uri=x.test')
  })
})
