/** The small pieces every Dashboard section is built from, so they look and behave alike. */
import { clsx } from 'clsx'
import { ExternalLink } from 'lucide-react'
import type { ReactNode } from 'react'
import { money } from '@/trading/report'
import { RANGES, rangeLabel, type Range } from '@/trading/stats'
import { buildTxExplorerUrl } from '@/onchain-facts'
import { Chip } from '../ui'

export const toneOf = (n: number): 'up' | 'down' | undefined => (n > 0.000001 ? 'up' : n < -0.000001 ? 'down' : undefined)

/** A USDC figure: the number, then the unit small and grey. Blurred by the privacy setting. */
export function Usdc({ value, signed, className, unit = true }: { value: number | null; signed?: boolean; className?: string; unit?: boolean }) {
  if (value === null) return <span className={clsx('text-mute', className)}>-</span>
  return (
    <span className={clsx('num sensitive whitespace-nowrap', signed && toneOf(value) === 'up' && 'text-up', signed && toneOf(value) === 'down' && 'text-down', className)}>
      {money(value, '', signed).trim()}
      {unit && <span className="ml-1 text-[0.65em] font-semibold text-mute">USDC</span>}
    </span>
  )
}

export function Card({ title, note, action, children, className }: { title?: string; note?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('min-w-0 rounded-[22px] bg-panel p-4 shadow-card sm:p-5', className)}>
      {(title || action) && (
        <header className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            {title && <h2 className="text-sm font-semibold">{title}</h2>}
            {note && <p className="text-[11px] text-mute">{note}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  )
}

/** One figure with its name and, under it, what it is made of. */
export function Stat({ label, children, sub, className }: { label: string; children: ReactNode; sub?: ReactNode; className?: string }) {
  return (
    <div className={clsx('min-w-0 rounded-[18px] bg-panel px-4 py-3 shadow-card', className)}>
      <div className="truncate text-xs text-mute">{label}</div>
      <div className="num mt-1 truncate text-xl font-semibold tracking-tight">{children}</div>
      {sub !== undefined && <div className="num mt-0.5 text-[11px] leading-snug text-mute">{sub}</div>}
    </div>
  )
}

export function RangePills({ value, onChange }: { value: Range; onChange: (r: Range) => void }) {
  return (
    <div className="flex gap-1.5" role="group" aria-label="Period">
      {RANGES.map((r) => (
        <Chip key={r} active={value === r} onClick={() => onChange(r)}>
          {rangeLabel(r)}
        </Chip>
      ))}
    </div>
  )
}

/** The words in a card that has nothing to draw, and what would fill it. */
export function Nothing({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid min-h-[140px] place-items-center rounded-2xl bg-raised/50 px-4 text-center">
      <div className="space-y-2">
        <p className="text-xs text-mute">{children}</p>
        {action}
      </div>
    </div>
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
