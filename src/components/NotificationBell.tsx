import { useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { Bell, CheckCheck } from 'lucide-react'
import { clsx } from 'clsx'
import { pagePath, navigate } from '@/lib/route'
import { useNews, useSeenNews } from '@/trading/news'
import { niceDate } from './content/ContentLayout'
import { Skeleton } from './ui'

const SHOWN = 5

/** The bell in the header: the latest announcements, the unread ones marked. Opening and closing it marks them read. */
export function NotificationBell({ className }: { className?: string }) {
  const [open, setOpen] = useState(false)
  const { announcements, loading } = useNews()
  const { seen, markSeen } = useSeenNews()
  const latest = announcements.slice(0, SHOWN)
  const unread = latest.filter((a) => !seen.has(a.id)).length

  const change = (next: boolean) => {
    setOpen(next)
    if (!next) markSeen(latest.map((a) => a.id))
  }
  // An announcement opens on its own page, where its text and link are; "View all" opens the list.
  const openAll = (id?: string) => {
    change(false)
    navigate(id ? `${pagePath('announcements')}#${id}` : pagePath('announcements'))
  }

  return (
    <Popover.Root open={open} onOpenChange={change}>
      <Popover.Trigger asChild>
        <button type="button" aria-label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'} className={clsx('press relative shrink-0 place-items-center rounded-full text-mute hover:bg-panel hover:text-ink data-[state=open]:bg-panel data-[state=open]:text-ink', className)}>
          <Bell className="h-4 w-4" aria-hidden="true" />
          {unread > 0 && <span className="absolute right-[7px] top-[7px] h-2 w-2 rounded-full bg-brand ring-2 ring-white dark:ring-panel md:right-[5px] md:top-[5px]" aria-hidden="true" />}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} collisionPadding={12} className="anim-pop z-50 w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-[24px] border border-line bg-panel text-ink shadow-hard-lg outline-none">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <h2 className="text-sm font-semibold">Announcements</h2>
            {unread > 0 && (
              <button type="button" onClick={() => markSeen(latest.map((a) => a.id))} className="inline-flex items-center gap-1 rounded-md text-xs font-medium text-mute hover:text-ink">
                <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Mark read
              </button>
            )}
          </div>
          <div className="thin-scroll max-h-[min(26rem,60vh)] overflow-y-auto p-1.5">
            {loading ? (
              <div className="space-y-2 p-2">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : latest.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-mute">Nothing new yet.</p>
            ) : (
              <ul>
                {latest.map((a) => (
                  <li key={a.id}>
                    <button type="button" onClick={() => openAll(a.id)} className="flex w-full gap-3 rounded-2xl px-3 py-2.5 text-left hover:bg-raised/70">
                      <span className={clsx('mt-1.5 h-2 w-2 shrink-0 rounded-full', seen.has(a.id) ? 'bg-transparent' : 'bg-brand')} aria-hidden="true" />
                      <span className="min-w-0 flex-1">
                        <span className="block text-[13px] font-semibold leading-snug">{a.title}</span>
                        <span className="mt-0.5 line-clamp-2 text-xs text-mute">{a.summary}</span>
                        <span className="num mt-1 block text-[11px] text-mute">
                          {a.category} · {niceDate(a.date)}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button type="button" onClick={() => openAll()} className="block w-full border-t border-line px-4 py-3 text-center text-[13px] font-semibold hover:bg-raised/70">
            View all announcements
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
