import { useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Pencil, Plus, Trash2 } from 'lucide-react'
import { clsx } from 'clsx'
import { categoriesFor, NEWS_LIMITS, parseNewsInput, type NewsInput, type NewsKind, type NewsPost } from '@/content/news'
import { useAdminGet } from '@/trading/adminApi'
import { adminCall } from '@/trading/platform'
import { Button, Modal, Notice, Segmented, Skeleton, Switch } from '../ui'
import { Card, errText, Pill } from './ui'

const KINDS: { id: NewsKind; label: string }[] = [
  { id: 'announcement', label: 'Announcements' },
  { id: 'changelog', label: 'Changelog' },
]

interface Draft {
  id: string | null
  kind: NewsKind
  date: string
  title: string
  summary: string
  category: string
  points: string
  linkLabel: string
  linkHref: string
  soon: boolean
  pinned: boolean
  published: boolean
}

const today = () => new Date().toLocaleDateString('en-CA') // YYYY-MM-DD in the admin's own time zone

const blank = (kind: NewsKind): Draft => ({ id: null, kind, date: today(), title: '', summary: '', category: categoriesFor(kind)[0], points: '', linkLabel: '', linkHref: '', soon: false, pinned: false, published: true })

const fromPost = (p: NewsPost): Draft => ({
  id: p.id,
  kind: p.kind,
  date: p.date,
  title: p.title,
  summary: p.summary,
  category: p.category,
  points: p.points.join('\n'),
  linkLabel: p.link?.label ?? '',
  linkHref: p.link?.href ?? '',
  soon: p.soon,
  pinned: p.pinned,
  published: p.published,
})

const toInput = (d: Draft): NewsInput => ({
  kind: d.kind,
  date: d.date,
  title: d.title,
  summary: d.summary,
  category: d.category,
  points: d.points.split('\n'),
  link: d.linkLabel.trim() || d.linkHref.trim() ? { label: d.linkLabel, href: d.linkHref } : null,
  soon: d.soon,
  pinned: d.pinned,
  published: d.published,
})

const field = 'w-full rounded-xl border border-line bg-panel px-3 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]'

function Labelled({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between gap-2 text-xs font-semibold text-mute">
        {label}
        {hint && <span className="num font-medium">{hint}</span>}
      </span>
      {children}
    </label>
  )
}

/** Writes and edits the announcements and the changelog. What is saved here is what the public pages and the bell show. */
export function NewsTab({ token }: { token: string }) {
  const qc = useQueryClient()
  const q = useAdminGet<{ posts: NewsPost[] }>(token, '/admin/news')
  const [kind, setKind] = useState<NewsKind>('announcement')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['admin'] })
    void qc.invalidateQueries({ queryKey: ['news'] })
  }
  const save = useMutation({
    mutationFn: (d: Draft) => adminCall(token, d.id ? `/admin/news/${d.id}` : '/admin/news', { method: d.id ? 'PUT' : 'POST', body: JSON.stringify(toInput(d)) }),
    onSuccess: () => {
      setDraft(null)
      refresh()
    },
  })
  const remove = useMutation({
    mutationFn: (id: string) => adminCall(token, `/admin/news/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRemoving(null)
      refresh()
    },
  })

  if (q.isError) return <Notice tone="error" title="Could not load the entries">{errText(q.error)}</Notice>
  if (!q.data) return <Skeleton className="h-72" />

  const posts = q.data.posts.filter((p) => p.kind === kind)
  const drafts = posts.filter((p) => !p.published).length
  const publicHref = kind === 'announcement' ? '/announcements' : '/changelog'
  const open = (d: Draft) => {
    save.reset()
    setDraft(d)
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented value={kind} options={KINDS} onChange={setKind} />
        <span className="num text-xs text-mute">
          {posts.length - drafts} live{drafts > 0 && `, ${drafts} draft${drafts === 1 ? '' : 's'}`}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <a href={publicHref} className="press inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-line bg-panel px-3 text-sm font-semibold">
            View page <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
          <Button variant="primary" onClick={() => open(blank(kind))}>
            <Plus className="h-4 w-4" aria-hidden="true" /> New entry
          </Button>
        </div>
      </div>

      <Card hint={kind === 'announcement' ? 'Pinned announcements lead the page and the bell. A new one shows as unread until a visitor opens it.' : 'The changelog is a timeline: newest first.'} title={kind === 'announcement' ? 'Announcements' : 'Changelog'}>
        {posts.length === 0 ? (
          <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">Nothing here yet.</p>
        ) : (
          <ul className="divide-y divide-line/70">
            {posts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                <time dateTime={p.date} className="num w-[86px] shrink-0 text-xs text-mute">
                  {p.date}
                </time>
                <div className="min-w-0 flex-1 basis-60">
                  <div className="truncate text-sm font-semibold">{p.title}</div>
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    <Pill tone="mute">{p.category}</Pill>
                    {p.pinned && <Pill tone="accent">Pinned</Pill>}
                    {p.soon && <Pill tone="mute">Coming soon</Pill>}
                    {!p.published && <Pill tone="warn">Draft</Pill>}
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-1.5">
                  <button type="button" onClick={() => open(fromPost(p))} className="press inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-line bg-panel px-3 text-xs font-semibold">
                    <Pencil className="h-3.5 w-3.5" aria-hidden="true" /> Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => (removing === p.id ? remove.mutate(p.id) : setRemoving(p.id))}
                    onBlur={() => setRemoving(null)}
                    disabled={remove.isPending}
                    className={clsx('press inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 text-xs font-semibold', removing === p.id ? 'border-down bg-down/10 text-down' : 'border-line bg-panel text-mute')}
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" /> {removing === p.id ? 'Delete for good' : 'Delete'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
        {remove.isError && <p className="mt-2 text-xs font-semibold text-down">{errText(remove.error)}</p>}
      </Card>

      <Modal open={draft !== null} onClose={() => setDraft(null)} title={draft?.id ? 'Edit entry' : 'New entry'} description="Saved entries appear on the site within a few seconds." wide>
        {draft && <Editor draft={draft} onChange={setDraft} onSave={() => save.mutate(draft)} saving={save.isPending} error={save.isError ? errText(save.error) : null} />}
      </Modal>
    </div>
  )
}

function Editor({ draft, onChange, onSave, saving, error }: { draft: Draft; onChange: (d: Draft) => void; onSave: () => void; saving: boolean; error: string | null }) {
  const [tried, setTried] = useState(false)
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => onChange({ ...draft, [key]: value })
  const setKind = (kind: NewsKind) => onChange({ ...draft, kind, category: categoriesFor(kind).includes(draft.category) ? draft.category : categoriesFor(kind)[0] })
  const check = parseNewsInput(toInput(draft))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTried(true)
    if (check.ok) onSave()
  }

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      {!draft.id && <Segmented value={draft.kind} options={KINDS} onChange={setKind} />}
      <div className="grid gap-3 sm:grid-cols-[180px_minmax(0,1fr)]">
        <Labelled label="Date">
          <input type="date" value={draft.date} onChange={(e) => set('date', e.target.value)} className={clsx(field, 'num min-h-[44px]')} />
        </Labelled>
        <Labelled label={draft.kind === 'announcement' ? 'Category' : 'Tag'}>
          <select value={draft.category} onChange={(e) => set('category', e.target.value)} className={clsx(field, 'min-h-[44px] font-semibold')}>
            {categoriesFor(draft.kind).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Labelled>
      </div>
      <Labelled label="Title" hint={`${draft.title.length}/${NEWS_LIMITS.title}`}>
        <input value={draft.title} onChange={(e) => set('title', e.target.value)} maxLength={NEWS_LIMITS.title} className={clsx(field, 'min-h-[44px]')} placeholder="What happened, in a few words" />
      </Labelled>
      <Labelled label="Text" hint={`${draft.summary.length}/${NEWS_LIMITS.summary}`}>
        <textarea value={draft.summary} onChange={(e) => set('summary', e.target.value)} maxLength={NEWS_LIMITS.summary} rows={4} className={clsx(field, 'py-2.5 leading-relaxed')} />
      </Labelled>
      {draft.kind === 'changelog' && (
        <Labelled label="Points, one per line" hint={`up to ${NEWS_LIMITS.points}`}>
          <textarea value={draft.points} onChange={(e) => set('points', e.target.value)} rows={4} className={clsx(field, 'py-2.5 leading-relaxed')} />
        </Labelled>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Labelled label="Link label (optional)">
          <input value={draft.linkLabel} onChange={(e) => set('linkLabel', e.target.value)} maxLength={NEWS_LIMITS.linkLabel} className={clsx(field, 'min-h-[44px]')} placeholder="Read the docs" />
        </Labelled>
        <Labelled label="Link address (optional)">
          <input value={draft.linkHref} onChange={(e) => set('linkHref', e.target.value)} maxLength={NEWS_LIMITS.href} className={clsx(field, 'min-h-[44px]')} placeholder="/docs, or a full https address" />
        </Labelled>
      </div>
      <div className="grid gap-x-5 sm:grid-cols-3">
        <Switch label="Published" hint="Off keeps it a draft" checked={draft.published} onChange={(v) => set('published', v)} />
        {draft.kind === 'announcement' && <Switch label="Pinned" hint="Shown first" checked={draft.pinned} onChange={(v) => set('pinned', v)} />}
        <Switch label="Coming soon" hint="Not live yet" checked={draft.soon} onChange={(v) => set('soon', v)} />
      </div>
      {tried && !check.ok && <Notice tone="warn" title="Not ready to save">{check.message}</Notice>}
      {error && <Notice tone="error" title="Could not save">{error}</Notice>}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" loading={saving}>
          {draft.id ? 'Save changes' : draft.published ? 'Publish' : 'Save draft'}
        </Button>
      </div>
    </form>
  )
}
