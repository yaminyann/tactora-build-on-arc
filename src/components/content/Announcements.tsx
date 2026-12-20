import { ArrowUpRight } from 'lucide-react'
import { ANNOUNCEMENTS } from '@/content/announcements'
import { Badge, Notice, Panel } from '../ui'
import { Reveal } from '../motion'
import { ContentPage, niceDate } from './ContentLayout'

export function AnnouncementsPage() {
  return (
    <ContentPage title="Announcements" intro="News about the product, the brand and the developer tools." badge={{ label: 'Demo data' }}>
      <div className="mb-6">
        <Notice tone="info" title="Sample announcements">
          There is no announcement feed yet, so these entries are sample content that show how announcements will look. Where an item describes something real, it says what exists today.
        </Notice>
      </div>
      <ul className="space-y-4">
        {ANNOUNCEMENTS.map((a) => (
          <li key={a.id}>
            <Reveal>
              <Panel className="p-5 sm:p-7">
                <div className="flex flex-wrap items-center gap-2 text-sm text-mute">
                  <Badge>{a.category}</Badge>
                  {a.soon && <Badge tone="accent">Coming soon</Badge>}
                  <time dateTime={a.date} className="num">
                    {niceDate(a.date)}
                  </time>
                </div>
                <h2 className="mt-3 text-2xl font-semibold tracking-tight">{a.title}</h2>
                <p className="mt-2 max-w-2xl text-mute">{a.body}</p>
                {a.link && (
                  <a href={a.link.href} className="press mt-4 inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-raised px-4 text-sm font-semibold hover:bg-control/50">
                    {a.link.label}
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </a>
                )}
              </Panel>
            </Reveal>
          </li>
        ))}
      </ul>
    </ContentPage>
  )
}
