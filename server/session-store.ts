/** Redis-backed admin sessions and sign-in challenges, so replicas agree and a restart does not log admins out. */
import type { SessionStore } from './admin-auth'
import { delKey, getJson, rkey, setJson, takeJson } from './redis'

export const redisSessionStore: SessionStore = {
  putChallenge: (nonce, value, ttlMs) => setJson(rkey('adm', 'ch', nonce), value, ttlMs),
  takeChallenge: (nonce) => takeJson(rkey('adm', 'ch', nonce)),
  putSession: (hash, value, ttlMs) => setJson(rkey('adm', 'sess', hash), value, ttlMs),
  getSession: (hash) => getJson(rkey('adm', 'sess', hash)),
  delSession: (hash) => delKey(rkey('adm', 'sess', hash)),
}

/** The same, for the visitors' agent sign-in (a separate key space, so an admin session and a visitor session never mix). */
export const redisUserSessionStore: SessionStore = {
  putChallenge: (nonce, value, ttlMs) => setJson(rkey('usr', 'ch', nonce), value, ttlMs),
  takeChallenge: (nonce) => takeJson(rkey('usr', 'ch', nonce)),
  putSession: (hash, value, ttlMs) => setJson(rkey('usr', 'sess', hash), value, ttlMs),
  getSession: (hash) => getJson(rkey('usr', 'sess', hash)),
  delSession: (hash) => delKey(rkey('usr', 'sess', hash)),
}
