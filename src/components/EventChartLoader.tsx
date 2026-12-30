import { clsx } from 'clsx'

/*
 * What a chart shows while its data is on the way: faint gridlines, candles that breathe in sequence, a price line drawn
 * through them and a light that sweeps across, like a terminal warming up. Transforms and opacity only (index.css), so it
 * stays smooth on a phone; with motion off it is a still sketch of a chart. It announces itself to screen readers.
 */

// Each candle: where its body starts and how tall it is, in percent of the plot. Rises and falls like a quiet session.
const CANDLES: [top: number, height: number][] = [
  [56, 14], [50, 16], [53, 10], [44, 18], [40, 14], [46, 12], [38, 16], [33, 12], [36, 18], [45, 14],
  [50, 16], [44, 12], [37, 16], [30, 18], [33, 10], [26, 16], [22, 14], [28, 12], [34, 18], [28, 14],
  [23, 12], [18, 16], [22, 10], [14, 18],
]
// A candle closing above its open is one that starts lower than the last one did.
const up = (i: number) => i === 0 || CANDLES[i][0] <= CANDLES[i - 1][0]
const TRACE = CANDLES.map(([top, height], i) => `${i === 0 ? 'M' : 'L'}${((i + 0.5) * (100 / CANDLES.length)).toFixed(2)} ${(top + (up(i) ? 0 : height)).toFixed(1)}`).join(' ')

export function EventChartLoader({ className, label = 'Loading market data', caption = true }: { className?: string; label?: string; caption?: boolean }) {
  return (
    <div role="status" className={clsx('flex flex-col overflow-hidden rounded-2xl', className)}>
      <span className="sr-only">{label}</span>
      <div className="relative min-h-0 flex-1 overflow-hidden" aria-hidden="true">
        {[20, 40, 60, 80].map((p) => (
          <span key={p} className="absolute inset-x-0 h-px bg-line" style={{ top: `${p}%` }} />
        ))}
        <div className="absolute inset-0 flex gap-[2px] px-1 sm:gap-1">
          {CANDLES.map(([top, height], i) => (
            <span key={i} className="relative flex-1">
              <span className={clsx('anim-candle absolute inset-x-[18%] rounded-[2px]', up(i) ? 'bg-[rgb(var(--candle-up))]' : 'bg-[rgb(var(--candle-down))]')} style={{ top: `${top}%`, height: `${height}%`, animationDelay: `${i * 55}ms` }} />
            </span>
          ))}
        </div>
        <div className="anim-trace absolute inset-0 overflow-hidden">
          <div className="anim-trace-back absolute inset-0">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full text-brand">
              <path d={TRACE} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            </svg>
          </div>
        </div>
        <span className="anim-sweep absolute inset-0 bg-gradient-to-r from-transparent via-white/55 to-transparent dark:via-white/[0.08]" />
      </div>
      {caption && (
        <p className="pt-2 text-center text-xs font-medium text-mute" aria-hidden="true">
          {label}
        </p>
      )}
    </div>
  )
}
