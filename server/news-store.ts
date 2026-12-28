/**
 * Announcements and changelog entries (table news_posts, schema 11). Platform admins write them from /admin/news; everyone
 * reads the published ones from GET /news. The first start of a database fills it with the built-in entries, once.
 */
import { randomUUID } from 'node:crypto'
import type { Db } from './indexer/db'
import { BUILTIN_NEWS, sortNews, type NewsInput, type NewsKind, type NewsPost } from '../src/content/news'
import { TtlCache } from './scale'

interface Row {
  id: string
  kind: string
  date: string
  title: string
  summary: string
  category: string
  points_json: string
  link_label: string | null
  link_href: string | null
  soon: number | string
  pinned: number | string
  published: number | string
  updated_at: number | string
}

export interface NewsFeed {
  announcements: NewsPost[]
  changelog: NewsPost[]
}

function points(raw: string): string[] {
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

const toPost = (r: Row): NewsPost => ({
  id: r.id,
  kind: r.kind as NewsKind,
  date: r.date,
  title: r.title,
  summary: r.summary,
  category: r.category,
  points: points(r.points_json),
  link: r.link_href ? { label: r.link_label ?? r.link_href, href: r.link_href } : null,
  soon: Number(r.soon) === 1,
  pinned: Number(r.pinned) === 1,
  published: Number(r.published) === 1,
  updatedAt: Number(r.updated_at),
})

const feedOf = (posts: NewsPost[]): NewsFeed => {
  const live = posts.filter((p) => p.published)
  return { announcements: sortNews(live.filter((p) => p.kind === 'announcement')), changelog: sortNews(live.filter((p) => p.kind === 'changelog')) }
}

/** What visitors get when no database is open. */
export const builtinNewsFeed = (): NewsFeed => feedOf(BUILTIN_NEWS)

export async function insertNews(db: Db, p: NewsPost): Promise<void> {
  await db`insert into news_posts (id, kind, date, title, summary, category, points_json, link_label, link_href, soon, pinned, published, updated_at)
    values (${p.id}, ${p.kind}, ${p.date}, ${p.title}, ${p.summary}, ${p.category}, ${JSON.stringify(p.points)}, ${p.link?.label ?? null}, ${p.link?.href ?? null},
      ${p.soon ? 1 : 0}, ${p.pinned ? 1 : 0}, ${p.published ? 1 : 0}, ${p.updatedAt})
    on conflict (id) do nothing`
}

export async function allNews(db: Db): Promise<NewsPost[]> {
  const rows = (await db`select * from news_posts order by date desc, updated_at desc`) as Row[]
  return rows.map(toPost)
}

/** The public feed, kept for a few seconds so a busy site does not query per visit. Writes clear it. */
const cache = new TtlCache<NewsFeed>(10_000, 2)
export const publicNews = (db: Db) => cache.get('feed', async () => feedOf(await allNews(db)))

export async function createNews(db: Db, input: NewsInput, now = Date.now()): Promise<NewsPost> {
  const post: NewsPost = { ...input, id: `${input.kind === 'announcement' ? 'a' : 'c'}-${randomUUID().slice(0, 8)}`, updatedAt: now }
  await insertNews(db, post)
  cache.clear()
  return post
}

/** null when there is no such entry. */
export async function updateNews(db: Db, id: string, input: NewsInput, now = Date.now()): Promise<NewsPost | null> {
  const found = (await db`select id from news_posts where id = ${id}`) as { id: string }[]
  if (found.length === 0) return null
  await db`update news_posts set kind = ${input.kind}, date = ${input.date}, title = ${input.title}, summary = ${input.summary}, category = ${input.category},
    points_json = ${JSON.stringify(input.points)}, link_label = ${input.link?.label ?? null}, link_href = ${input.link?.href ?? null},
    soon = ${input.soon ? 1 : 0}, pinned = ${input.pinned ? 1 : 0}, published = ${input.published ? 1 : 0}, updated_at = ${now}
    where id = ${id}`
  cache.clear()
  return { ...input, id, updatedAt: now }
}

export async function deleteNews(db: Db, id: string): Promise<boolean> {
  const found = (await db`select id from news_posts where id = ${id}`) as { id: string }[]
  if (found.length === 0) return false
  await db`delete from news_posts where id = ${id}`
  cache.clear()
  return true
}
