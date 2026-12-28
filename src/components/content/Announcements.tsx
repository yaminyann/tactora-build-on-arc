import { useState, useSyncExternalStore } from 'react'
import { ArrowUpRight, Search } from 'lucide-react'
import { clsx } from 'clsx'
import { ANNOUNCEMENT_CATEGORIES, type NewsPost } from '@/content/news'
import { navigate, pagePath, subscribeRoute } from '@/lib/route'
import { useNews } from '@/trading/news'
import { Badge, Modal, Notice, Skeleton } from '../ui'
import { ContentPage, niceDate } from './ContentLayout'
import { NewsCover } from './NewsCover'

const useHash = () =>
  useSyncExternalStore(
    (cb) => {
      const off = subscribeRoute(cb)
      window.addEventListener('hashchange', cb)
      return () => {
        off()
        window.removeEventListener('hashchange', cb)
      }
    },
    () => location.hash,
    () => '',
  )

const open = (id: string) => navigate(`${pagePath('announcements')}#${id}`)
const close = () => navigate(pagePath('announcements'), { replace: true })

/** What the admin has published, newest first with pinned ones leading. Each card opens in place and has its own address. */
export function AnnouncementsPage() {
  const { announcements, loading, offline } = useNews()
  const [tab, setTab] = useState<string>('Latest')
  const [query, setQuery] = useState('')
  const hash = useHash()
  const current = announcements.find((a) => a.id === hash.slice(1))

  const tabs = ['Latest', ...ANNOUNCEMENT_CATEGORIES.filter((c) => announcements.some((a) => a.category === c))]
  const chosen = tabs.includes(tab) ? tab : 'Latest'
  const needle = query.trim().toLowerCase()
  const shown = announcements.filter((a) => (chosen === 'Latest' || a.category === chosen) && (!needle || `${a.title} ${a.summary}`.toLowerCase().includes(needle)))
  const feature = chosen === 'Latest' && !needle ? shown[0] : undefined
  const rest = feature ? shown.slice(1) : shown

  return (
    <ContentPage title="Announcements" intro="News about the product, the Agent and the brand." wide>
      <div className="mb-5 flex flex-wrap items-center gap-3 px-1">
        <div role="group" aria-label="Category" className="no-scrollbar flex max-w-full gap-1 overflow-x-auto rounded-full bg-panel/70 p-1">
          {tabs.map((t) => (
            <button key={t} type="button" aria-pressed={chosen === t} onClick={() => setTab(t)} className={clsx('press min-h-[36px] shrink-0 rounded-full px-4 text-[13px] font-semibold', chosen === t ? 'bg-accent text-accent-ink' : 'text-mute hover:text-ink')}>
              {t}
            </button>
          ))}
        </div>
        <label className="relative ml-auto block w-full sm:w-72">
          <span className="sr-only">Search announcements</span>
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-mute" aria-hidden="true" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search announcements" className="min-h-[44px] w-full rounded-full border border-line bg-panel pl-10 pr-4 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]" />
        </label>
      </div>

      {offline && (
        <div className="mb-4">
          <Notice tone="warn" title="Showing the entries that ship with the app">
            The server could not be reached, so newer announcements may be missing.
          </Notice>
        </div>
      )}

      {loading ? (
        <div className="grid gap-4 md:grid-cols-2" aria-busy="true">
          <Skeleton className="h-64 md:col-span-2" />
          <Skeleton className="h-72" />
          <Skeleton className="h-72" />
        </div>
      ) : shown.length === 0 ? (
        <p className="rounded-[28px] bg-panel px-6 py-14 text-center text-mute shadow-card">{needle ? 'No announcement matches that search.' : 'Nothing has been announced yet.'}</p>
      ) : (
        <div className="space-y-4">
          {feature && <Card post={feature} feature />}
          <ul className="grid gap-4 md:grid-cols-2">
            {rest.map((a) => (
              <li key={a.id} className="flex">
                <Card post={a} />
              </li>
            ))}
          </ul>
        </div>
      )}

      <Modal open={Boolean(current)} onClose={close} title={current?.title ?? 'Announcement'} description={current && <Meta post={current} />} wide>
        {current && (
          <article>
            <NewsCover id={current.id} category={current.category} className="aspect-[16/7] rounded-2xl" />
            <p className="mt-5 whitespace-pre-line text-[15px] leading-relaxed">{current.summary}</p>
            {current.points.length > 0 && (
              <ul className="mt-4 list-disc space-y-1.5 pl-5 text-[15px]">
                {current.points.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
            {current.link && <PostLink post={current} />}
          </article>
        )}
      </Modal>
    </ContentPage>
  )
}

function Meta({ post }: { post: NewsPost }) {
  return (
    <span className="flex flex-wrap items-center gap-2 text-xs text-mute">
      <Badge>{post.category}</Badge>
      {post.soon && <Badge tone="accent">Coming soon</Badge>}
      <time dateTime={post.date} className="num">
        {niceDate(post.date)}
      </time>
    </span>
  )
}

function Card({ post, feature }: { post: NewsPost; feature?: boolean }) {
  return (
    <button type="button" onClick={() => open(post.id)} className={clsx('press group flex w-full flex-col overflow-hidden rounded-[28px] bg-panel text-left shadow-card transition-shadow hover:shadow-hard', feature && 'md:grid md:grid-cols-[1.15fr_1fr]')}>
      <NewsCover id={post.id} category={post.category} className={clsx('aspect-[16/7]', feature && 'md:aspect-auto md:h-full md:min-h-[260px]')} />
      <span className={clsx('flex min-w-0 flex-1 flex-col p-5 sm:p-6', feature && 'md:justify-center md:p-8')}>
        <Meta post={post} />
        <span className={clsx('mt-3 block font-semibold tracking-tight group-hover:text-brand', feature ? 'text-2xl sm:text-3xl' : 'text-xl')}>{post.title}</span>
        <span className={clsx('mt-2 text-mute', feature ? 'line-clamp-4 text-[15px]' : 'line-clamp-3 text-sm')}>{post.summary}</span>
      </span>
    </button>
  )
}

function PostLink({ post }: { post: NewsPost }) {
  const link = post.link
  if (!link) return null
  const outside = link.href.startsWith('https://')
  return (
    <a href={link.href} {...(outside ? { target: '_blank', rel: 'noopener noreferrer' } : {})} className="press mt-5 inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-accent px-5 text-sm font-semibold text-accent-ink">
      {link.label}
      <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
    </a>
  )
}
