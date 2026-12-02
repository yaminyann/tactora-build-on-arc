import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { clsx } from 'clsx'
import { money, type BarList, type Chart, type Kpi, type ReportData, type Stack } from '@/trading/report'

/**
 * Charts for the Agent's reports, drawn as live SVG from numbers, never as pictures. Each has a hover (and keyboard) readout with
 * the real figure: move the pointer over a point or bar, or focus the chart and use the left and right arrow keys. They are
 * small, take their width from the card they sit in, and use the app's colour tokens so light and dark both work.
 */

function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    setW(el.clientWidth)
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

const H = 150
const PAD = { l: 8, r: 8, t: 12, b: 20 }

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
export function LineChart({ chart }: { chart: Chart }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const pts = chart.points
  const ys = pts.map((p) => p.y)
  const lo = Math.min(0, ...ys)
  const hi = Math.max(0, ...ys)
  const span = hi - lo || 1
  const x = (i: number) => PAD.l + (pts.length === 1 ? (width - PAD.l - PAD.r) / 2 : (i * (width - PAD.l - PAD.r)) / (pts.length - 1))
  const y = (v: number) => PAD.t + ((hi - v) / span) * (H - PAD.t - PAD.b)
  const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.y).toFixed(1)}`).join(' ')
  const area = `${d} L${x(pts.length - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z`
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const rel = e.clientX - r.left - PAD.l
    const i = pts.length === 1 ? 0 : Math.round((rel / (width - PAD.l - PAD.r)) * (pts.length - 1))
    setActive(Math.max(0, Math.min(pts.length - 1, i)))
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? pts.length) - 1))
    else if (e.key === 'ArrowRight') setActive((a) => Math.min(pts.length - 1, (a ?? -1) + 1))
    else if (e.key === 'Escape') setActive(null)
    else return
    e.preventDefault()
  }
  const a = active !== null ? pts[active] : null
  const last = pts[pts.length - 1]
  return (
    <figure className="m-0">
      <figcaption className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="font-semibold">{chart.title}</span>
        <span className="num text-mute">{money(lo, chart.unit)} to {money(hi, chart.unit)}</span>
      </figcaption>
      <div
        ref={ref}
        tabIndex={0}
        role="group"
        aria-label={`${chart.title}. Latest ${money(last.y, chart.unit, true)}. Use the left and right arrow keys to read each day.`}
        className="relative cursor-crosshair touch-none rounded-lg bg-raised/60 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]"
        style={{ height: H }}
        onPointerMove={at}
        onPointerDown={at}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={key}
      >
        {width > 0 && (
          <svg width={width} height={H} aria-hidden="true">
            <line x1={PAD.l} x2={width - PAD.r} y1={y(0)} y2={y(0)} className="stroke-mute/50" strokeDasharray="3 4" />
            {pts.length > 1 && <path d={area} className="fill-ink/10" />}
            <path d={d} fill="none" className="stroke-ink" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            {pts.map((p, i) => (
              <circle key={p.x} cx={x(i)} cy={y(p.y)} r={active === i ? 5 : 2.5} className={clsx(p.y >= 0 ? 'fill-up' : 'fill-down', 'stroke-panel')} strokeWidth={active === i ? 2 : 1} />
            ))}
            {active !== null && <line x1={x(active)} x2={x(active)} y1={PAD.t} y2={H - PAD.b} className="stroke-ink/30" />}
            <text x={PAD.l} y={H - 5} className="fill-mute text-[10px]">{pts[0].x}</text>
            <text x={width - PAD.r} y={H - 5} textAnchor="end" className="fill-mute text-[10px]">{last.x}</text>
          </svg>
        )}
        {a && active !== null && <Tip x={x(active)} width={width} label={a.x} value={money(a.y, chart.unit, true)} />}
      </div>
    </figure>
  )
}

/** One bar per day. The bar under the pointer is highlighted and its figure is read out above. */
export function BarChart({ chart }: { chart: Chart }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [active, setActive] = useState<number | null>(null)
  const pts = chart.points
  const hi = Math.max(1e-9, ...pts.map((p) => p.y))
  const inner = width - PAD.l - PAD.r
  const slot = inner / pts.length
  const bw = Math.max(2, Math.min(28, slot * 0.7))
  const bx = (i: number) => PAD.l + i * slot + (slot - bw) / 2
  const h = (v: number) => Math.max(v > 0 ? 2 : 0, (v / hi) * (H - PAD.t - PAD.b))
  const at = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setActive(Math.max(0, Math.min(pts.length - 1, Math.floor((e.clientX - r.left - PAD.l) / slot))))
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') setActive((a) => Math.max(0, (a ?? pts.length) - 1))
    else if (e.key === 'ArrowRight') setActive((a) => Math.min(pts.length - 1, (a ?? -1) + 1))
    else if (e.key === 'Escape') setActive(null)
    else return
    e.preventDefault()
  }
  const a = active !== null ? pts[active] : null
  return (
    <figure className="m-0">
      <figcaption className="mb-1 flex items-baseline justify-between gap-2 text-xs">
        <span className="font-semibold">{chart.title}</span>
        <span className="num text-mute">max {money(hi, chart.unit)}</span>
      </figcaption>
      <div
        ref={ref}
        tabIndex={0}
        role="group"
        aria-label={`${chart.title}, ${pts.length} days. Use the left and right arrow keys to read each day.`}
        className="relative cursor-crosshair touch-none rounded-lg bg-raised/60 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-[rgb(var(--ring))]"
        style={{ height: H }}
        onPointerMove={at}
        onPointerDown={at}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={key}
      >
        {width > 0 && (
          <svg width={width} height={H} aria-hidden="true">
            <line x1={PAD.l} x2={width - PAD.r} y1={H - PAD.b} y2={H - PAD.b} className="stroke-line" />
            {pts.map((p, i) => (
              <rect key={p.x} x={bx(i)} y={H - PAD.b - h(p.y)} width={bw} height={h(p.y)} rx={3} className={active === i ? 'fill-brand' : 'fill-ink/80'} />
            ))}
            <text x={PAD.l} y={H - 5} className="fill-mute text-[10px]">{pts[0].x}</text>
            <text x={width - PAD.r} y={H - 5} textAnchor="end" className="fill-mute text-[10px]">{pts[pts.length - 1].x}</text>
          </svg>
        )}
        {a && active !== null && <Tip x={bx(active) + bw / 2} width={width} label={a.x} value={money(a.y, chart.unit)} />}
      </div>
    </figure>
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
      <div className="mb-1.5 text-xs font-semibold">{list.title}</div>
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
