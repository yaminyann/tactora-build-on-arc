import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts'
import { clsx } from 'clsx'
import { TIMEFRAMES, priceDecimals, sma, type Candle, type Timeframe } from '@/trading/market'
import { useSettings } from '@/trading/settings'
import { compactAmount, compactUsd, fmtPct, priceFmt } from '@/trading/format'
import { Notice, Skeleton } from './ui'

function cssRgb(name: string, alpha = 1): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim().replace(/\s+/g, ' ')
  return `rgb(${v} / ${alpha})`
}

interface Props {
  candles: Candle[]
  loading: boolean
  error: string | null
  timeframe: Timeframe
  /** Footer text naming where the chart comes from. */
  sourceLabel: string | null
  live: boolean
  liveLabel?: string
  /** Last price, used to pick how many decimals the price axis shows. */
  lastPrice?: number | null
  /** The candle volumes are dollars (a DEX pool), not units of the coin (Coinbase). */
  volumeInUsd?: boolean
}

/** Timeframe pills and the two chart toggles. They sit in the header of the chart card. */
export function ChartToolbar({ timeframe, onTimeframe }: { timeframe: Timeframe; onTimeframe: (t: Timeframe) => void }) {
  const { chartVolume: showVol, chartMa: showSma, set } = useSettings()
  const toggles: [string, boolean, (v: boolean) => void][] = [
    ['Vol', showVol, (v) => set('chartVolume', v)],
    ['MA 20', showSma, (v) => set('chartMa', v)],
  ]
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex gap-0.5 rounded-full bg-panel/60 p-1" role="tablist" aria-label="Timeframe">
        {TIMEFRAMES.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={t.id === timeframe}
            onClick={() => onTimeframe(t.id)}
            className={clsx('num min-h-[32px] rounded-full px-3 text-xs font-medium', t.id === timeframe ? 'bg-accent text-accent-ink' : 'text-mute hover:text-ink')}
          >
            {t.id}
          </button>
        ))}
      </div>
      <div className="flex gap-1.5">
        {toggles.map(([label, on, toggle]) => (
          <button
            key={label}
            onClick={() => toggle(!on)}
            aria-pressed={on}
            className={clsx('min-h-[40px] rounded-full px-3.5 text-xs font-semibold', on ? 'bg-accent text-accent-ink' : 'bg-panel/60 text-mute hover:text-ink')}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Open, high, low, close and volume of the candle under the pointer, or of the newest one. */
function CandleLegend({ candle, volumeInUsd }: { candle: Candle; volumeInUsd: boolean }) {
  const moved = candle.open > 0 ? candle.close / candle.open - 1 : 0
  // Too small to show at two decimals: 0.00%, not -0.00%.
  const change = Math.abs(moved) < 0.00005 ? 0 : moved
  const tone = change >= 0 ? 'text-up' : 'text-down'
  const figures: [string, number][] = [
    ['O', candle.open],
    ['H', candle.high],
    ['L', candle.low],
    ['C', candle.close],
  ]
  return (
    <div className="num pointer-events-none absolute left-2 right-16 top-1 z-10 flex flex-wrap items-center gap-x-2.5 text-[11px] leading-5 text-mute">
      {figures.map(([label, value]) => (
        <span key={label}>
          {label} <span className={tone}>{priceFmt(value)}</span>
        </span>
      ))}
      <span className={tone}>{fmtPct(change)}</span>
      {candle.volume > 0 && (
        <span>
          Vol <span className="text-ink">{volumeInUsd ? compactUsd(candle.volume) : compactAmount(candle.volume)}</span>
        </span>
      )}
    </div>
  )
}

export function PriceChart({ candles, loading, error, timeframe, sourceLabel, live, liveLabel = 'Live', lastPrice = null, volumeInUsd = false }: Props) {
  const { theme, accent, chartVolume: showVol, chartMa: showSma, chartType } = useSettings()
  const host = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const smaRef = useRef<ISeriesApi<'Line'> | null>(null)
  const closeRef = useRef<ISeriesApi<'Line'> | null>(null)
  const fitted = useRef('')
  // The time of the candle under the pointer, or null to show the newest one.
  const [hovered, setHovered] = useState<number | null>(null)
  const shown = (hovered === null ? undefined : candles.find((c) => c.time === hovered)) ?? candles[candles.length - 1]

  useEffect(() => {
    if (!host.current) return
    const chart = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: cssRgb('muted'), fontFamily: 'Geist', attributionLogo: false },
      grid: { vertLines: { visible: false }, horzLines: { color: cssRgb('fg', 0.05) } },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: cssRgb('fg', 0.45), style: LineStyle.Dashed, width: 1, labelBackgroundColor: cssRgb('fg') },
        horzLine: { color: cssRgb('fg', 0.45), style: LineStyle.Dashed, width: 1, labelBackgroundColor: cssRgb('fg') },
      },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false },
    })
    chartRef.current = chart
    candleRef.current = chart.addSeries(CandlestickSeries, {
      upColor: cssRgb('candle-up'),
      downColor: cssRgb('candle-down'),
      wickUpColor: cssRgb('candle-up'),
      wickDownColor: cssRgb('candle-down'),
      borderVisible: false,
    })
    volRef.current = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol' })
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })
    closeRef.current = chart.addSeries(LineSeries, { color: cssRgb('fg'), lineWidth: 2, priceLineVisible: true, lastValueVisible: true, visible: false })
    smaRef.current = chart.addSeries(LineSeries, { color: cssRgb('fg', 0.55), lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    chart.subscribeCrosshairMove((param) => setHovered(typeof param.time === 'number' ? param.time : null))
    return () => {
      chart.remove()
      chartRef.current = null
    }
  }, [])

  useEffect(() => {
    chartRef.current?.applyOptions({
      layout: { textColor: cssRgb('muted') },
      grid: { horzLines: { color: cssRgb('fg', 0.05) } },
      crosshair: {
        vertLine: { color: cssRgb('fg', 0.45), labelBackgroundColor: cssRgb('fg') },
        horzLine: { color: cssRgb('fg', 0.45), labelBackgroundColor: cssRgb('fg') },
      },
    })
    candleRef.current?.applyOptions({ upColor: cssRgb('candle-up'), downColor: cssRgb('candle-down'), wickUpColor: cssRgb('candle-up'), wickDownColor: cssRgb('candle-down') })
    smaRef.current?.applyOptions({ color: cssRgb('fg', 0.55) })
    closeRef.current?.applyOptions({ color: cssRgb('fg') })
  }, [theme, accent])

  const sma20 = useMemo(() => sma(candles, 20), [candles])

  // Small prices (0.0001462) need more decimals than the library's default two.
  const decimals = priceDecimals(lastPrice ?? candles[candles.length - 1]?.close ?? null)
  useEffect(() => {
    // The scale's margin can reach below zero, where no price is: leave those labels out instead of showing "-0.0000000".
    const priceFormat = { type: 'custom' as const, minMove: 1 / 10 ** decimals, formatter: (p: number) => (p < -1e-12 ? '' : Math.max(0, p).toFixed(decimals)) }
    candleRef.current?.applyOptions({ priceFormat })
    closeRef.current?.applyOptions({ priceFormat })
    smaRef.current?.applyOptions({ priceFormat })
  }, [decimals])

  useEffect(() => {
    const t = (n: number) => n as UTCTimestamp
    candleRef.current?.setData(candles.map((c) => ({ time: t(c.time), open: c.open, high: c.high, low: c.low, close: c.close })))
    closeRef.current?.setData(candles.map((c) => ({ time: t(c.time), value: c.close })))
    candleRef.current?.applyOptions({ visible: chartType === 'candles' })
    closeRef.current?.applyOptions({ visible: chartType === 'line' })
    volRef.current?.setData(
      showVol ? candles.map((c) => ({ time: t(c.time), value: c.volume, color: c.close >= c.open ? cssRgb('candle-up', 0.3) : cssRgb('candle-down', 0.4) })) : [],
    )
    smaRef.current?.setData(showSma ? sma20.map((p) => ({ time: t(p.time), value: p.value })) : [])
    const key = `${timeframe}:${candles[0]?.time ?? 0}`
    if (candles.length && fitted.current !== key) {
      chartRef.current?.timeScale().fitContent()
      fitted.current = key
    }
  }, [candles, showVol, showSma, sma20, timeframe, chartType])

  return (
    <div className="flex flex-col">
      <div className="relative -mx-1 mt-2 h-[300px] sm:h-[380px] lg:h-[420px]">
        <div ref={host} className="absolute inset-0" />
        {shown && <CandleLegend candle={shown} volumeInUsd={volumeInUsd} />}
        {loading && candles.length === 0 && <Skeleton className="absolute inset-2 rounded-2xl" />}
        {error && (
          <div className="absolute inset-x-3 top-3">
            <Notice tone="error" title="Market data unavailable">
              {error.replace(/\.$/, '')}.
            </Notice>
          </div>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-mute">
        <span>{sourceLabel ?? 'No market data for this asset.'}</span>
        <span className={clsx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold', live ? 'bg-pill-up text-up' : 'bg-raised')}>{live ? liveLabel : 'Not updating'}</span>
      </div>
    </div>
  )
}
