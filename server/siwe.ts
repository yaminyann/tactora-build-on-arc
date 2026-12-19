/**
 * The text a wallet signs to sign in, and the site it names.
 *
 * The message follows EIP-4361 (Sign-In with Ethereum). A wallet that knows the format shows who is asking ("tactora.xyz wants
 * you to sign in with your Ethereum account") and warns when that is not the page the request came from. That is what stops a
 * look-alike page from getting an admin to sign a message and then replaying it here: the page can ask the real server for a
 * challenge, but the message it gets names the real site, not the look-alike.
 *
 * The site a message names is never taken from the request alone. With ALLOWED_ORIGINS set it is the browser's own origin when that
 * is on the list (so www and the bare domain both work) and the first listed origin when there is no browser header; a browser on
 * any other origin is refused. Without the list, the admin sign-in works on a local host only (the list is the operator's statement
 * of which site is theirs), and the agent sign-in names whatever host asked.
 *
 * The chain id in the message is a label for the wallet. The session is not tied to one chain: the server gives the same access on
 * both networks, so nothing here refuses a wallet for being on the other one.
 */
import { createSiweMessage } from 'viem/siwe'
import type { Address } from 'viem'

export interface SignInContext {
  /** RFC 3986 authority: host and, when it is not the default, the port. */
  domain: string
  /** The origin the sign-in is for, for example https://tactora.xyz. */
  uri: string
  chainId: number
}

export interface SignInHeaders {
  origin: string | null
  referer: string | null
  host: string | null
}

export type SignInSite = { ok: true; ctx: Omit<SignInContext, 'chainId'> } | { ok: false; code: 'ORIGIN_NOT_ALLOWED' | 'ORIGIN_NOT_SET'; message: string }

/** `https://Tactora.xyz/path` becomes `https://tactora.xyz`. Anything that is not an http(s) URL is null. */
function originOf(value: string): string | null {
  try {
    const u = new URL(value)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : null
  } catch {
    return null
  }
}

/** localhost, any *.localhost name, 127.x.x.x and ::1, with or without a port. */
export function isLoopbackHost(authority: string): boolean {
  let host = authority.trim().toLowerCase()
  const bracketed = /^\[([^\]]*)\](?::\d+)?$/.exec(host)
  if (bracketed) host = bracketed[1]
  else if (host.split(':').length === 2) host = host.split(':')[0] // host:port (a bare IPv6 address has more colons)
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host)
}

/**
 * The site a sign-in message is written for, or the reason to refuse. The origin the browser reports is Origin, or the page's origin
 * from Referer when a same-origin GET carries no Origin. A non-browser client can send either one freely, which is why the message
 * (what the wallet shows) names the configured site and not the sender's claim.
 */
export function signInSite(allowed: readonly string[], h: SignInHeaders, opts: { requireConfigured: boolean }): SignInSite {
  const list = allowed.map(originOf).filter((o): o is string => o !== null)
  // A header that is present but not a web origin (Origin: null from a sandboxed frame, a file page) is a mismatch, not "no header".
  const seen = h.origin ? (originOf(h.origin) ?? 'invalid') : h.referer ? (originOf(h.referer) ?? 'invalid') : null
  const site = (origin: string) => ({ ok: true as const, ctx: { domain: new URL(origin).host, uri: origin } })

  if (list.length > 0) {
    if (seen === null) return site(list[0])
    if (seen === 'invalid' || !list.includes(seen)) {
      return { ok: false, code: 'ORIGIN_NOT_ALLOWED', message: 'This site is not allowed to ask for a sign-in. Open the app from its own address.' }
    }
    return site(seen)
  }

  if (opts.requireConfigured) {
    const hosts = [h.host, seen && seen !== 'invalid' ? new URL(seen).host : null].filter((x): x is string => Boolean(x))
    if (seen === 'invalid' || hosts.length === 0 || !hosts.every(isLoopbackHost)) {
      return { ok: false, code: 'ORIGIN_NOT_SET', message: 'The admin wallet sign-in needs ALLOWED_ORIGINS set to this site\'s public origin (for example https://tactora.xyz). It is open on a local host only until then.' }
    }
  }
  if (seen && seen !== 'invalid') return site(seen)
  const host = h.host?.trim()
  return site(host ? `http://${host}` : 'http://localhost')
}

/** The EIP-4361 text. Throws when a field is not valid for the format (for example a host that is not a domain name). */
export function signInMessage(p: { statement: string; address: string; nonce: string; issuedAtMs: number; expiresAtMs: number; ctx: SignInContext }): string {
  return createSiweMessage({
    address: p.address as Address,
    chainId: p.ctx.chainId,
    domain: p.ctx.domain,
    uri: p.ctx.uri,
    version: '1',
    nonce: p.nonce,
    statement: p.statement,
    issuedAt: new Date(p.issuedAtMs),
    expirationTime: new Date(p.expiresAtMs),
  })
}
