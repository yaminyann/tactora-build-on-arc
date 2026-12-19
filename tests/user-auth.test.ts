import { describe, expect, test } from 'bun:test'
import { privateKeyToAccount } from 'viem/accounts'
import { defaultVerify, UserSessions } from '../server/user-auth'

const acct = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d')
const other = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a')
const SITE = { domain: 'tactora.xyz', uri: 'https://tactora.xyz', chainId: 5042002 }

function sessions(opts: { now?: () => number; onchain?: () => Promise<boolean> } = {}) {
  return new UserSessions({ now: opts.now, verify: defaultVerify(opts.onchain ?? (async () => false)) })
}

describe('visitor sign-in for the agent conversation', () => {
  test('a real wallet signature gives a session that verifies and belongs to that wallet', async () => {
    const s = sessions()
    const c = await s.challenge(acct.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    const sig = await acct.signMessage({ message: c.message })
    const r = await s.login(acct.address, c.nonce, sig)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect((await s.verify(r.token))?.address).toBe(acct.address.toLowerCase())
    expect(await s.verify('not-a-token')).toBeNull()
  })

  test('a signature from another wallet, and a reused challenge, are refused', async () => {
    const s = sessions()
    const c = await s.challenge(acct.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    const wrong = await other.signMessage({ message: c.message })
    expect((await s.login(acct.address, c.nonce, wrong)).ok).toBe(false)
    // The failed attempt burned the challenge, so even the right signature no longer works with it.
    const right = await acct.signMessage({ message: c.message })
    const again = await s.login(acct.address, c.nonce, right)
    expect(again.ok).toBe(false)
  })

  test('a challenge for one address cannot be used to sign in as another', async () => {
    const s = sessions()
    const c = await s.challenge(acct.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    const sig = await other.signMessage({ message: c.message })
    const r = await s.login(other.address, c.nonce, sig)
    expect(r.ok).toBe(false)
  })

  test('a smart-contract wallet is accepted when its own signature check says so, and refused when it says no', async () => {
    const longSig = `0x${'ab'.repeat(200)}`
    const yes = sessions({ onchain: async () => true })
    const c1 = await yes.challenge(acct.address, SITE)
    if (!c1.ok) throw new Error('no challenge')
    expect((await yes.login(acct.address, c1.nonce, longSig)).ok).toBe(true)
    const no = sessions({ onchain: async () => false })
    const c2 = await no.challenge(acct.address, SITE)
    if (!c2.ok) throw new Error('no challenge')
    expect((await no.login(acct.address, c2.nonce, longSig)).ok).toBe(false)
  })

  test('challenges and sessions expire, and sign-out ends a session', async () => {
    let t = 1_000_000
    const s = sessions({ now: () => t })
    const c = await s.challenge(acct.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    t += 6 * 60_000
    expect((await s.login(acct.address, c.nonce, await acct.signMessage({ message: c.message }))).ok).toBe(false)
    const c2 = await s.challenge(acct.address, SITE)
    if (!c2.ok) throw new Error('no challenge')
    const r = await s.login(acct.address, c2.nonce, await acct.signMessage({ message: c2.message }))
    if (!r.ok) throw new Error('login failed')
    await s.logout(r.token)
    expect(await s.verify(r.token)).toBeNull()
    const c3 = await s.challenge(acct.address, SITE)
    if (!c3.ok) throw new Error('no challenge')
    const r3 = await s.login(acct.address, c3.nonce, await acct.signMessage({ message: c3.message }))
    if (!r3.ok) throw new Error('login failed')
    t += 8 * 24 * 3_600_000
    expect(await s.verify(r3.token)).toBeNull()
  })

  test('a malformed address or signature never reaches the check', async () => {
    const s = sessions()
    expect((await s.challenge('nope', SITE)).ok).toBe(false)
    const c = await s.challenge(acct.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    expect((await s.login(acct.address, c.nonce, '0x1234')).ok).toBe(false)
  })
})

describe('one signature per week, and a restart does not sign anyone out', () => {
  const file = `${process.env.TEMP ?? '/tmp'}/tactora-user-sessions-${Date.now()}.json`

  async function login(s: UserSessions) {
    const c = await s.challenge(acct.address, SITE)
    if (!c.ok) throw new Error('no challenge')
    const r = await s.login(acct.address, c.nonce, await acct.signMessage({ message: c.message }))
    if (!r.ok) throw new Error('no login')
    return r
  }

  test('the default session lasts seven days', async () => {
    let t = 1_000_000
    const s = sessions({ now: () => t })
    const r = await login(s)
    expect(r.expiresAt - t).toBe(7 * 24 * 3_600_000)
    t += 6 * 24 * 3_600_000
    expect(await s.verify(r.token)).not.toBeNull()
    t += 2 * 24 * 3_600_000
    expect(await s.verify(r.token)).toBeNull()
  })

  test('a session survives a new process (file), and the file holds no usable token', async () => {
    const { readFileSync, rmSync } = await import('node:fs')
    const a = new UserSessions({ persistPath: file, verify: defaultVerify(async () => false) })
    const r = await login(a)
    const b = new UserSessions({ persistPath: file, verify: defaultVerify(async () => false) })
    expect((await b.verify(r.token))?.address).toBe(acct.address.toLowerCase())
    expect(readFileSync(file, 'utf8')).not.toContain(r.token)
    // Signing out removes it for the next process as well
    await b.logout(r.token)
    const c = new UserSessions({ persistPath: file, verify: defaultVerify(async () => false) })
    expect(await c.verify(r.token)).toBeNull()
    rmSync(file, { force: true })
  })

  test('an expired or damaged file is ignored, never trusted', async () => {
    const { writeFileSync, rmSync } = await import('node:fs')
    writeFileSync(file, '{not json')
    expect(await new UserSessions({ persistPath: file, verify: defaultVerify(async () => false) }).verify('x')).toBeNull()
    writeFileSync(file, JSON.stringify({ ['a'.repeat(64)]: { address: acct.address, expires: 1 } }))
    const s = new UserSessions({ persistPath: file, verify: defaultVerify(async () => false) })
    expect(await s.verify('anything')).toBeNull()
    rmSync(file, { force: true })
  })
})
