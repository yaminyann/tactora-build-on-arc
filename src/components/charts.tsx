import { useState, type KeyboardEvent, type PointerEvent } from 'react'
import { clsx } from 'clsx'
import { money, type BarList, type Chart, type Kpi, type ReportData, type Stack } from '@/trading/report'
import { useWidth } from '@/lib/useWidth'

/**
 * Charts for the Agent's reports, drawn as live SVG from numbers, never as pictures. Each has a hover (and keyboard) readout with
 * the real figure: move the pointer over a point or bar, or focus the chart and use the left and right arrow keys. They are
 * small, take their width from the card they sit in, and use the app's colour tokens so light and dark both work.
 */

const H = 150
const PAD = { l: 8, r: 8, t: 12, b: 20 }

/** Options of the larger charts on the Dashboard: taller, with hairline grid values on the left and the title given by the card. */
export interface ChartOptions {
  height?: number
  grid?: boolean
  header?: boolean
}

/** A round step (1, 2 or 5 times a power of ten) that cuts `span` into about `parts`. */
function niceStep(span: number, parts = 3): number {
  const raw = span / parts
  if (!(raw > 0)) return 1
  const unit = 10 ** Math.floor(Math.log10(raw))
  const f = raw / unit
  return (f > 5 ? 10 : f > 2 ? 5 : f > 1 ? 2 : 1) * unit
}

/** "1.2k", "3.4M": axis values only, the readout always gives the exact figure. */
function compactNumber(n: number): string {
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 1e6) return `${sign}${+(abs / 1e6).toFixed(1)}M`
  if (abs >= 1e3) return `${sign}${+(abs / 1e3).toFixed(1)}k`
  return `${sign}${+abs.toFixed(abs < 1 ? 2 : abs < 10 ? 1 : 0)}`
}

function ticks(lo: number, hi: number): number[] {
  const step = niceStep(hi - lo || Math.abs(hi) || 1)
  const out: number[] = []
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v)
  return out
}

/** The first and last days; a wide gridded chart also names some between, about one every 120px. A few bars are all named. */
function XLabels({ pts, height, left, width, grid, at, centred }: { pts: { x: string }[]; height: number; left: number; width: number; grid: boolean; at: (i: number) => number; centred?: boolean }) {
  // A handful of short names, such as the days of the week, all fit.
  const count = Math.min(pts.length, grid ? (pts.length <= 7 ? pts.length : Math.max(2, Math.floor((width - left - PAD.r) / 120))) : 2)
  const picks = count < 2 ? [0] : Array.from({ length: count }, (_, k) => Math.round((k * (pts.length - 1)) / (count - 1)))
  return (
    <>
      {picks.map((i, k) => {
        const first = !centred && k === 0
        const last = !centred && k > 0 && k === picks.length - 1
        return (
          <text key={i} x={first ? left : last ? width - PAD.r : at(i)} y={height - 5} textAnchor={first ? 'start' : last ? 'end' : 'middle'} className="fill-mute text-[10px]">
            {pts[i].x}
          </text>
        )
      })}
    </>
  )
}

/** Left and right arrows walk the points, Escape puts the readout away. */
function stepper(n: number, setActive: (next: (a: number | null) => number | null) => void) {
  return (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? n) - 1))
    else if (e.key === 'ArrowRight') setActive((a) => Math.min(n - 1, (a ?? -1) + 1))
    else if (e.key === 'Escape') setActive(() => null)
    else return
    e.preventDefault()
  }
}

function Tip({ x, label, value, width }: { x: number; label: string; value: string; width: number }) {
  // The readout stays inside the card: it sits to the right of the pointer until the right edge, then flips to the left.
  const flip = x > width - 150
  return (
    <div className="pointer-events-none absolute top-1 z-10 rounded-lg border border-line bg-panel px-2.5 py-1.5 text-xs shadow-card" style={{ left: flip ? undefined : x + 10, right: flip ? width - x + 10 : undefined }} role="status">
      <div className="text-mute">{label}</div>
      <div className="num font-semibold">{value}</div>
    </div>
  )
}

/** A running total over time (the PnL curve). The zero line is always drawn so gains and losses read at a glance. */
export function LineChart({ chart, height = H, grid = false, header = true }: { chart: Chart } & ChartOptions) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const pts = chart.points
  const ys = pts.map((p) => p.y)
  const flat = grid && ys.every((v) => v === 0)
  const lo = flat ? -1 : Math.min(0, ...ys)
  const hi = flat ? 1 : Math.max(0, ...ys)
  const span = hi - lo || 1
  const left = grid ? 40 : PAD.l
  const x = (i: number) => left + (pts.length === 1 ? (width - left - PAD.r) / 2 : (i * (width - left - PAD.r)) / (pts.length - 1))
  const y = (v: number) => PAD.t + ((hi - v) / span) * (height - PAD.t - PAD.b)
  const dots = !flat && (!grid || pts.length <= 31)
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ')
  const area = `${d} L${x(pts.length - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z`
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const rel = e.clientX - r.left - left
    const i = pts.length === 1 ? 0 : Math.round((rel / (width - left - PAD.r)) * (pts.length - 1))
    setActive(Math.max(0, Math.min(pts.length - 1, i)))
  }
  const key = stepper(pts.length, setActive)
  const a = active !== null ? pts[active] : null
  const last = pts[pts.length - 1]
  return (
    <figure className="m-0">
      {header && (
        <figcaption className="mb-1 flex items-baseline justify-between gap-2 text-xs">
          <span className="font-semibold">{chart.title}</span>
          <span className="num text-mute">{money(lo, chart.unit)} to {money(hi, chart.unit)}</span>
        </figcaption>
      )}
      <div
        ref={ref}
        tabIndex={0}
        role="group"
        aria-label={`${chart.title}. Latest ${money(last.y, chart.unit, true)}. Use the left and right arrow keys to read each day.`}
        className={clsx('relative cursor-crosshair touch-none rounded-lg outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]', !grid && 'bg-raised/60')}
        style={{ height }}
        onPointerMove={at}
        onPointerDown={at}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={key}
      >
        {width > 0 && (
          <svg width={width} height={height} aria-hidden="true">
            {grid &&
              (flat ? [0] : ticks(lo, hi)).map((v) => (
                <g key={v}>
                  <line x1={left} x2={width - PAD.r} y1={y(v)} y2={y(v)} className={v === 0 ? 'stroke-mute/50' : 'stroke-line'} />
                  <text x={left - 6} y={y(v) + 3} textAnchor="end" className="fill-mute text-[10px]">
                    {compactNumber(v)}
                  </text>
                </g>
              ))}
            {!grid && <line x1={left} x2={width - PAD.r} y1={y(0)} y2={y(0)} className="stroke-mute/50" strokeDasharray="3 4" />}
            {pts.length > 1 && <path d={area} className="fill-ink/10" />}
            <path d={d} fill="none" className="stroke-ink" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {pts.map((p, i) =>
              dots || active === i ? (
                <circle key={p.x} cx={x(i)} cy={y(p.y)} r={active === i ? 5 : 2.5} className={clsx(p.y >= 0 ? 'fill-up' : 'fill-down', 'stroke-panel')} strokeWidth={active === i ? 2 : 1} />
              ) : null,
            )}
            {active !== null && <line x1={x(active)} x2={x(active)} y1={PAD.t} y2={height - PAD.b} className="stroke-ink/30" />}
            <XLabels pts={pts} height={height} left={left} width={width} grid={grid} at={x} />
          </svg>
        )}
        {a && active !== null && <Tip x={x(active)} width={width} label={a.x} value={money(a.y, chart.unit, true)} />}
      </div>
    </figure>
  )
}

/** A column with its top corners rounded and its base square on the baseline. */
const column = (x: number, y: number, w: number, h: number, r: number) => {
  const c = Math.min(r, w / 2, h)
  return `M${x},${y + h} V${y + c} Q${x},${y} ${x + c},${y} H${x + w - c} Q${x + w},${y} ${x + w},${y + c} V${y + h} Z`
}

/** One bar per day. The bar under the pointer is highlighted and its figure is read out above. */
export function BarChart({ chart, height = H, grid = false, header = true }: { chart: Chart } & ChartOptions) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const pts = chart.points
  const none = grid && pts.every((p) => p.y === 0)
  const max = Math.max(1e-9, ...pts.map((p) => p.y))
  // With a grid the scale ends on a round value above the tallest bar.
  const step = grid ? niceStep(max) : 0
  const hi = none ? 1 : grid ? Math.max(max, Math.ceil(max / step) * step) : max
  const marks = none ? [0] : grid ? ticks(0, hi) : []
  const left = grid ? 40 : PAD.l
  const inner = width - left - PAD.r
  const slot = inner / pts.length
  const bw = Math.max(2, Math.min(grid ? 22 : 28, slot * 0.7))
  const bx = (i: number) => left + i * slot + (slot - bw) / 2
  const h = (v: number) => Math.max(v > 0 ? 2 : 0, (v / hi) * (height - PAD.t - PAD.b))
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setActive(Math.max(0, Math.min(pts.length - 1, Math.floor((e.clientX - r.left - left) / slot))))
  }
  const key = stepper(pts.length, setActive)
  const a = active !== null ? pts[active] : null
  return (
    <figure className="m-0">
      {header && (
        <figcaption className="mb-1 flex items-baseline justify-between gap-2 text-xs">
          <span className="font-semibold">{chart.title}</span>
          <span className="num text-mute">max {money(hi, chart.unit)}</span>
        </figcaption>
      )}
      <div
        ref={ref}
        tabIndex={0}
        role="group"
        aria-label={`${chart.title}, ${pts.length} bars. Use the left and right arrow keys to read each one.`}
        className={clsx('relative cursor-crosshair touch-none rounded-lg outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]', !grid && 'bg-raised/60')}
        style={{ height }}
        onPointerMove={at}
        onPointerDown={at}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={key}
      >
        {width > 0 && (
          <svg width={width} height={height} aria-hidden="true">
            {marks.map((v) => (
              <g key={v}>
                <line x1={left} x2={width - PAD.r} y1={height - PAD.b - (v / hi) * (height - PAD.t - PAD.b)} y2={height - PAD.b - (v / hi) * (height - PAD.t - PAD.b)} className="stroke-line" />
                <text x={left - 6} y={height - PAD.b - (v / hi) * (height - PAD.t - PAD.b) + 3} textAnchor="end" className="fill-mute text-[10px]">
                  {compactNumber(v)}
                </text>
              </g>
            ))}
            {!grid && <line x1={left} x2={width - PAD.r} y1={height - PAD.b} y2={height - PAD.b} className="stroke-line" />}
            {pts.map((p, i) => (h(p.y) > 0 ? <path key={p.x} d={column(bx(i), height - PAD.b - h(p.y), bw, h(p.y), 4)} className={active === i ? 'fill-brand' : 'fill-ink/80'} /> : null))}
            <XLabels pts={pts} height={height} left={left} width={width} grid={grid} at={(i) => bx(i) + bw / 2} centred={grid && pts.length <= 7} />
          </svg>
        )}
        {a && active !== null && <Tip x={bx(active) + bw / 2} width={width} label={a.x} value={money(a.y, chart.unit)} />}
      </div>
    </figure>
  )
}

/** A column hanging from the zero line, with its bottom corners rounded. */
const hanging = (x: number, y: number, w: number, h: number, r: number) => {
  const c = Math.min(r, w / 2, h)
  return `M${x},${y} V${y + h - c} Q${x},${y + h} ${x + c},${y + h} H${x + w - c} Q${x + w},${y + h} ${x + w},${y + h - c} V${y} Z`
}

/** One bar a day: a gain rises from the zero line, a loss hangs below it, so a bad day reads at a glance. */
export function SignedBars({ title, unit, points, height = 120 }: { title: string; unit: string; points: { x: string; y: number }[]; height?: number }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const max = Math.max(1e-9, ...points.map((p) => Math.abs(p.y)))
  const slot = (width - PAD.l - PAD.r) / points.length
  const bw = Math.max(2, Math.min(14, slot * 0.7))
  const bx = (i: number) => PAD.l + i * slot + (slot - bw) / 2
  const half = (height - PAD.t - PAD.b) / 2
  const zero = PAD.t + half
  const h = (v: number) => (v === 0 ? 0 : Math.max(2, (Math.abs(v) / max) * half))
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setActive(Math.max(0, Math.min(points.length - 1, Math.floor((e.clientX - r.left - PAD.l) / slot))))
  }
  const a = active !== null ? points[active] : null
  return (
    <div
      ref={ref}
      tabIndex={0}
      role="group"
      aria-label={`${title}, ${points.length} days. Use the left and right arrow keys to read each one.`}
      className="relative cursor-crosshair touch-none rounded-lg outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]"
      style={{ height }}
      onPointerMove={at}
      onPointerDown={at}
      onPointerLeave={() => setActive(null)}
      onBlur={() => setActive(null)}
      onKeyDown={stepper(points.length, setActive)}
    >
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          <line x1={PAD.l} x2={width - PAD.r} y1={zero} y2={zero} className="stroke-mute/40" />
          {points.map((p, i) =>
            p.y === 0 ? null : (
              <path key={p.x} d={p.y > 0 ? column(bx(i), zero - h(p.y), bw, h(p.y), 3) : hanging(bx(i), zero, bw, h(p.y), 3)} className={clsx(p.y > 0 ? 'fill-up' : 'fill-down', active !== null && active !== i && 'opacity-50')} />
            ),
          )}
          <XLabels pts={points} height={height} left={PAD.l} width={width} grid={false} at={(i) => bx(i) + bw / 2} />
        </svg>
      )}
      {a && active !== null && <Tip x={bx(active) + bw / 2} width={width} label={a.x} value={money(a.y, unit, true)} />}
    </div>
  )
}

const SEGMENT = ['bg-ink', 'bg-brand', 'bg-mute']

/** One bar cut into parts (protocol fee, flat fee, gas). The part under the pointer or focus is read out below. */
export function StackBar({ stack }: { stack: Stack }) {
  const [active, setActive] = useState<number | null>(null)
  const total = stack.parts.reduce((s, p) => s + p.value, 0)
  const a = active !== null ? stack.parts[active] : null
  return (
    <figure className="m-0">
      <figcaption className="mb-1 text-xs font-semibold">{stack.title}</figcaption>
      <div className="flex h-5 w-full gap-0.5 overflow-hidden rounded-full bg-raised" role="group" aria-label={`${stack.title}: ${stack.parts.map((p) => `${p.name} ${p.display}`).join(', ')}`}>
        {total > 0 &&
          stack.parts.map((p, i) =>
            p.value > 0 ? (
              <button
                key={p.name}
                type="button"
                aria-label={`${p.name} ${p.display}`}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                className={clsx('h-full min-w-[6px] outline-none transition-opacity focus-visible:ring-2 focus-visible:ring-[rgb(var(--ring))]', SEGMENT[i % SEGMENT.length], active !== null && active !== i && 'opacity-40')}
                style={{ flexGrow: p.value }}
              />
            ) : null,
          )}
      </div>
      <div className="mt-1.5 flex min-h-[18px] flex-wrap items-center gap-x-3 gap-y-1 text-xs" role="status">
        {a ? (
          <span className="num font-semibold">
            {a.name}: {a.display} ({total > 0 ? Math.round((a.value / total) * 100) : 0}%)
          </span>
        ) : (
          stack.parts.map((p, i) => (
            <span key={p.name} className="inline-flex items-center gap-1.5 text-mute">
              <span className={clsx('h-2 w-2 rounded-full', SEGMENT[i % SEGMENT.length])} aria-hidden="true" />
              {p.name} <span className="num text-ink">{p.display}</span>
            </span>
          ))
        )}
      </div>
    </figure>
  )
}

export function KpiGrid({ kpis }: { kpis: Kpi[] }) {
  return (
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {kpis.map((k) => (
        <div key={k.label} className="min-w-0 rounded-xl bg-raised px-3 py-2">
          <dt className="truncate text-[11px] text-mute">{k.label}</dt>
          <dd className={clsx('num mt-0.5 truncate text-sm font-semibold sm:text-base', k.tone === 'up' && 'text-up', k.tone === 'down' && 'text-down')}>{k.value}</dd>
          {k.hint && <div className="num truncate text-[11px] text-mute">{k.hint}</div>}
        </div>
      ))}
    </dl>
  )
}

/** Progress bars: one row per token with its figure. Gains fill green, losses red, shares of a whole fill grey. */
export function BarListView({ list }: { list: BarList }) {
  return (
    <div>
      {list.title && <div className="mb-1.5 text-xs font-semibold">{list.title}</div>}
      <ul className="space-y-2">
        {list.items.map((b) => (
          <li key={b.name}>
            <div className="flex items-baseline justify-between gap-2 text-xs">
              <span className="font-semibold">{b.name}</span>
              <span className={clsx('num', b.tone === 'up' && 'text-up', b.tone === 'down' && 'text-down')}>{b.display}</span>
            </div>
            <div
              className="mt-1 h-2 overflow-hidden rounded-full bg-raised"
              role="progressbar"
              aria-label={`${b.name} ${b.display}`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(b.share * 100)}
            >
              <div className={clsx('h-full rounded-full', b.tone === 'up' ? 'bg-up' : b.tone === 'down' ? 'bg-down' : 'bg-ink/70')} style={{ width: `${Math.max(b.share > 0 ? 2 : 0, Math.min(100, b.share * 100))}%` }} />
            </div>
            {b.sub && <div className="num mt-0.5 text-[11px] text-mute">{b.sub}</div>}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** A whole report: tiles, charts, bars, notes. */
export function ReportView({ report }: { report: ReportData }) {
  return (
    <div className="mt-2 space-y-3">
      <div className="text-sm font-semibold">{report.title}</div>
      {report.kpis.length > 0 && <KpiGrid kpis={report.kpis} />}
      {report.charts.map((c) => (c.kind === 'line' ? <LineChart key={c.title} chart={c} /> : <BarChart key={c.title} chart={c} />))}
      {report.stacks.map((s) => (
        <StackBar key={s.title} stack={s} />
      ))}
      {report.lists.map((l) => (
        <BarListView key={l.title} list={l} />
      ))}
      {report.notes.length > 0 && (
        <ul className="space-y-1 text-[11px] text-mute">
          {report.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  )
}
