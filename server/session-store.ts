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
