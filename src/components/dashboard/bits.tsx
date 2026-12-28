/** The small pieces every Dashboard section is built from, so they look and behave alike. */
import { clsx } from 'clsx'
import { ExternalLink } from 'lucide-react'
import type { ReactNode } from 'react'
import { money } from '@/trading/report'
import { RANGES, rangeLabel, type Range } from '@/trading/stats'
import { buildTxExplorerUrl } from '@/onchain-facts'

export const toneOf = (n: number): 'up' | 'down' | undefined => (n > 0.000001 ? 'up' : n < -0.000001 ? 'down' : undefined)
export const toneClass = (n: number) => (toneOf(n) === 'up' ? 'text-up' : toneOf(n) === 'down' ? 'text-down' : '')

/** A USDC figure: the number, then the unit small and grey. Blurred by the privacy setting. */
export function Usdc({ value, signed, className, unit = true }: { value: number | null; signed?: boolean; className?: string; unit?: boolean }) {
  if (value === null) return <span className={clsx('text-mute', className)}>-</span>
  return (
    <span className={clsx('num sensitive whitespace-nowrap', signed && toneClass(value), className)}>
      {money(value, '', signed).trim()}
      {unit && <span className="ml-1 text-[0.6em] font-semibold text-mute">USDC</span>}
    </span>
  )
}

const BOX = 'min-w-0 rounded-2xl border border-line bg-panel shadow-card'

/**
 * A block of the Dashboard: a slim titled band with its controls, then the content. `flush` lets a table run to the edges. The
 * body grows, so two cards in one row always end on the same line.
 */
export function Card({ title, note, action, children, className, flush }: { title?: ReactNode; note?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; flush?: boolean }) {
  return (
    <section className={clsx(BOX, 'flex flex-col overflow-hidden', className)}>
      {(title || action) && (
        <header className="flex min-h-[44px] flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line bg-raised/40 px-4 py-1.5">
          <div className="flex min-w-0 items-baseline gap-2">
            {title && <h2 className="truncate text-[13px] font-semibold">{title}</h2>}
            {note && <span className="truncate text-[11px] text-mute">{note}</span>}
          </div>
          {action}
        </header>
      )}
      <div className={clsx('flex flex-1 flex-col', !flush && 'p-4')}>{children}</div>
    </section>
  )
}

/** One figure with its name and, under it, what it is made of. */
export function Stat({ label, children, sub, className }: { label: string; children: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={clsx(BOX, 'px-4 py-3', className)}>
      <div className="truncate text-xs text-mute">{label}</div>
      <div className="num mt-1 truncate text-lg font-semibold tracking-tight">{children}</div>
      {sub !== undefined && <div className="num mt-0.5 truncate text-[11px] leading-snug text-mute">{sub}</div>}
    </div>
  )
}

/** A row of choices as one grey track, the chosen one a white key. */
export function Tabs<T extends string | number>({ value, options, onChange, label }: { value: T; options: readonly { id: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex gap-0.5 rounded-lg bg-raised p-0.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={String(o.id)}
          type="button"
          aria-pressed={o.id === value}
          onClick={() => onChange(o.id)}
          className={clsx('num min-h-[26px] rounded-md px-2.5 text-xs font-semibold', o.id === value ? 'bg-panel text-ink shadow-card' : 'text-mute hover:text-ink')}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

const RANGE_OPTIONS = RANGES.map((r) => ({ id: r, label: rangeLabel(r) }))

export const RangeTabs = ({ value, onChange }: { value: Range; onChange: (r: Range) => void }) => <Tabs value={value} options={RANGE_OPTIONS} onChange={onChange} label="Period" />

/** The link at the right of a card's title band. */
export function CardLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} className="shrink-0 rounded-md px-1.5 py-1 text-xs font-semibold text-mute hover:text-ink">
      {children}
    </a>
  )
}

/** The words in a card that has nothing to draw, and what would fill it. It takes whatever height the card has. */
export function Nothing({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid min-h-[120px] flex-1 place-items-center rounded-xl bg-raised/50 px-4 py-4 text-center">
      <div className="space-y-2">
        <p className="text-xs text-mute">{children}</p>
        {action}
      </div>
    </div>
  )
}

/** The small button of an empty card. */
export function MiniButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="press inline-flex min-h-[30px] items-center rounded-full bg-accent px-3.5 text-xs font-semibold text-accent-ink hover:opacity-90">
      {children}
    </button>
  )
}

export function TxLink({ chainId, hash, label = 'View on the explorer' }: { chainId: number; hash: string; label?: string }) {
  return (
    <a href={buildTxExplorerUrl(chainId, hash)} target="_blank" rel="noopener noreferrer" aria-label={label} title={label} className="inline-flex h-7 w-7 items-center justify-center rounded-full text-mute hover:bg-raised hover:text-ink">
      <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
    </a>
  )
}

export const shortAddress = (a: string) => `${a.slice(0, 6)}...${a.slice(-4)}`
