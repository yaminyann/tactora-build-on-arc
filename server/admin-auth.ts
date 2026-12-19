/**
 * Wallet sign-in for platform admins.
 *
 * A platform admin is a wallet listed in PLATFORM_ADMIN_ADDRESSES. To get access the wallet signs a one-time message
 * (no transaction, no gas); the server checks the signature, then hands back a random session token that the browser
 * sends as `Authorization: Bearer ...`. ADMIN_TOKEN keeps working next to it as the break-glass key.
 *
 * Only plain wallets (EOAs: MetaMask, Rabby, a hardware wallet) can sign in. A smart-contract wallet, including the
 * passkey wallet, does not produce a signature that can be checked without an onchain call, so it is not accepted
 * here. That is deliberate: admin access should sit on a key you control and can store offline.
 *
 * The message is EIP-4361 (see siwe.ts): it names the site, the address and the chain, so a wallet can show who is asking and a
 * look-alike page cannot pass off a signature meant for another site.
 *
 * Sessions live in memory: a restart signs everyone out, which is the safe direction. With a `store` (Redis) they
 * also live there, so several API replicas share them and a restart does not sign admins out. Tokens are stored
 * hashed, never in the clear.
 */
import { createHash, randomBytes } from 'node:crypto'
import { isAddress, recoverMessageAddress, type Hex } from 'viem'
import { signInMessage, type SignInContext } from './siwe'

export interface AdminAddresses {
  addresses: string[]
  problems: string[]
}

/** Parses the comma-separated list. Anything that is not a valid address is reported, never silently trusted. */
export function parseAdminAddresses(raw: string | undefined): AdminAddresses {
  const addresses: string[] = []
  const problems: string[] = []
  for (const part of (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    if (!isAddress(part, { strict: false })) {
      problems.push(`PLATFORM_ADMIN_ADDRESSES contains an invalid address: ${part.slice(0, 12)}...`)
      continue
    }
    const a = part.toLowerCase()
    if (!addresses.includes(a)) addresses.push(a)
  }
  return { addresses, problems }
}

export function challengeMessage(address: string, nonce: string, issuedAtMs: number, ctx: SignInContext, challengeTtlMs: number, sessionTtlMs: number): string {
  const hours = Math.max(1, Math.round(sessionTtlMs / 3_600_000))
  return signInMessage({
    statement: `Sign in to the Tactora platform admin. This is not a transaction and costs nothing. The session lasts ${hours} hour${hours === 1 ? '' : 's'}.`,
    address,
    nonce,
    issuedAtMs,
    expiresAtMs: issuedAtMs + challengeTtlMs,
    ctx,
  })
}

export type LoginResult =
  | { ok: true; token: string; address: string; expiresAt: number }
  | { ok: false; code: 'CHALLENGE_INVALID' | 'SIGNATURE_INVALID'; message: string }

export type ChallengeResult = { ok: true; message: string; nonce: string } | { ok: false; code: 'SITE_INVALID'; message: string }

/** Where sessions and sign-in challenges are kept when more than one process must agree. */
export interface SessionStore {
  putChallenge(nonce: string, value: { address: string; message: string; expires: number }, ttlMs: number): Promise<void>
  takeChallenge(nonce: string): Promise<{ address: string; message: string; expires: number } | null>
  putSession(hash: string, value: { address: string; expires: number }, ttlMs: number): Promise<void>
  getSession(hash: string): Promise<{ address: string; expires: number } | null>
  delSession(hash: string): Promise<void>
}

interface Options {
  store?: SessionStore
  challengeTtlMs?: number
  sessionTtlMs?: number
  now?: () => number
  /** Replaceable so tests need no real signature. */
  recover?: (message: string, signature: Hex) => Promise<string>
}

const MAX_PENDING = 500
/** What a wallet is told when it cannot sign in, whatever the reason (a wrong signature, or not an admin). */
export const REFUSED = 'This wallet could not be signed in to the admin.'
const MAX_SESSIONS = 200

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

export class AdminSessions {
  private readonly admins: Set<string>
  private readonly challenges = new Map<string, { address: string; message: string; expires: number }>()
  private readonly sessions = new Map<string, { address: string; expires: number }>()
  private readonly challengeTtl: number
  private readonly sessionTtl: number
  private readonly now: () => number
  private readonly recover: (message: string, signature: Hex) => Promise<string>
  private readonly store?: SessionStore

  constructor(admins: readonly string[], opts: Options = {}) {
    this.store = opts.store
    this.admins = new Set(admins.map((a) => a.toLowerCase()))
    this.challengeTtl = opts.challengeTtlMs ?? 5 * 60_000
    this.sessionTtl = opts.sessionTtlMs ?? 8 * 3_600_000
    this.now = opts.now ?? Date.now
    this.recover = opts.recover ?? ((message, signature) => recoverMessageAddress({ message, signature }))
  }

  get configured(): boolean {
    return this.admins.size > 0
  }

  isAdmin(address: string | null | undefined): boolean {
    return Boolean(address && this.admins.has(address.toLowerCase()))
  }

  private prune(): void {
    const t = this.now()
    for (const [k, v] of this.challenges) if (v.expires <= t) this.challenges.delete(k)
    for (const [k, v] of this.sessions) if (v.expires <= t) this.sessions.delete(k)
    // A flood of requests cannot grow memory without bound: the oldest entries go first.
    while (this.challenges.size > MAX_PENDING) this.challenges.delete(this.challenges.keys().next().value as string)
    while (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value as string)
  }

  /**
   * `ctx` is the site and chain the message names (siwe.ts decides them from the request and the configuration). A challenge is written for
   * any address: whether it is an admin is only decided when a signature comes back, and a wallet that is not one gets the same refusal
   * as a wrong signature, so nobody can ask this server which addresses are admins.
   */
  challenge(address: string, ctx: SignInContext): ChallengeResult {
    this.prune()
    const nonce = randomBytes(16).toString('hex')
    let message: string
    try {
      message = challengeMessage(address.toLowerCase(), nonce, this.now(), ctx, this.challengeTtl, this.sessionTtl)
    } catch {
      return { ok: false, code: 'SITE_INVALID', message: 'The sign-in message could not be written for this site.' }
    }
    this.challenges.set(nonce, { address: address.toLowerCase(), message, expires: this.now() + this.challengeTtl })
    return { ok: true, message, nonce }
  }

  /** Like challenge(), and also records it in the shared store so another replica can finish the sign-in. */
  async challengeAsync(address: string, ctx: SignInContext): Promise<ChallengeResult> {
    const c = this.challenge(address, ctx)
    if (c.ok && this.store) {
      const pending = this.challenges.get(c.nonce)
      if (pending) await this.store.putChallenge(c.nonce, pending, this.challengeTtl)
    }
    return c
  }

  /** A challenge works once: it is removed before the signature is checked, so a wrong guess burns it. */
  async login(address: string, nonce: string, signature: string): Promise<LoginResult> {
    let pending = this.challenges.get(nonce)
    this.challenges.delete(nonce)
    // With a shared store the store alone decides: GETDEL is atomic, so a challenge works once across every replica
    // (a local copy of one that another replica already used must not count).
    if (this.store) pending = (await this.store.takeChallenge(nonce)) ?? undefined
    if (!pending || pending.expires <= this.now() || pending.address !== address.toLowerCase()) {
      return { ok: false, code: 'CHALLENGE_INVALID', message: 'The sign-in request expired. Start again.' }
    }
    if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return { ok: false, code: 'SIGNATURE_INVALID', message: 'That is not a wallet signature.' }
    let signer: string
    try {
      signer = (await this.recover(pending.message, signature as Hex)).toLowerCase()
    } catch {
      return { ok: false, code: 'SIGNATURE_INVALID', message: 'The signature could not be read.' }
    }
    // One answer for a signature that does not match and for a wallet that is not an admin: the two must not be told apart.
    if (signer !== pending.address || !this.isAdmin(signer)) return { ok: false, code: 'SIGNATURE_INVALID', message: REFUSED }
    this.prune()
    const token = randomBytes(32).toString('hex')
    const expiresAt = this.now() + this.sessionTtl
    this.sessions.set(hashToken(token), { address: signer, expires: expiresAt })
    if (this.store) await this.store.putSession(hashToken(token), { address: signer, expires: expiresAt }, this.sessionTtl)
    return { ok: true, token, address: signer, expiresAt }
  }

  /**
   * Without a store this is verify(). With one, the store alone decides (one cheap GET), so a logout on any replica
   * takes effect on all of them at once and a session made elsewhere is accepted here.
   */
  async verifyAsync(token: string | null | undefined): Promise<{ address: string; expiresAt: number } | null> {
    if (!this.store) return this.verify(token)
    if (!token) return null
    const rec = await this.store.getSession(hashToken(token))
    if (!rec || rec.expires <= this.now() || !this.isAdmin(rec.address)) {
      this.sessions.delete(hashToken(token))
      return null
    }
    this.sessions.set(hashToken(token), rec)
    return { address: rec.address, expiresAt: rec.expires }
  }

  async logoutAsync(token: string | null | undefined): Promise<void> {
    this.logout(token)
    if (token && this.store) await this.store.delSession(hashToken(token))
  }

  verify(token: string | null | undefined): { address: string; expiresAt: number } | null {
    if (!token) return null
    const s = this.sessions.get(hashToken(token))
    if (!s) return null
    if (s.expires <= this.now()) {
      this.sessions.delete(hashToken(token))
      return null
    }
    // Removing an admin from the list takes effect at once, not at session expiry.
    if (!this.isAdmin(s.address)) return null
    return { address: s.address, expiresAt: s.expires }
  }

  logout(token: string | null | undefined): void {
    if (token) this.sessions.delete(hashToken(token))
  }
}

/** The token part of an `Authorization: Bearer` header, or null. */
export function bearerToken(authorization: string | null): string | null {
  return authorization?.startsWith('Bearer ') ? authorization.slice(7).trim() || null : null
}
