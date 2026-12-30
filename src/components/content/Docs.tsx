import { useEffect } from 'react'
import { ArrowLeft, ArrowRight } from 'lucide-react'
import { clsx } from 'clsx'
import { DOCS, DOC_GROUPS } from '@/content/docs'
import { useSubPath } from '@/lib/subpath'
import { Panel } from '../ui'
import { ContentPage } from './ContentLayout'
import { DocText, headingsOf } from './DocText'

export function DocsPage() {
  const [slug] = useSubPath()
  // Moving between topics starts at the top, like moving between pages does.
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
  }, [slug])
  const index = DOCS.findIndex((d) => d.slug === slug)
  const doc = index >= 0 ? DOCS[index] : null
  const prev = index > 0 ? DOCS[index - 1] : undefined
  const next = index >= 0 ? DOCS[index + 1] : undefined
  const toc = doc ? headingsOf(doc.body) : []

  return (
    <ContentPage title="Docs" titleAs={doc ? 'p' : 'h1'} intro="How to trade, automate and move money with Tactora. Each page says what works today and what does not." wide>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[240px_minmax(0,1fr)]">
        <aside className="min-w-0 lg:sticky lg:top-[calc(var(--header-h)+env(safe-area-inset-top)+1rem)] lg:max-h-[calc(100dvh-5.5rem)] lg:self-start lg:overflow-y-auto">
          <nav aria-label="Docs" className="hidden space-y-5 lg:block">
            <a href="/docs" aria-current={doc ? undefined : 'page'} className={clsx('block rounded-full px-4 py-2 text-sm font-semibold', doc ? 'text-mute hover:bg-panel hover:text-ink' : 'bg-panel text-ink shadow-card')}>
              All topics
            </a>
            {DOC_GROUPS.map((g) => (
              <div key={g}>
                <p className="px-4 pb-1.5 text-sm font-semibold text-mute">{g}</p>
                <ul className="space-y-0.5">
                  {DOCS.filter((d) => d.group === g).map((d) => (
                    <li key={d.slug}>
                      <a href={`/docs/${d.slug}`} aria-current={d.slug === slug ? 'page' : undefined} className={clsx('block rounded-full px-4 py-2 text-sm font-medium', d.slug === slug ? 'bg-panel text-ink shadow-card' : 'text-mute hover:bg-panel/70 hover:text-ink')}>
                        {d.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          <nav aria-label="Docs topics" className="thin-scroll -mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 lg:hidden">
            <a href="/docs" aria-current={doc ? undefined : 'page'} className={clsx('shrink-0 rounded-full px-4 py-2.5 text-sm font-semibold', doc ? 'bg-panel text-mute shadow-card' : 'bg-accent text-accent-ink')}>
              All
            </a>
            {DOCS.map((d) => (
              <a key={d.slug} href={`/docs/${d.slug}`} aria-current={d.slug === slug ? 'page' : undefined} className={clsx('shrink-0 rounded-full px-4 py-2.5 text-sm font-semibold', d.slug === slug ? 'bg-accent text-accent-ink' : 'bg-panel text-mute shadow-card')}>
                {d.title}
              </a>
            ))}
          </nav>
        </aside>

        {doc ? (
          <div className="min-w-0">
            <Panel className="p-5 sm:p-9">
              <p className="text-sm font-semibold text-brand">{doc.group}</p>
              <h1 className="mt-1 text-3xl font-semibold tracking-tight sm:text-4xl">{doc.title}</h1>
              <p className="mt-2 text-mute">{doc.summary}</p>
              {toc.length > 1 && (
                <ul className="mt-5 flex flex-wrap gap-2" aria-label="On this page">
                  {toc.map((t) => (
                    <li key={t.id}>
                      <button type="button" onClick={() => document.getElementById(`doc-${t.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })} className="press min-h-[36px] rounded-full bg-raised px-3.5 text-xs font-semibold hover:bg-control/50">
                        {t.text}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-7 border-t border-line pt-6">
                <DocText text={doc.body} />
              </div>
            </Panel>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              {prev ? (
                <a href={`/docs/${prev.slug}`} className="press flex min-h-[64px] items-center gap-3 rounded-[22px] bg-panel px-5 py-3 shadow-card hover:bg-raised">
                  <ArrowLeft className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />
                  <span>
                    <span className="block text-xs text-mute">Previous</span>
                    <span className="block text-sm font-semibold">{prev.title}</span>
                  </span>
                </a>
              ) : (
                <span />
              )}
              {next && (
                <a href={`/docs/${next.slug}`} className="press flex min-h-[64px] items-center justify-end gap-3 rounded-[22px] bg-panel px-5 py-3 text-right shadow-card hover:bg-raised">
                  <span>
                    <span className="block text-xs text-mute">Next</span>
                    <span className="block text-sm font-semibold">{next.title}</span>
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />
                </a>
              )}
            </div>
          </div>
        ) : (
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            {DOCS.map((d) => (
              <a key={d.slug} href={`/docs/${d.slug}`} className="press flex min-h-[132px] flex-col rounded-[22px] bg-panel p-5 shadow-card hover:bg-raised">
                <span className="text-xs font-semibold text-brand">{d.group}</span>
                <span className="mt-1 text-lg font-semibold tracking-tight">{d.title}</span>
                <span className="mt-1 text-sm text-mute">{d.summary}</span>
              </a>
            ))}
          </div>
        )}
      </div>
    </ContentPage>
  )
}
