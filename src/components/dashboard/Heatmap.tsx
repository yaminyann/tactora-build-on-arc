import { useMemo, useState, type KeyboardEvent } from 'react'
import { clsx } from 'clsx'
import { useWidth } from '@/lib/useWidth'
import { dayLabel, heatWeeks } from '@/trading/stats'
import { money, type PnlDto } from '@/trading/report'

/** One sequential hue, light to dark: the number of trades of a day. */
const LEVELS = ['bg-raised', 'bg-brand/25', 'bg-brand/45', 'bg-brand/70', 'bg-brand'] as const
const WEEKDAYS = ['Mon', '', 'Wed', '', 'Fri', '', '']

/**
 * Trading days of the last weeks as a calendar: one column per week, one square per day, darker for more trades. As many weeks
 * (up to a year) as the card is wide enough for. Point at a square, or focus the grid and use the arrow keys, to read the day.
 */
export function Heatmap({ daily }: { daily: PnlDto['daily'] }) {
  const [box, width] = useWidth<HTMLDivElement>()
  const count = width ? Math.max(12, Math.min(52, Math.floor((width - 30) / 18))) : 26
  const weeks = useMemo(() => heatWeeks(daily, count), [daily, count])
  const [at, setAt] = useState<[number, number] | null>(null)
  const active = at ? (weeks[at[0]]?.[at[1]] ?? null) : null
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    if (e.key === 'Escape') return setAt(null)
    const d = step[e.key]
    if (!d) return
    e.preventDefault()
    setAt((cur) => {
      const last = weeks.length - 1
      const [w, i] = cur ?? [last, weeks[last].filter(Boolean).length - 1]
      const next: [number, number] = cur ? [Math.min(last, Math.max(0, w + d[0])), Math.min(6, Math.max(0, i + d[1]))] : [w, i]
      return weeks[next[0]]?.[next[1]] ? next : [w, i]
    })
  }
  const total = weeks.flat().reduce((s, d) => s + (d?.trades ?? 0), 0)
  return (
    <div ref={box}>
      <div
        tabIndex={0}
        role="group"
        aria-label={`Trading days of the last ${weeks.length} weeks, ${total} trades. Use the arrow keys to read a day.`}
        onKeyDown={key}
        onBlur={() => setAt(null)}
        onPointerLeave={() => setAt(null)}
        className="rounded-lg outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]"
      >
        <div className="flex gap-[3px]">
          <div className="mr-1 flex shrink-0 flex-col gap-[3px] text-[10px] leading-none text-mute" aria-hidden="true">
            {WEEKDAYS.map((d, i) => (
              <span key={i} className="flex flex-1 items-center">
                {d}
              </span>
            ))}
          </div>
          {weeks.map((w, x) => (
            <div key={x} className="flex min-w-0 max-w-[18px] flex-1 flex-col gap-[3px]">
              {w.map((d, y) =>
                d ? (
                  <span
                    key={d.day}
                    aria-hidden="true"
                    onPointerEnter={() => setAt([x, y])}
                    onPointerDown={() => setAt([x, y])}
                    className={clsx('aspect-square w-full rounded-[4px]', LEVELS[d.level], at && at[0] === x && at[1] === y && 'ring-2 ring-ink')}
                  />
                ) : (
                  <span key={`future-${y}`} aria-hidden="true" className="aspect-square w-full" />
                ),
              )}
            </div>
          ))}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-mute">
        <span role="status" className="num">
          {active ? `${dayLabel(active.day, true)}: ${active.trades} ${active.trades === 1 ? 'trade' : 'trades'}${active.trades ? `, ${money(active.volume)}` : ''}` : `${total} ${total === 1 ? 'trade' : 'trades'} in ${weeks.length} weeks`}
        </span>
        <span className="flex items-center gap-1" aria-hidden="true">
          Fewer
          {LEVELS.map((c) => (
            <span key={c} className={clsx('h-2.5 w-2.5 rounded-[3px]', c)} />
          ))}
          More
        </span>
      </div>
    </div>
  )
}
