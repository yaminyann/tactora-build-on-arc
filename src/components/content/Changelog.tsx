import { useState } from 'react'
import { Chip, Panel } from '../ui'
import { Reveal } from '../motion'
import { CHANGELOG, type ChangeTag } from '@/content/changelog'
import { ContentPage, niceDate } from './ContentLayout'

const TAGS: (ChangeTag | 'All')[] = ['All', 'Feature', 'Improvement', 'Reliability', 'Contracts', 'Design']

export function ChangelogPage() {
  const [tag, setTag] = useState<ChangeTag | 'All'>('All')
  const entries = CHANGELOG.filter((e) => tag === 'All' || e.tag === tag)
  return (
    <ContentPage title="Changelog" intro="What shipped, newest first. Anything that works only on Testnet or has not been verified says so.">
      <div className="mb-6 flex flex-wrap gap-2" role="group" aria-label="Filter by type">
        {TAGS.map((t) => (
          <Chip key={t} active={tag === t} onClick={() => setTag(t)} className="min-h-[40px] px-4 text-sm">
            {t}
          </Chip>
        ))}
      </div>
      {entries.length === 0 ? (
        <Panel className="p-8 text-center text-mute">Nothing of this type yet.</Panel>
      ) : (
        <ol className="space-y-5">
          {entries.map((e) => (
            <li key={e.date + e.title}>
              <Reveal>
                <article className="grid gap-x-8 gap-y-2 md:grid-cols-[140px_minmax(0,1fr)]">
                  <time dateTime={e.date} className="num pt-5 text-sm font-semibold text-mute md:text-right">
                    {niceDate(e.date)}
                  </time>
                  <Panel className="p-5 sm:p-6">
                    <span className="inline-flex rounded-full bg-raised px-2.5 py-1 text-[11px] font-semibold text-mute">{e.tag}</span>
                    <h2 className="mt-2 text-xl font-semibold tracking-tight">{e.title}</h2>
                    <p className="mt-1.5 text-mute">{e.summary}</p>
                    <ul className="mt-4 list-disc space-y-1.5 pl-5 text-[15px]">
                      {e.points.map((p) => (
                        <li key={p}>{p}</li>
                      ))}
                    </ul>
                  </Panel>
                </article>
              </Reveal>
            </li>
          ))}
        </ol>
      )}
    </ContentPage>
  )
}
