/**
 * Wallet sign-in for the Agent conversation.
 *
 * The chat history belongs to a wallet, so the server must know the visitor controls it before it returns or stores a message.
 * The wallet signs a one-time message (no transaction, no gas); the server checks the signature and hands back a random session
 * token that the browser sends as `Authorization: Bearer ...` and keeps for the tab. Tokens are stored hashed.
 *
 * Unlike the admin sign-in, this one accepts smart-contract wallets too (the passkey wallet): when the signature is not from
 * the address itself, the check falls back to the contract's own signature validation (ERC-1271), which viem does through
 * `verifyMessage` on a public client. A wallet that is not deployed yet is checked with the ERC-6492 wrapper.
 *
 * A session lasts a week, so a trader signs once and the Agent stays open across tabs, reloads and days. Sessions live in memory, and also in
 * the shared store (Redis) when there is one, so API replicas agree. Without Redis they are kept in a small file (only the hash of each token
 * and the address, never the token itself), so restarting the server does not ask everyone to sign again.
 */
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { recoverMessageAddress, type Hex } from 'viem'
import type { SessionStore } from './admin-auth'
import { signInMessage, type SignInContext } from './siwe'

/** EIP-4361, like the admin sign-in (see siwe.ts): the wallet shows which site is asking. */
export function userChallengeMessage(address: string, nonce: string, issuedAtMs: number, ctx: SignInContext, challengeTtlMs: number): string {
  return signInMessage({
    statement: 'Sign in to Tactora so your agent conversation can be kept for you. This is not a transaction and costs nothing.',
    address,
    nonce,
    issuedAtMs,
    expiresAtMs: issuedAtMs + challengeTtlMs,
    ctx,
  })
}

export type UserLogin = { ok: true; token: string; address: string; expiresAt: number } | { ok: false; code: 'CHALLENGE_INVALID' | 'SIGNATURE_INVALID'; message: string }

interface Options {
  store?: SessionStore
  challengeTtlMs?: number
  sessionTtlMs?: number
  now?: () => number
  /** Where to keep sessions when there is no shared store, so a restart does not sign everyone out. */
  persistPath?: string
  /** True when `signature` proves control of `address` for `message`. Replaceable so tests need no real signature. */
  verify?: (address: string, message: string, signature: Hex, chainId?: number) => Promise<boolean>
}

const MAX_PENDING = 2_000
const MAX_SESSIONS = 5_000
/** Seven days: one signature per week per browser. */
export const DEFAULT_SESSION_TTL_MS = 7 * 24 * 3_600_000
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex')

/** The default check: the address's own signature first (no network call), then the wallet contract's (ERC-1271 or ERC-6492). */
export function defaultVerify(onchain: (address: string, message: string, signature: Hex, chainId?: number) => Promise<boolean>) {
  return async (address: string, message: string, signature: Hex, chainId?: number): Promise<boolean> => {
    if (/^0x[0-9a-fA-F]{130}$/.test(signature)) {
      try {
        if ((await recoverMessageAddress({ message, signature })).toLowerCase() === address.toLowerCase()) return true
      } catch {
        /* not a plain signature: try the contract check */
      }
    }
    try {
      return await onchain(address, message, signature, chainId)
    } catch {
      return false
    }
  }
}

export class UserSessions {
  private readonly challenges = new Map<string, { address: string; message: string; expires: number }>()
  private readonly sessions = new Map<string, { address: string; expires: number }>()
  private readonly challengeTtl: number
  private readonly sessionTtl: number
  private readonly now: () => number
  private readonly verifySig: NonNullable<Options['verify']>
  private readonly store?: SessionStore
  private readonly persistPath?: string

  constructor(opts: Options & { verify: NonNullable<Options['verify']> }) {
    this.store = opts.store
    this.challengeTtl = opts.challengeTtlMs ?? 5 * 60_000
    this.sessionTtl = opts.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS
    this.now = opts.now ?? Date.now
    this.verifySig = opts.verify
    // A shared store already keeps sessions; the file is only for a single process.
    this.persistPath = opts.store ? undefined : opts.persistPath
    this.load()
  }

  private load(): void {
    if (!this.persistPath || !existsSync(this.persistPath)) return
    try {
      const raw = JSON.parse(readFileSync(this.persistPath, 'utf8')) as Record<string, { address?: unknown; expires?: unknown }>
      const t = this.now()
      for (const [hash, v] of Object.entries(raw)) {
        if (/^[0-9a-f]{64}$/.test(hash) && typeof v?.address === 'string' && ADDRESS.test(v.address) && typeof v.expires === 'number' && v.expires > t) this.sessions.set(hash, { address: v.address.toLowerCase(), expires: v.expires })
      }
    } catch {
      /* an unreadable file only means everyone signs in once more */
    }
  }

  private save(): void {
    if (!this.persistPath) return
    try {
      mkdirSync(path.dirname(this.persistPath), { recursive: true })
      const tmp = `${this.persistPath}.tmp`
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.sessions)), { mode: 0o600 })
      renameSync(tmp, this.persistPath)
    } catch {
      /* the session still works until the process restarts */
    }
  }

  private prune(): void {
    const t = this.now()
    for (const [k, v] of this.challenges) if (v.expires <= t) this.challenges.delete(k)
    for (const [k, v] of this.sessions) if (v.expires <= t) this.sessions.delete(k)
    while (this.challenges.size > MAX_PENDING) this.challenges.delete(this.challenges.keys().next().value as string)
    while (this.sessions.size > MAX_SESSIONS) this.sessions.delete(this.sessions.keys().next().value as string)
  }

  async challenge(address: string, ctx: SignInContext): Promise<{ ok: true; message: string; nonce: string } | { ok: false; message: string }> {
    if (!ADDRESS.test(address)) return { ok: false, message: 'That is not a wallet address.' }
    this.prune()
    const a = address.toLowerCase()
    const nonce = randomBytes(16).toString('hex')
    let message: string
    try {
      message = userChallengeMessage(a, nonce, this.now(), ctx, this.challengeTtl)
    } catch {
      return { ok: false, message: 'The sign-in message could not be written for this site.' }
    }
    const rec = { address: a, message, expires: this.now() + this.challengeTtl }
    this.challenges.set(nonce, rec)
    if (this.store) await this.store.putChallenge(nonce, rec, this.challengeTtl)
    return { ok: true, message, nonce }
  }

  /** A challenge works once: it is removed before the signature is checked, so a wrong guess burns it. */
  async login(address: string, nonce: string, signature: string, chainId?: number): Promise<UserLogin> {
    let pending = this.challenges.get(nonce)
    this.challenges.delete(nonce)
    if (this.store) pending = (await this.store.takeChallenge(nonce)) ?? undefined
    if (!pending || pending.expires <= this.now() || pending.address !== address.toLowerCase()) {
      return { ok: false, code: 'CHALLENGE_INVALID', message: 'The sign-in request expired. Start again.' }
    }
    // A smart-wallet signature is longer than 65 bytes, so only the shape of hex is checked here.
    if (!/^0x[0-9a-fA-F]{130,4000}$/.test(signature)) return { ok: false, code: 'SIGNATURE_INVALID', message: 'That is not a wallet signature.' }
    let valid = false
    try {
      valid = await this.verifySig(pending.address, pending.message, signature as Hex, chainId)
    } catch {
      valid = false
    }
    if (!valid) return { ok: false, code: 'SIGNATURE_INVALID', message: 'The signature does not match this wallet.' }
    this.prune()
    const token = randomBytes(32).toString('hex')
    const expiresAt = this.now() + this.sessionTtl
    this.sessions.set(hashToken(token), { address: pending.address, expires: expiresAt })
    if (this.store) await this.store.putSession(hashToken(token), { address: pending.address, expires: expiresAt }, this.sessionTtl)
    this.save()
    return { ok: true, token, address: pending.address, expiresAt }
  }

  /** The wallet a token belongs to, or null. With a shared store the store decides, so a sign-out anywhere counts everywhere. */
  async verify(token: string | null | undefined): Promise<{ address: string; expiresAt: number } | null> {
    if (!token) return null
    const h = hashToken(token)
    if (this.store) {
      const rec = await this.store.getSession(h)
      if (!rec || rec.expires <= this.now()) {
        this.sessions.delete(h)
        return null
      }
      this.sessions.set(h, rec)
      return { address: rec.address, expiresAt: rec.expires }
    }
    const s = this.sessions.get(h)
    if (!s) return null
    if (s.expires <= this.now()) {
      this.sessions.delete(h)
      return null
    }
    return { address: s.address, expiresAt: s.expires }
  }

  async logout(token: string | null | undefined): Promise<void> {
    if (!token) return
    this.sessions.delete(hashToken(token))
    if (this.store) await this.store.delSession(hashToken(token))
    this.save()
  }
}
