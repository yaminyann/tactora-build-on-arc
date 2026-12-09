/**
 * Retry rules for every read the app makes (prices, balances, orders, quotes, market data).
 *
 * A rate limit (HTTP 429, "Request exceeds defined limit", "too many requests") or a server hiccup (5xx, a dropped connection, a
 * timeout) is worth another try after a pause that grows and is randomised, so a thousand open tabs do not come back in the same
 * second. A refusal that will not change (a 4xx, a contract revert, bad input) is not retried: the user sees it at once.
 */

const TRANSIENT_TEXT = /rate.?limit|too many requests|exceeds defined limit|limit exceeded|timed? ?out|timeout|network|failed to fetch|fetch failed|econnreset|econnrefused|enotfound|socket|temporar|unavailable|bad gateway|gateway time|overloaded|try again|-32005|-32014|-32603/i

/** The HTTP status carried by an error, when it has one. */
export function statusOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null
  const e = error as { status?: unknown; statusCode?: unknown; response?: { status?: unknown }; cause?: unknown }
  for (const v of [e.status, e.statusCode, e.response?.status]) if (typeof v === 'number' && v >= 100 && v < 600) return v
  const message = (error as { message?: unknown }).message
  const m = typeof message === 'string' ? /\b(?:HTTP|status)[ :]*([1-5][0-9]{2})\b/i.exec(message) : null
  if (m) return Number(m[1])
  return e.cause ? statusOf(e.cause) : null
}

/** True when trying again may work. */
export function isTransient(error: unknown): boolean {
  const status = statusOf(error)
  if (status !== null) return status === 408 || status === 425 || status === 429 || status >= 500
  const text = error instanceof Error ? `${error.name} ${error.message}` : typeof error === 'string' ? error : ''
  return TRANSIENT_TEXT.test(text)
}

/** Seconds a server asked us to wait (a `retryAfter` number on the error), when it said. */
function retryAfterMs(error: unknown): number | null {
  const v = (error as { retryAfter?: unknown } | null)?.retryAfter
  return typeof v === 'number' && v > 0 && v < 120 ? v * 1000 : null
}

export const MAX_RETRIES = 3

/** react-query's `retry`: up to three more tries, only for transient errors. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  return failureCount < MAX_RETRIES && isTransient(error)
}

/** react-query's `retryDelay`: 1 s, 2 s, 4 s (at most 15 s) with full jitter between half of that and all of it; a server's own `retryAfter` wins. */
export function retryDelay(failureCount: number, error?: unknown, rand: () => number = Math.random): number {
  const asked = retryAfterMs(error)
  if (asked !== null) return asked
  const ceiling = Math.min(15_000, 1_000 * 2 ** failureCount)
  return Math.floor(ceiling / 2 + (rand() * ceiling) / 2)
}
