import { useRef, useState, type ReactNode } from 'react'
import { clsx } from 'clsx'
import { Search } from 'lucide-react'
import { Badge, Notice, Skeleton } from '../ui'
import { Pager } from '../Pager'

/** A white card with a title row. `actions` sit at the right of the title. */
export function Card({ title, hint, actions, children, className }: { title?: string; hint?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('rounded-2xl bg-panel p-3.5 shadow-card sm:p-4', className)}>
      {(title || actions) && (
        <div className="mb-2.5 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            {title && <h2 className="text-sm font-semibold sm:text-base">{title}</h2>}
            {hint && <p className="mt-0.5 text-xs text-mute">{hint}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  )
}

/** One number with a label: the tile of every KPI row. */
export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'up' | 'down' | 'warn' }) {
  return (
    <div className="min-w-0 rounded-xl bg-raised px-3 py-2.5">
      <div className="truncate text-[11px] font-semibold uppercase tracking-wide text-mute">{label}</div>
      <div className={clsx('num mt-0.5 truncate text-lg font-semibold sm:text-xl', tone === 'up' && 'text-up', tone === 'down' && 'text-down', tone === 'warn' && 'text-warn')}>{value}</div>
      {sub && <div className="mt-0.5 truncate text-[11px] text-mute">{sub}</div>}
    </div>
  )
}

export function StatGrid({ children, cols = 4 }: { children: ReactNode; cols?: 2 | 3 | 4 | 5 | 6 }) {
  const c = { 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-3', 4: 'sm:grid-cols-2 lg:grid-cols-4', 5: 'sm:grid-cols-3 lg:grid-cols-5', 6: 'sm:grid-cols-3 lg:grid-cols-6' }[cols]
  return <div className={clsx('grid grid-cols-2 gap-2', c)}>{children}</div>
}

/** A label and a value on one line, for the small fact lists inside cards. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line/60 py-1.5 text-sm last:border-b-0">
      <span className="text-mute">{label}</span>
      <span className="num min-w-0 truncate text-right font-semibold">{children}</span>
    </div>
  )
}

export type Tone = 'up' | 'down' | 'warn' | 'mute' | 'accent'

export function Pill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <Badge tone={tone}>{children}</Badge>
}

export interface Column<T> {
  head: string
  cell: (row: T) => ReactNode
  /** Right-align (numbers). */
  num?: boolean
  className?: string
}

/** A table of one server page with its own loading and empty states and the Previous / Page X of Y / Next controls. */
export function PagedTable<T>({ columns, rows, page, pages, total, onPage, loading, error, empty, rowKey, busy }: { columns: Column<T>[]; rows: T[] | undefined; page: number; pages: number; total: number; onPage: (p: number) => void; loading?: boolean; error?: string | null; empty: string; rowKey: (r: T) => string; busy?: boolean }) {
  if (error) return <Notice tone="error" title="Could not load this list">{error}</Notice>
  if (loading && !rows) {
    return (
      <div className="space-y-2" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-9" />
        ))}
      </div>
    )
  }
  if (!rows || rows.length === 0) return <p className="rounded-2xl bg-raised px-4 py-6 text-center text-sm text-mute">{empty}</p>
  return (
    <div>
      <div className="thin-scroll overflow-x-auto rounded-2xl border border-line">
        <table className="w-full min-w-[640px] border-collapse text-left text-xs">
          <thead className="bg-raised text-mute">
            <tr>
              {columns.map((c) => (
                <th key={c.head} scope="col" className={clsx('whitespace-nowrap px-3 py-2.5 font-semibold', c.num && 'text-right')}>
                  {c.head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={rowKey(r)} className="border-t border-line/70 hover:bg-raised/50">
                {columns.map((c) => (
                  <td key={c.head} className={clsx('px-3 py-2.5 align-top', c.num && 'num whitespace-nowrap text-right', c.className)}>
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager page={page} pages={pages} total={total} onPage={onPage} busy={busy} className="mt-2 flex items-center justify-between gap-2 text-xs text-mute" />
      {pages <= 1 && <p className="mt-2 text-right text-[11px] text-mute">{total} {total === 1 ? 'row' : 'rows'}</p>}
    </div>
  )
}

/** A search field that tells its owner what was typed only once the person stops: a request per keystroke would be wasteful. */
export function SearchBox({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder: string; label: string }) {
  const [text, setText] = useState(value)
  const timer = useRef<number | undefined>(undefined)
  return (
    <label className="relative block">
      <span className="sr-only">{label}</span>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-mute" aria-hidden="true" />
      <input
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          const v = e.target.value
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => onChange(v), 350)
        }}
        placeholder={placeholder}
        className="min-h-[40px] w-full rounded-full border border-line bg-panel py-2 pl-9 pr-3 text-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))] sm:w-64"
      />
    </label>
  )
}

export function Select<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { id: T; label: string }[]; label: string }) {
  return (
    <label className="block">
      <span className="sr-only">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)} className="min-h-[40px] rounded-full border border-line bg-panel px-3 text-sm font-semibold outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]">
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function Check({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label className="inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-full border border-line bg-panel px-3 text-sm font-semibold">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="h-4 w-4 accent-[rgb(var(--fg))]" />
      {label}
    </label>
  )
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.')
