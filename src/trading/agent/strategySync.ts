/**
 * The strategy store's link to the backend database (`/api/strategies`).
 *
 * The browser copy stays the working copy (instant, and it works with no backend). When a wallet is signed in, every change is also
 * sent to the database, and the database is read on sign-in so a second device or a cleared browser finds the same strategies.
 * A strategy is only ever data: no key, signature or permission is sent.
 *
 *   - last write wins by `updatedAt`, on both sides, so an old copy never replaces a newer one
 *   - saves are idempotent (the same copy again changes nothing) and log lines carry an id, so retries are harmless
 *   - a failed call keeps the change queued and tries again with a growing pause
 */
/** The kinds of line the backend accepts (the same list as server/strategy-store.ts). */
export type LogKind = 'created' | 'saved' | 'activation_requested' | 'activated' | 'activation_failed' | 'paused' | 'resumed' | 'cancelled' | 'completed' | 'order_linked' | 'execution' | 'error' | 'note'

export type SyncState = 'off' | 'syncing' | 'synced' | 'offline'

export interface RemoteStrategy {
  id: string
  chainId: number
  status: string
  name: string
  strategy: unknown
  createdAt: number
  updatedAt: number
}

export interface RemotePage {
  items: RemoteStrategy[]
  page: number
  pages: number
  total: number
  perPage: number
  counts: Record<string, number>
  removed: { id: string; updatedAt: number }[]
}

export interface LogLine {
  id: string
  strategyId: string
  kind: LogKind
  message: string
  meta: Record<string, unknown>
  createdAt: number
}

export interface RemoteLogPage {
  logs: (LogLine & { chainId: number })[]
  page: number
  pages: number
  total: number
  perPage: number
}

export type CallResult<T> = { ok: true; data: T } | { ok: false; kind: 'auth' | 'no-storage' | 'offline' }

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

/** Small client for the routes. `fetcher` is replaceable so the tests run without a server. */
export function strategyApi(fetcher: Fetcher = (input, init) => fetch(input, init)) {
  async function call<T>(path: string, token: string, init: RequestInit = {}): Promise<CallResult<T>> {
    try {
      const res = await fetcher(`/api/strategies${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) }, signal: init.signal ?? AbortSignal.timeout(15_000) })
      if (res.status === 401) return { ok: false, kind: 'auth' }
      if (res.status === 503) return { ok: false, kind: 'no-storage' }
      if (!res.ok && res.status !== 409 && res.status !== 404) return { ok: false, kind: 'offline' }
      return { ok: true, data: (await res.json()) as T }
    } catch {
      return { ok: false, kind: 'offline' }
    }
  }
  return {
    list: (token: string, chainId: number, o: { status?: string; page?: number; limit?: number } = {}) => call<RemotePage>(`?chainId=${chainId}&page=${o.page ?? 1}&limit=${o.limit ?? 50}${o.status && o.status !== 'all' ? `&status=${encodeURIComponent(o.status)}` : ''}`, token),
    save: (token: string, chainId: number, strategies: unknown[]) => call<{ results: Record<string, 'saved' | 'unchanged' | 'stale' | 'foreign'> }>('', token, { method: 'POST', body: JSON.stringify({ chainId, strategies }) }),
    remove: (token: string, id: string) => call<{ outcome: string }>(`/${encodeURIComponent(id)}`, token, { method: 'DELETE' }),
    appendLogs: (token: string, chainId: number, logs: Pick<LogLine, 'id' | 'strategyId' | 'kind' | 'message' | 'meta'>[]) => call<{ saved: number; refused: number }>('/logs', token, { method: 'POST', body: JSON.stringify({ chainId, logs }) }),
    logs: (token: string, chainId: number, o: { strategyId?: string; page?: number; limit?: number } = {}) => call<RemoteLogPage>(`/logs?chainId=${chainId}&page=${o.page ?? 1}&limit=${o.limit ?? 10}${o.strategyId ? `&strategyId=${encodeURIComponent(o.strategyId)}` : ''}`, token),
  }
}

/** The pause before the next try after `n` failures in a row: 2 s, 4 s, 8 s ... at most 2 minutes, with a little jitter. */
export function syncRetryDelay(n: number, rand: () => number = Math.random): number {
  const base = Math.min(120_000, 2_000 * 2 ** Math.max(0, n - 1))
  return Math.floor(base + rand() * Math.min(base, 2_000))
}
