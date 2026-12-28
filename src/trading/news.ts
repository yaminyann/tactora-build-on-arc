/*
 * Announcements and the changelog as the pages and the notification bell read them: from GET /api/news, or the built-in
 * entries when the backend cannot be reached. What a visitor has opened is remembered in this browser only.
 */
import { useCallback, useSyncExternalStore } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BUILTIN_NEWS, sortNews, type NewsPost } from '@/content/news'

export interface NewsFeed {
  announcements: NewsPost[]
  changelog: NewsPost[]
}

export const builtinFeed = (): NewsFeed => ({
  announcements: sortNews(BUILTIN_NEWS.filter((p) => p.kind === 'announcement')),
  changelog: sortNews(BUILTIN_NEWS.filter((p) => p.kind === 'changelog')),
})

async function fetchNews(): Promise<NewsFeed> {
  const res = await fetch('/api/news', { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`news ${res.status}`)
  const body = (await res.json()) as Partial<NewsFeed>
  if (!Array.isArray(body.announcements) || !Array.isArray(body.changelog)) throw new Error('news: unexpected answer')
  return { announcements: sortNews(body.announcements), changelog: sortNews(body.changelog) }
}

/** `loading` only until the first answer. `offline` means these are the built-in entries, not what the admin last published. */
export function useNews(): NewsFeed & { loading: boolean; offline: boolean } {
  const q = useQuery({ queryKey: ['news'], queryFn: fetchNews, staleTime: 60_000, refetchInterval: 5 * 60_000, retry: 1 })
  if (q.data) return { ...q.data, loading: false, offline: false }
  if (q.isError) return { ...builtinFeed(), loading: false, offline: true }
  return { announcements: [], changelog: [], loading: true, offline: false }
}

// ------------------------------------------------------------------------------------------ what this browser has seen

const KEY = 'tactora-news-seen-v1'
const listeners = new Set<() => void>()

function read(): string {
  try {
    return localStorage.getItem(KEY) ?? '[]'
  } catch {
    return '[]'
  }
}

function seenSet(raw: string): Set<string> {
  try {
    const list = JSON.parse(raw) as unknown
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

/** The ids of the announcements this browser has opened, and a way to mark more. */
export function useSeenNews(): { seen: Set<string>; markSeen: (ids: string[]) => void } {
  const raw = useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    read,
    () => '[]',
  )
  const markSeen = useCallback((ids: string[]) => {
    const next = seenSet(read())
    for (const id of ids) next.add(id)
    try {
      localStorage.setItem(KEY, JSON.stringify([...next].slice(-200)))
    } catch {
      return
    }
    for (const l of listeners) l()
  }, [])
  return { seen: seenSet(raw), markSeen }
}
