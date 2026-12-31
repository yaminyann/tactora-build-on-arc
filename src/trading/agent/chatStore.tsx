/**
 * The Agent conversation for the whole app. It lives above the pages, so leaving the Agent for Trade, Orders or the Dashboard and
 * coming back finds the same thread, scroll-free and without a reload.
 *
 * One continuous thread per wallet, kept by the backend (`/api/chat`):
 *   - opening the Agent loads the newest 30 messages; "Load older messages" adds 30 more each time;
 *   - every message is saved as it is written (in order, retried if the network drops) and never deleted;
 *   - the wallet signs one plain message to prove it owns the thread (no transaction, no gas). The session token lasts a week and
 *     is kept in this browser (all tabs, across reloads), so the trader signs once, not on every visit. Disconnecting the wallet
 *     forgets it. If the trader declines or the backend has no database, the conversation still works and
 *     stays in memory for this visit: the page says so and offers to save it.
 *
 * Browsing wallets: each address has its own thread in memory, so switching wallets never shows someone else's messages.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useAccount, useSignMessage } from 'wagmi'
import { newId, statusRow, toStored, contextOf, type Msg, type NewMsg, type StoredMessage } from './messages'

export const FIRST_PAGE = 30
export const OLDER_PAGE = 30

type Mode = 'idle' | 'loading' | 'cloud' | 'needs-sign-in' | 'local'
type LocalReason = 'declined' | 'no-storage' | 'offline' | null

interface Thread {
  messages: Msg[]
  /** Cursor of the next older page, or null when everything is loaded. */
  next: string | null
  mode: Mode
  reason: LocalReason
  loadingOlder: boolean
  /** Rows written but not yet saved, oldest first. */
  unsent: { id: string; role: 'user' | 'agent'; content: string; metadata: Record<string, unknown> }[]
}

const empty = (): Thread => ({ messages: [], next: null, mode: 'idle', reason: null, loadingOlder: false, unsent: [] })

// ---------- backend calls ----------

const TOKEN_KEY = 'tactora-chat-sessions-v2'
const LEGACY_KEY = 'tactora-chat-session'

interface Saved {
  token: string
  expiresAt: number
}

/** One saved session per wallet address (lower case), kept in this browser so a new tab or a reload does not ask for a signature again. */
function readAll(): Record<string, Saved> {
  const out: Record<string, Saved> = {}
  try {
    const raw = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? '{}') as Record<string, Partial<Saved>>
    for (const [a, s] of Object.entries(raw ?? {})) if (typeof s?.token === 'string' && typeof s.expiresAt === 'number' && s.expiresAt > Date.now()) out[a] = { token: s.token, expiresAt: s.expiresAt }
    // The one-tab copy of an earlier version is moved over once.
    const old = sessionStorage.getItem(LEGACY_KEY)
    if (old) {
      sessionStorage.removeItem(LEGACY_KEY)
      const s = JSON.parse(old) as Partial<Saved> & { address?: string }
      if (typeof s.address === 'string' && typeof s.token === 'string' && typeof s.expiresAt === 'number' && s.expiresAt > Date.now() && !out[s.address]) {
        out[s.address] = { token: s.token, expiresAt: s.expiresAt }
        localStorage.setItem(TOKEN_KEY, JSON.stringify(out))
      }
    }
  } catch {
    /* storage blocked or damaged: the sign-in then lasts only while this page stays open */
  }
  return out
}

function readToken(address: string): string | null {
  const s = readAll()[address.toLowerCase()]
  return s && s.expiresAt > Date.now() + 60_000 ? s.token : null
}

function writeToken(address: string, s: Saved | null) {
  try {
    const all = readAll()
    if (s) all[address.toLowerCase()] = s
    else delete all[address.toLowerCase()]
    localStorage.setItem(TOKEN_KEY, JSON.stringify(all))
  } catch {
    /* storage blocked */
  }
}

/** Forgets the saved sign-in of one wallet (used when that wallet is disconnected). */
export const clearChatSession = (address: string | undefined) => {
  if (address) writeToken(address, null)
}

type Fail = { ok: false; kind: 'auth' | 'no-storage' | 'offline' }
const auth = (t: string) => ({ authorization: `Bearer ${t}` })

async function call<T>(path: string, init: RequestInit): Promise<({ ok: true } & T) | Fail> {
  try {
    const res = await fetch(`/api${path}`, { ...init, signal: init.signal ?? AbortSignal.timeout(15_000) })
    if (res.status === 401) return { ok: false, kind: 'auth' }
    if (res.status === 503) return { ok: false, kind: 'no-storage' }
    if (!res.ok) return { ok: false, kind: 'offline' }
    return { ok: true, ...((await res.json()) as T) }
  } catch {
    return { ok: false, kind: 'offline' }
  }
}

export const chatApi = {
  challenge: (address: string, chainId?: number) => call<{ message: string; nonce: string }>('/auth/user/challenge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, chainId }) }),
  login: (address: string, nonce: string, signature: string, chainId?: number) =>
    call<{ token: string; address: string; expiresAt: number }>('/auth/user/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, nonce, signature, chainId }) }),
  page: (token: string, limit: number, before?: string | null) => call<{ messages: StoredMessage[]; next: string | null }>(`/chat?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`, { headers: auth(token) }),
  save: (token: string, messages: Thread['unsent']) => call<{ saved: number }>('/chat', { method: 'POST', headers: { ...auth(token), 'content-type': 'application/json' }, body: JSON.stringify({ messages }) }),
}

/**
 * Turns saved rows back into messages. Its code (and the parser behind it) is fetched the first time a saved conversation is
 * opened, so pages without the Agent do not carry it. Null if it cannot be fetched.
 */
async function loadReader(): Promise<((rows: StoredMessage[]) => Msg[]) | null> {
  try {
    const [{ foldStatus }, { tr }] = await Promise.all([import('./restore'), import('./lang')])
    return (rows) => foldStatus(rows, (lang) => tr(lang, 'oldProposal'))
  } catch {
    return null
  }
}

// ---------- the provider ----------

export interface ChatApi {
  address: string | null
  messages: Msg[]
  mode: Mode
  reason: LocalReason
  hasOlder: boolean
  loadingOlder: boolean
  /**
   * Starts loading the thread for the connected wallet. With `prompt` (the Agent page) it asks for the sign-in once if there is
   * none; without (the side panel) it never opens the wallet by itself. Safe to call often.
   */
  open: (prompt?: boolean) => void
  signIn: () => Promise<void>
  loadOlder: () => Promise<void>
  push: (m: NewMsg) => string
  /** Changes a live message on the page (progress, state). Outcomes are saved through `finish`. */
  patch: (id: string, change: Partial<Extract<Msg, { kind: 'confirm' }>> | Partial<Extract<Msg, { kind: 'grant' }>>) => void
  /** Ends a proposal (done, failed or cancelled): updates it on the page and saves the outcome, so a reload shows the result. */
  finish: (id: string, change: Pick<Extract<Msg, { kind: 'confirm' }>, 'state'> & Partial<Pick<Extract<Msg, { kind: 'confirm' }>, 'result' | 'error' | 'note'>>) => void
  /** The messages as they are right now, for event handlers that run before the next render. */
  snapshot: () => Msg[]
  /** The last turns, for the language model. */
  context: () => { role: 'user' | 'agent'; content: string }[]
  token: () => string | null
}

const Ctx = createContext<ChatApi | null>(null)

export function useChat(): ChatApi {
  const c = useContext(Ctx)
  if (!c) throw new Error('useChat must be used inside ChatProvider')
  return c
}

export function ChatProvider({ children }: { children: ReactNode }) {
  const { address, chainId } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const who = address ? address.toLowerCase() : null
  const [threads, setThreads] = useState<Record<string, Thread>>({})
  const ref = useRef(threads)
  const asked = useRef(new Set<string>())
  const flushing = useRef(false)
  const retry = useRef<ReturnType<typeof setTimeout> | null>(null)
  // A failed save schedules its own retry, which needs to call the function it lives in.
  const flushAgain = useRef<(a: string) => Promise<void>>(async () => {})

  // The ref is the source of truth and is changed at once, so a save that starts right after a change sees it; the state copy only drives rendering.
  const update = useCallback((a: string, f: (t: Thread) => Thread) => {
    const next = { ...ref.current, [a]: f(ref.current[a] ?? empty()) }
    ref.current = next
    setThreads(next)
  }, [])

  const get = useCallback((a: string): Thread => ref.current[a] ?? empty(), [])

  /** Saves what is waiting, oldest first and in small batches. A failure leaves it queued and tries again shortly. */
  const flush = useCallback(
    async (a: string) => {
      if (flushing.current) return
      flushing.current = true
      try {
        for (;;) {
          const t = get(a)
          const token = readToken(a)
          if (t.mode !== 'cloud' || !token || t.unsent.length === 0) return
          const batch = t.unsent.slice(0, 20)
          const r = await chatApi.save(token, batch)
          if (!r.ok) {
            if (r.kind === 'auth') {
              writeToken(a, null)
              update(a, (x) => ({ ...x, mode: 'needs-sign-in' }))
            } else if (r.kind === 'no-storage') {
              update(a, (x) => ({ ...x, mode: 'local', reason: 'no-storage', unsent: [] }))
            } else {
              if (retry.current) clearTimeout(retry.current)
              retry.current = setTimeout(() => void flushAgain.current(a), 15_000)
            }
            return
          }
          const sent = new Set(batch.map((b) => b.id))
          update(a, (x) => ({ ...x, unsent: x.unsent.filter((u) => !sent.has(u.id)) }))
        }
      } finally {
        flushing.current = false
      }
    },
    [get, update],
  )
  useEffect(() => {
    flushAgain.current = flush
  }, [flush])

  const loadFirst = useCallback(
    async (a: string, token: string) => {
      update(a, (t) => ({ ...t, mode: 'loading' }))
      const [r, read] = await Promise.all([chatApi.page(token, FIRST_PAGE), loadReader()])
      if (!r.ok) {
        if (r.kind === 'auth') {
          writeToken(a, null)
          update(a, (t) => ({ ...t, mode: 'needs-sign-in' }))
        } else update(a, (t) => ({ ...t, mode: 'local', reason: r.kind === 'no-storage' ? 'no-storage' : 'offline', unsent: r.kind === 'no-storage' ? [] : t.unsent }))
        return
      }
      if (!read) {
        update(a, (t) => ({ ...t, mode: 'local', reason: 'offline' }))
        return
      }
      const saved = read(r.messages)
      update(a, (t) => {
        // Anything written on this page before the thread arrived stays after the saved messages.
        const have = new Set(saved.map((m) => m.id))
        return { ...t, messages: [...saved, ...t.messages.filter((m) => !have.has(m.id))], next: r.next, mode: 'cloud', reason: null }
      })
      void flush(a)
    },
    [update, flush],
  )

  const signIn = useCallback(async () => {
    if (!who || !address) return
    const a = who
    update(a, (t) => ({ ...t, mode: 'loading', reason: null }))
    try {
      const c = await chatApi.challenge(address, chainId)
      if (!c.ok) {
        update(a, (t) => ({ ...t, mode: 'local', reason: c.kind === 'no-storage' ? 'no-storage' : 'offline' }))
        return
      }
      const signature = await signMessageAsync({ message: c.message })
      const l = await chatApi.login(address, c.nonce, signature, chainId)
      if (!l.ok) {
        update(a, (t) => ({ ...t, mode: 'local', reason: 'declined' }))
        return
      }
      writeToken(a, { token: l.token, expiresAt: l.expiresAt })
      await loadFirst(a, l.token)
    } catch {
      // The wallet window was closed or the signature was refused.
      update(a, (t) => ({ ...t, mode: 'local', reason: 'declined' }))
    }
  }, [who, address, chainId, signMessageAsync, update, loadFirst])

  const open = useCallback((prompt = true) => {
    if (!who) return
    const t = get(who)
    if (t.mode === 'loading' || t.mode === 'cloud') return
    const token = readToken(who)
    if (token) {
      void loadFirst(who, token)
      return
    }
    if (!prompt) {
      // The panel only says the chat is not saved yet; the signature is asked for when the trader taps that line.
      if (t.mode === 'idle') update(who, (x) => ({ ...x, mode: 'needs-sign-in' }))
      return
    }
    // Ask for the signature once per address per visit; after a refusal the trader can use "Save this conversation".
    if (asked.current.has(who)) return
    asked.current.add(who)
    void signIn()
  }, [who, get, loadFirst, signIn, update])

  const loadOlder = useCallback(async () => {
    if (!who) return
    const t = get(who)
    const token = readToken(who)
    if (!t.next || !token || t.loadingOlder) return
    update(who, (x) => ({ ...x, loadingOlder: true }))
    const [r, read] = await Promise.all([chatApi.page(token, OLDER_PAGE, t.next), loadReader()])
    if (!r.ok || !read) {
      update(who, (x) => ({ ...x, loadingOlder: false }))
      return
    }
    const older = read(r.messages)
    update(who, (x) => {
      const have = new Set(x.messages.map((m) => m.id))
      return { ...x, messages: [...older.filter((m) => !have.has(m.id)), ...x.messages], next: r.next, loadingOlder: false }
    })
  }, [who, get, update])

  const queue = useCallback(
    (a: string, row: { id: string; role: 'user' | 'agent'; content: string; metadata: Record<string, unknown> }) => {
      update(a, (t) => (t.mode === 'local' && t.reason === 'no-storage' ? t : { ...t, unsent: [...t.unsent, row] }))
      void flush(a)
    },
    [update, flush],
  )

  const push = useCallback(
    (m: NewMsg): string => {
      const id = newId()
      const msg: Msg = { ...m, id }
      // Messages written with no wallet connected have no thread to join, so they stay under a placeholder key and are not saved.
      const a = who ?? 'guest'
      update(a, (t) => ({ ...t, messages: [...t.messages, msg] }))
      const row = toStored(msg)
      if (row && who) queue(who, row)
      return id
    },
    [who, update, queue],
  )

  const patch = useCallback<ChatApi['patch']>(
    (id, change) => {
      const a = who ?? 'guest'
      update(a, (t) => ({ ...t, messages: t.messages.map((m) => (m.id === id && m.role === 'agent' && (m.kind === 'confirm' || m.kind === 'grant') ? ({ ...m, ...change } as Msg) : m)) }))
    },
    [who, update],
  )

  const finish = useCallback<ChatApi['finish']>(
    (id, change) => {
      const a = who ?? 'guest'
      const m = get(a).messages.find((x) => x.id === id)
      if (!m || m.role !== 'agent' || m.kind !== 'confirm') return
      const done = { ...m, ...change, progress: undefined }
      update(a, (t) => ({ ...t, messages: t.messages.map((x) => (x.id === id ? done : x)) }))
      if (who) queue(who, statusRow(done))
    },
    [who, get, update, queue],
  )

  const snapshot = useCallback(() => get(who ?? 'guest').messages, [who, get])
  const context = useCallback(() => contextOf(get(who ?? 'guest').messages, 10), [who, get])
  const token = useCallback(() => (who ? readToken(who) : null), [who])

  // Coming back online or to the tab retries anything that did not save.
  useEffect(() => {
    if (!who) return
    const go = () => void flush(who)
    window.addEventListener('online', go)
    document.addEventListener('visibilitychange', go)
    return () => {
      window.removeEventListener('online', go)
      document.removeEventListener('visibilitychange', go)
      if (retry.current) clearTimeout(retry.current)
    }
  }, [who, flush])

  const t = threads[who ?? 'guest'] ?? empty()
  const api = useMemo<ChatApi>(
    () => ({ address: who, messages: t.messages, mode: t.mode, reason: t.reason, hasOlder: t.next !== null, loadingOlder: t.loadingOlder, open, signIn, loadOlder, push, patch, finish, snapshot, context, token }),
    [who, t.messages, t.mode, t.reason, t.next, t.loadingOlder, open, signIn, loadOlder, push, patch, finish, snapshot, context, token],
  )
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}
