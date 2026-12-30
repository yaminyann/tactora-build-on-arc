import { useState } from 'react'
import { ArrowUpRight, Search } from 'lucide-react'
import { clsx } from 'clsx'
import { CHANGE_TAGS, type NewsPost } from '@/content/news'
import { useNews } from '@/trading/news'
import { Badge, Notice, Segmented, Skeleton, Switch } from '../ui'
import { ContentPage, niceDate } from './ContentLayout'

const DOT: Record<string, string> = {
  Feature: 'bg-brand',
  Improvement: 'bg-tactora-indigo-soft',
  Fix: 'bg-warn',
  Reliability: 'bg-up',
  Contracts: 'bg-ink',
  Design: 'bg-[#9696FD]',
}
const dot = (tag: string) => DOT[tag] ?? 'bg-mute'

type Group = 'date' | 'type'
const GROUPS: { id: Group; label: string }[] = [
  { id: 'date', label: 'By month' },
  { id: 'type', label: 'By type' },
]

const month = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** Entries under their headings: by month (the list already runs newest first) or by type, in the order the tags are listed. */
function grouped(entries: NewsPost[], by: Group): [string, NewsPost[]][] {
  if (by === 'type') return CHANGE_TAGS.map((t): [string, NewsPost[]] => [t, entries.filter((e) => e.category === t)]).filter(([, list]) => list.length > 0)
  const out = new Map<string, NewsPost[]>()
  for (const e of entries) out.set(month(e.date), [...(out.get(month(e.date)) ?? []), e])
  return [...out]
}

export function ChangelogPage() {
  const { changelog, loading, offline } = useNews()
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [upcoming, setUpcoming] = useState(false)
  const [by, setBy] = useState<Group>('date')

  const hasUpcoming = changelog.some((e) => e.soon)
  const tags = CHANGE_TAGS.filter((t) => changelog.some((e) => e.category === t))
  const needle = query.trim().toLowerCase()
  const entries = changelog.filter(
    (e) => (upcoming || !e.soon) && (picked.length === 0 || picked.includes(e.category)) && (!needle || `${e.title} ${e.summary} ${e.points.join(' ')}`.toLowerCase().includes(needle)),
  )
  const toggle = (tag: string) => setPicked((p) => (p.includes(tag) ? p.filter((t) => t !== tag) : [...p, tag]))

  return (
    <ContentPage title="Changelog" intro="What shipped, newest first. Anything that has not been verified says so.">
      <div className="mb-6 space-y-3 px-1">
        <div className="flex flex-wrap items-center gap-3">
          <label className="relative block w-full sm:w-80">
            <span className="sr-only">Search the changelog</span>
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-mute" aria-hidden="true" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Title or summary" className="min-h-[44px] w-full rounded-full border border-line bg-panel pl-10 pr-4 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]" />
          </label>
          <Segmented value={by} options={GROUPS} onChange={setBy} />
          {hasUpcoming && (
            <div className="ml-auto">
              <Switch compact label="Show upcoming" checked={upcoming} onChange={setUpcoming} />
            </div>
          )}
        </div>
        <div role="group" aria-label="Filter by type" className="flex flex-wrap gap-1.5">
          {tags.map((t) => (
            <button key={t} type="button" aria-pressed={picked.includes(t)} onClick={() => toggle(t)} className={clsx('press inline-flex min-h-[34px] items-center gap-2 rounded-full border px-3 text-xs font-semibold', picked.includes(t) ? 'border-ink bg-panel text-ink' : 'border-transparent bg-panel/60 text-mute hover:text-ink')}>
              <span className={clsx('h-2 w-2 rounded-full', dot(t))} aria-hidden="true" />
              {t}
            </button>
          ))}
          {picked.length > 0 && (
            <button type="button" onClick={() => setPicked([])} className="min-h-[34px] rounded-full px-3 text-xs font-semibold text-mute underline underline-offset-2 hover:text-ink">
              Show all
            </button>
          )}
        </div>
      </div>

      {offline && (
        <div className="mb-4">
          <Notice tone="warn" title="Showing the entries that ship with the app">
            The server could not be reached, so newer entries may be missing.
          </Notice>
        </div>
      )}

      {loading ? (
        <div className="space-y-4" aria-busy="true">
          <Skeleton className="h-48" />
          <Skeleton className="h-48" />
        </div>
      ) : entries.length === 0 ? (
        <p className="rounded-[28px] bg-panel px-6 py-14 text-center text-mute shadow-card">{needle || picked.length > 0 ? 'No entry matches that filter.' : 'Nothing here yet.'}</p>
      ) : (
        <div className="space-y-8">
          {grouped(entries, by).map(([heading, list]) => (
            <section key={heading} aria-label={heading}>
              <h2 className="mb-3 px-1 text-sm font-semibold text-mute">{heading}</h2>
              <ol className="ml-[7px] space-y-4 border-l border-line pl-6 sm:pl-8">
                {list.map((e) => (
                  <Entry key={e.id} entry={e} />
                ))}
              </ol>
            </section>
          ))}
        </div>
      )}
    </ContentPage>
  )
}

function Entry({ entry }: { entry: NewsPost }) {
  const outside = entry.link?.href.startsWith('https://')
  return (
    <li className="relative">
      <span className={clsx('absolute -left-[31px] top-6 h-3.5 w-3.5 rounded-full ring-4 ring-canvas sm:-left-[39px]', dot(entry.category))} aria-hidden="true" />
      <article className="rounded-[28px] bg-panel p-5 shadow-card sm:p-7">
        <div className="flex flex-wrap items-center gap-2 text-xs text-mute">
          <time dateTime={entry.date} className="num font-semibold">
            {niceDate(entry.date)}
          </time>
          <Badge>{entry.category}</Badge>
          {entry.soon && <Badge tone="accent">Upcoming</Badge>}
        </div>
        <h3 className="mt-2.5 text-xl font-semibold tracking-tight sm:text-2xl">{entry.title}</h3>
        <p className="mt-2 whitespace-pre-line text-mute">{entry.summary}</p>
        {entry.points.length > 0 && (
          <ul className="mt-4 list-disc space-y-1.5 pl-5 text-[15px] marker:text-mute">
            {entry.points.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        )}
        {entry.link && (
          <a href={entry.link.href} {...(outside ? { target: '_blank', rel: 'noopener noreferrer' } : {})} className="press mt-4 inline-flex min-h-[40px] items-center gap-1.5 rounded-full bg-raised px-4 text-sm font-semibold hover:bg-control/50">
            {entry.link.label}
            <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
          </a>
        )}
      </article>
    </li>
  )
}
