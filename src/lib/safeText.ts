/**
 * Text that is safe to show a user or to put in a log line that may be copied into a bug report.
 *
 * Error messages from RPC libraries often carry the full request URL (an API key can sit in its path or query), the raw call data, and
 * sometimes a stack. None of that belongs on screen. This keeps the sentence and drops those parts.
 */

const URL_RE = /\b(?:https?|wss?):\/\/[^\s"'<>)]+/gi
/** 32 bytes of hex (a private key or a hash) with or without 0x. A transaction hash is public, but telling it apart from a key is not possible here. */
const KEY_RE = /\b(?:0x)?[0-9a-fA-F]{64}\b/g
/** Long hex (call data, signatures). */
const BLOB_RE = /0x[0-9a-fA-F]{72,}/g
const STACK_RE = /\n\s+at\s.+/g
const BEARER_RE = /\b(?:bearer|token|api[_-]?key|apikey|secret|password)\b\s*[:=]?\s*["']?[A-Za-z0-9._~+/=-]{12,}/gi

export function safeText(input: unknown, max = 240): string {
  const raw = input instanceof Error ? input.message : typeof input === 'string' ? input : ''
  if (!raw) return 'Something went wrong. Please try again.'
  let t = raw
    .replace(STACK_RE, '')
    .replace(URL_RE, (u) => {
      try {
        return new URL(u).origin
      } catch {
        return '[link]'
      }
    })
    .replace(BLOB_RE, '0x...')
    .replace(KEY_RE, '[hidden]')
    .replace(BEARER_RE, '[hidden]')
  t = t.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 3)}...` : t
}
