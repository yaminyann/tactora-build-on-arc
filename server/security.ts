/**
 * Request-trust helpers for the backend. Kept free of Bun/Node globals other than node:crypto
 * so they can be unit tested.
 */
import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Resolves the caller's address for rate limiting.
 *
 * `x-forwarded-for` is attacker-controlled unless a proxy you operate appends to it, so it is
 * only read when `trustedHops` > 0 (the number of proxies in front of this process). The client
 * address is then the entry `trustedHops` from the right, which is the one your outermost trusted
 * proxy recorded; anything the client put further left is ignored.
 */
export function resolveClientIp(forwardedFor: string | null, socketIp: string | undefined, trustedHops: number): string {
  if (trustedHops > 0 && forwardedFor) {
    const parts = forwardedFor
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean)
    const picked = parts[parts.length - trustedHops]
    if (picked) return picked
  }
  return socketIp || 'local'
}

/**
 * The part of a client address that one network operator controls, for a limit that must not be dodged by changing address:
 * an IPv4 address as it is (an IPv4-mapped IPv6 address becomes its IPv4 form), an IPv6 address as its /64, because one subscriber
 * is normally given a whole /64 and every address inside it is the same client. Anything that is not an IP address ('local') is kept.
 */
export function clientNetwork(ip: string): string {
  const s = ip.trim().toLowerCase().split('%')[0]
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s)
  if (mapped) return mapped[1]
  if (!s.includes(':')) return s.slice(0, 64)
  const halves = s.split('::')
  if (halves.length > 2) return s.slice(0, 64)
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const groups = halves.length === 2 ? [...head, ...Array<string>(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return s.slice(0, 64)
  return `${groups.slice(0, 4).map((g) => g.padStart(4, '0')).join(':')}::/64`
}

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '').toLowerCase()
}

/**
 * Browser-origin gate. Empty `allowed` disables the check. A request passes when its Origin, or
 * failing that its Referer's origin, is on the list. Non-browser clients can forge these headers,
 * so this reduces casual abuse only; the per-IP and global budgets are the real protection.
 */
export function originAllowed(origin: string | null, referer: string | null, allowed: readonly string[]): boolean {
  if (allowed.length === 0) return true
  const list = allowed.map(normalizeOrigin)
  if (origin) return list.includes(normalizeOrigin(origin))
  if (referer) {
    try {
      return list.includes(normalizeOrigin(new URL(referer).origin))
    } catch {
      return false
    }
  }
  return false
}

export function parseList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
}

/** Constant-time bearer token check. An unset or empty token never matches. */
export function bearerMatches(authorization: string | null, token: string | undefined): boolean {
  if (!token || !authorization?.startsWith('Bearer ')) return false
  const given = createHash('sha256').update(authorization.slice(7)).digest()
  const expected = createHash('sha256').update(token).digest()
  return timingSafeEqual(given, expected)
}

export function isLoopback(ip: string | undefined): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
}

/**
 * Operator access (detailed /health, /metrics). With ADMIN_TOKEN set, only a matching bearer token
 * passes. Without one, only a direct loopback connection passes, and a request carrying
 * `x-forwarded-for` is treated as proxied, so a local reverse proxy does not open it to the world.
 * Set ADMIN_TOKEN in any deployed environment.
 */
export function isOperator(headers: Headers, socketIp: string | undefined, adminToken: string | undefined): boolean {
  if (adminToken) return bearerMatches(headers.get('authorization'), adminToken)
  return isLoopback(socketIp) && !headers.has('x-forwarded-for')
}

/** Removes URLs (RPC endpoints can carry tokens) and 32-byte hex strings from text shown to clients. */
export function redactSecrets(text: string): string {
  return text.replace(/(?:https?|wss?):\/\/\S+/gi, '[url]').replace(/0x[0-9a-fA-F]{64}/g, '[redacted]')
}
