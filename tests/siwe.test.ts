import { describe, expect, test } from 'bun:test'
import { privateKeyToAccount } from 'viem/accounts'
import { createSiweMessage, parseSiweMessage, validateSiweMessage } from 'viem/siwe'
import { AdminSessions } from '../server/admin-auth'
import { defaultVerify, UserSessions } from '../server/user-auth'
import { isLoopbackHost, signInMessage, signInSite, type SignInHeaders } from '../server/siwe'

const admin = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')
const SITE = { domain: 'tactora.xyz', uri: 'https://tactora.xyz', chainId: 5042002 }
const NONE: SignInHeaders = { origin: null, referer: null, host: null }
const h = (o: Partial<SignInHeaders>): SignInHeaders => ({ ...NONE, ...o })
const LISTED = ['https://tactora.xyz', 'https://www.tactora.xyz']

describe('the site a sign-in message names (ALLOWED_ORIGINS set)', () => {
  test('the browser origin when it is on the list, so the bare domain and www both work', () => {
    expect(signInSite(LISTED, h({ origin: 'https://tactora.xyz' }), { requireConfigured: true })).toEqual({ ok: true, ctx: { domain: 'tactora.xyz', uri: 'https://tactora.xyz' } })
    expect(signInSite(LISTED, h({ origin: 'https://www.tactora.xyz' }), { requireConfigured: true })).toEqual({ ok: true, ctx: { domain: 'www.tactora.xyz', uri: 'https://www.tactora.xyz' } })
  })

  test('list entries are normalised (case, trailing slash, a path) and a port stays in the domain', () => {
    expect(signInSite(['HTTPS://Tactora.XYZ/'], h({ origin: 'https://tactora.xyz' }), { requireConfigured: true })).toMatchObject({ ok: true, ctx: { domain: 'tactora.xyz' } })
    expect(signInSite(['http://localhost:8080'], h({ origin: 'http://localhost:8080' }), { requireConfigured: true })).toEqual({ ok: true, ctx: { domain: 'localhost:8080', uri: 'http://localhost:8080' } })
  })

  test('a page on another site is refused, whatever Host says', () => {
    for (const origin of ['https://evil.example', 'https://tactora.xyz.evil.example', 'http://tactora.xyz', 'https://tactora.xyz:8443', 'null', 'not a url', 'file:///etc/passwd']) {
      expect(signInSite(LISTED, h({ origin, host: 'tactora.xyz' }), { requireConfigured: true })).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
    }
  })

  test('without an Origin the page origin comes from Referer (a same-origin GET), and Origin wins when both are there', () => {
    expect(signInSite(LISTED, h({ referer: 'https://tactora.xyz/' }), { requireConfigured: true })).toMatchObject({ ok: true, ctx: { domain: 'tactora.xyz' } })
    expect(signInSite(LISTED, h({ referer: 'https://www.tactora.xyz/some/page?x=1' }), { requireConfigured: true })).toMatchObject({ ok: true, ctx: { domain: 'www.tactora.xyz' } })
    expect(signInSite(LISTED, h({ referer: 'https://evil.example/phish' }), { requireConfigured: true })).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
    expect(signInSite(LISTED, h({ origin: 'https://evil.example', referer: 'https://tactora.xyz/' }), { requireConfigured: true })).toMatchObject({ ok: false, code: 'ORIGIN_NOT_ALLOWED' })
  })

  test('a client with no browser headers gets a message that names the first listed site, never the Host it sent', () => {
    expect(signInSite(LISTED, h({ host: 'evil.example' }), { requireConfigured: true })).toEqual({ ok: true, ctx: { domain: 'tactora.xyz', uri: 'https://tactora.xyz' } })
    expect(signInSite(LISTED, NONE, { requireConfigured: false })).toMatchObject({ ok: true, ctx: { domain: 'tactora.xyz' } })
  })

  test('a list with no usable entry counts as not set', () => {
    expect(signInSite(['tactora.xyz'], h({ host: 'tactora.xyz' }), { requireConfigured: true })).toMatchObject({ ok: false, code: 'ORIGIN_NOT_SET' })
  })
})

describe('the site a sign-in message names (ALLOWED_ORIGINS empty)', () => {
  test('the admin sign-in opens on a local host only', () => {
    for (const host of ['localhost', 'localhost:8080', '127.0.0.1:3001', '[::1]:3001', 'app.localhost:5173']) {
      expect(signInSite([], h({ host }), { requireConfigured: true }).ok).toBe(true)
    }
    expect(signInSite([], h({ origin: 'http://localhost:8080', host: 'localhost' }), { requireConfigured: true })).toEqual({ ok: true, ctx: { domain: 'localhost:8080', uri: 'http://localhost:8080' } })
  })

  test('a public host, a public origin next to a local host, a bad origin and a missing host are refused, with the setting to change', () => {
    for (const x of [h({ host: 'tactora.xyz' }), h({ host: 'localhost', origin: 'https://tactora.xyz' }), h({ host: 'localhost', referer: 'https://tactora.xyz/' }), h({ host: 'localhost', origin: 'null' }), NONE]) {
      const r = signInSite([], x, { requireConfigured: true })
      expect(r).toMatchObject({ ok: false, code: 'ORIGIN_NOT_SET' })
      if (!r.ok) expect(r.message).toContain('ALLOWED_ORIGINS')
    }
  })

  test('the agent sign-in does not need the list: it names the origin that asked, or the host', () => {
    expect(signInSite([], h({ origin: 'https://tactora.xyz', host: 'tactora.xyz' }), { requireConfigured: false })).toEqual({ ok: true, ctx: { domain: 'tactora.xyz', uri: 'https://tactora.xyz' } })
    expect(signInSite([], h({ host: 'tactora.xyz' }), { requireConfigured: false })).toEqual({ ok: true, ctx: { domain: 'tactora.xyz', uri: 'http://tactora.xyz' } })
    expect(signInSite([], NONE, { requireConfigured: false })).toMatchObject({ ok: true, ctx: { domain: 'localhost' } })
  })

  test('local hosts are recognised exactly, not by prefix or suffix', () => {
    for (const ok of ['localhost', 'LOCALHOST:3000', 'a.b.localhost', '127.0.0.1', '127.1.2.3:80', '[::1]', '::1']) expect(isLoopbackHost(ok)).toBe(true)
    for (const no of ['localhost.evil.com', '127.0.0.1.evil.com', 'notlocalhost', 'tactora.xyz', '10.0.0.1', '0.0.0.0', '128.0.0.1', '']) expect(isLoopbackHost(no)).toBe(false)
  })
})

describe('the message', () => {
  const now = Date.UTC(2026, 11, 19, 12, 0, 0)

  test('is EIP-4361: it names the site, the checksummed address, the chain, the nonce and when it ends', () => {
    const s = new AdminSessions([admin.address], { now: () => now })
    const c = s.challenge(admin.address.toLowerCase(), { ...SITE, chainId: 5042 })
    if (!c.ok) throw new Error('no challenge')
    expect(c.message.startsWith(`tactora.xyz wants you to sign in with your Ethereum account:\n${admin.address}\n`)).toBe(true)
    const m = parseSiweMessage(c.message)
    expect(m).toMatchObject({ domain: 'tactora.xyz', address: admin.address, uri: 'https://tactora.xyz', version: '1', chainId: 5042, nonce: c.nonce })
    expect(m.issuedAt?.getTime()).toBe(now)
    expect(m.expirationTime?.getTime()).toBe(now + 5 * 60_000)
    expect(m.statement).toContain('not a transaction')
    expect(m.statement).toContain('8 hours')
    expect(validateSiweMessage({ message: m, domain: 'tactora.xyz', address: admin.address, nonce: c.nonce, time: new Date(now + 60_000) })).toBe(true)
    expect(validateSiweMessage({ message: m, domain: 'evil.example', time: new Date(now) })).toBe(false)
    expect(validateSiweMessage({ message: m, domain: 'tactora.xyz', time: new Date(now + 6 * 60_000) })).toBe(false)
  })

  test('the agent sign-in uses the same format', async () => {
    const u = new UserSessions({ now: () => now, verify: defaultVerify(async () => false) })
    const c = await u.challenge(admin.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    expect(parseSiweMessage(c.message)).toMatchObject({ domain: 'tactora.xyz', address: admin.address, chainId: 5042002, nonce: c.nonce })
    expect(c.message).toContain('agent conversation')
  })

  test('a site that is not a domain name is refused instead of written into a message', async () => {
    const s = new AdminSessions([admin.address])
    expect(s.challenge(admin.address, { ...SITE, domain: 'evil..example' })).toMatchObject({ ok: false, code: 'SITE_INVALID' })
    expect(() => signInMessage({ statement: 'x', address: admin.address, nonce: 'abcdefgh1234', issuedAtMs: 0, expiresAtMs: 1, ctx: { ...SITE, domain: 'a b' } })).toThrow()
    const u = new UserSessions({ verify: defaultVerify(async () => false) })
    expect((await u.challenge(admin.address, { ...SITE, domain: 'evil..example' })).ok).toBe(false)
  })
})

describe('a signature meant for another site', () => {
  const hand = (m: { domain?: string; chainId?: number; uri?: string }, nonce: string) =>
    createSiweMessage({ address: admin.address, chainId: m.chainId ?? 5042002, domain: m.domain ?? 'tactora.xyz', uri: m.uri ?? 'https://tactora.xyz', version: '1', nonce, statement: 'Sign in to the Tactora platform admin. This is not a transaction and costs nothing. The session lasts 8 hours.' })

  test('is refused: only the message the server issued opens a session', async () => {
    const s = new AdminSessions([admin.address])
    const c = s.challenge(admin.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    // The admin is shown a look-alike page that asks for a message naming itself, with the nonce it got from the real server.
    const forged = await admin.signMessage({ message: hand({ domain: 'tactora-login.example', uri: 'https://tactora-login.example' }, c.nonce) })
    expect(await s.login(admin.address, c.nonce, forged)).toMatchObject({ ok: false, code: 'SIGNATURE_INVALID' })
  })

  test('a message for the right site but another chain is refused too, and the real one works', async () => {
    const s = new AdminSessions([admin.address])
    const c = s.challenge(admin.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    expect(await s.login(admin.address, c.nonce, await admin.signMessage({ message: hand({ chainId: 1 }, c.nonce) }))).toMatchObject({ ok: false, code: 'SIGNATURE_INVALID' })
    // The wrong guess burned the challenge, even for the right signature: a new one is needed.
    expect(await s.login(admin.address, c.nonce, await admin.signMessage({ message: c.message }))).toMatchObject({ ok: false, code: 'CHALLENGE_INVALID' })
    const d = s.challenge(admin.address, SITE)
    if (!d.ok) throw new Error('no challenge')
    expect((await s.login(admin.address, d.nonce, await admin.signMessage({ message: d.message }))).ok).toBe(true)
  })
})
