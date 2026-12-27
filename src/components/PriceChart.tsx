import { useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from 'lightweight-charts'
import { Camera, ChartCandlestick, ChartLine, Maximize2, Minimize2 } from 'lucide-react'
import { clsx } from 'clsx'
import { TIMEFRAMES, priceDecimals, sma, type Candle, type Timeframe } from '@/trading/market'
import { useSettings } from '@/trading/settings'
import { compactAmount, compactUsd, fmtPct, priceFmt } from '@/trading/format'
import { LogoMark } from './Logo'
import { Notice, Skeleton } from './ui'

function cssRgb(name: string, alpha = 1): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim().replace(/\s+/g, ' ')
  return `rgb(${v} / ${alpha})`
}

/** A price the chart marks with a line: one of the trader's open orders on this token. */
export interface OrderLine {
  price: number
  title: string
  side: 'buy' | 'sell'
}

type Scale = 'linear' | 'log' | 'percent'

/** What the toolbar asks of the drawn chart. */
interface ChartApi {
  shot: () => HTMLCanvasElement | null
  fit: () => void
}

interface Props {
  candles: Candle[]
  loading: boolean
  error: string | null
  timeframe: Timeframe
  onTimeframe: (t: Timeframe) => void
  /** Footer text naming where the chart comes from. */
  sourceLabel: string | null
  live: boolean
  liveLabel?: string
  /** Last price, used to pick how many decimals the price axis shows. */
  lastPrice?: number | null
  /** The candle volumes are dollars (a DEX pool), not units of the coin (Coinbase). */
  volumeInUsd?: boolean
  /** Shown instead of the chart when there is nothing to draw. */
  noChart?: ReactNode
  /** The "Info" tab: facts about the token and its pool. */
  info: ReactNode
  /** The trader's open orders on this token. */
  lines?: OrderLine[]
  /** For the screenshot's file name. */
  name: string
  /** The token's name, price and figures, above the chart. */
  header?: ReactNode
}

function Tool({ label, active, onClick, children }: { label: string; active?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={clsx('num grid h-7 min-w-[28px] place-items-center rounded-full px-2 text-[11px] font-semibold', active ? 'bg-accent text-accent-ink' : 'text-mute hover:bg-panel hover:text-ink')}
    >
      {children}
    </button>
  )
}

/** The time in UTC, as the chart's axis reads it. Its own component, so the second tick re-renders only this. */
function UtcClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  return <span className="num hidden sm:inline">{now.toISOString().slice(11, 19)} (UTC)</span>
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

interface CanvasProps {
  api: MutableRefObject<ChartApi | null>
  candles: Candle[]
  timeframe: Timeframe
  lastPrice: number | null
  scale: Scale
  lines: OrderLine[]
  onHover: (time: number | null) => void
}

/** The drawn chart itself. It lives as long as there is something to draw, so switching tabs keeps the zoom. */
function Canvas({ api, candles, timeframe, lastPrice, scale, lines, onHover }: CanvasProps) {
  const { theme, accent, chartVolume: showVol, chartMa: showSma, chartType } = useSettings()
  const host = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const candleRef = useRef<ISeriesApi<'Candlestick'> | null>(null)
  const volRef = useRef<ISeriesApi<'Histogram'> | null>(null)
  const smaRef = useRef<ISeriesApi<'Line'> | null>(null)
  const closeRef = useRef<ISeriesApi<'Line'> | null>(null)
  const priceLines = useRef<{ series: ISeriesApi<'Candlestick'> | ISeriesApi<'Line'>; line: IPriceLine }[]>([])
  const fitted = useRef('')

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
    chart.subscribeCrosshairMove((param) => onHover(typeof param.time === 'number' ? param.time : null))
    api.current = {
      shot: () => chart.takeScreenshot(),
      fit: () => {
        chart.priceScale('right').applyOptions({ autoScale: true })
        chart.timeScale().fitContent()
      },
    }
    return () => {
      api.current = null
      priceLines.current = []
      chart.remove()
      chartRef.current = null
    }
  }, [api, onHover])

  useEffect(() => {
    // A frame later: the settings provider flips the theme class in its own effect, which runs after this one.
    const frame = requestAnimationFrame(() => {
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
    })
    return () => cancelAnimationFrame(frame)
  }, [theme, accent])

  useEffect(() => {
    const mode = scale === 'log' ? PriceScaleMode.Logarithmic : scale === 'percent' ? PriceScaleMode.Percentage : PriceScaleMode.Normal
    chartRef.current?.priceScale('right').applyOptions({ mode, autoScale: true })
  }, [scale])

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

  // Order lines sit on whichever price series is showing. Keyed by their content, so a re-render does not redraw them.
  const linesKey = lines.map((l) => `${l.side}:${l.price}:${l.title}`).join('|')
  useEffect(() => {
    for (const { series, line } of priceLines.current) series.removePriceLine(line)
    priceLines.current = []
    const series = chartType === 'line' ? closeRef.current : candleRef.current
    if (!series) return
    priceLines.current = lines.map((l) => ({
      series,
      line: series.createPriceLine({ price: l.price, color: cssRgb(l.side === 'buy' ? 'up' : 'down'), lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: true, title: l.title }),
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps -- linesKey stands for the lines
  }, [linesKey, chartType, theme])

  return <div ref={host} className="absolute inset-0" />
}

/**
 * The chart card: Chart and Info tabs, timeframes and chart tools, the chart with its OHLC legend, and a footer with the
 * data source and the price scale.
 */
export function ChartCard({ candles, loading, error, timeframe, onTimeframe, sourceLabel, live, liveLabel = 'Live', lastPrice = null, volumeInUsd = false, noChart, info, lines = [], name, header }: Props) {
  const { chartVolume: showVol, chartMa: showSma, chartType, set } = useSettings()
  const [tab, setTab] = useState<'chart' | 'info'>('chart')
  const [scale, setScale] = useState<Scale>('linear')
  const [showOrders, setShowOrders] = useState(true)
  const [hovered, setHovered] = useState<number | null>(null)
  const [full, setFull] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const api = useRef<ChartApi | null>(null)
  const shown = (hovered === null ? undefined : candles.find((c) => c.time === hovered)) ?? candles[candles.length - 1]

  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement === card.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  const toggleFull = () => void (document.fullscreenElement ? document.exitFullscreen() : card.current?.requestFullscreen?.())

  const screenshot = () => {
    const chart = api.current?.shot()
    if (!chart) return
    // The chart is transparent: paint the card colour behind it first.
    const out = document.createElement('canvas')
    out.width = chart.width
    out.height = chart.height
    const g = out.getContext('2d')
    if (!g) return
    g.fillStyle = cssRgb('panel')
    g.fillRect(0, 0, out.width, out.height)
    g.drawImage(chart, 0, 0)
    const a = document.createElement('a')
    a.href = out.toDataURL('image/png')
    a.download = `tactora-${name}-${timeframe}.png`
    a.click()
  }

  // Sized so the tabs under the card, and their first rows, stay on screen.
  // (Below 2xl the figures above have a row of their own, so the chart gives that much back.)
  const height = full ? 'min-h-0 flex-1' : 'h-[300px] sm:h-[360px] lg:h-[clamp(240px,calc(100dvh-480px),600px)] 2xl:h-[clamp(240px,calc(100dvh-440px),600px)]'
  const drawing = tab === 'chart' && !noChart

  return (
    // Above the panels that follow, so the token menu in the header is not painted under them.
    <div ref={card} className={clsx('glass relative z-20 flex flex-col px-3 pb-2 pt-2.5 sm:px-4', full ? 'bg-canvas' : 'rounded-[22px]')}>
      {header && <div className="mb-2 border-b border-line/60 pb-2">{header}</div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="flex gap-0.5 rounded-full bg-panel/60 p-0.5" role="tablist" aria-label="Chart or token info">
          {(['chart', 'info'] as const).map((id) => (
            <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className={clsx('h-7 rounded-full px-3 text-xs font-semibold', tab === id ? 'bg-accent text-accent-ink' : 'text-mute hover:text-ink')}>
              {id === 'chart' ? 'Chart' : 'Info'}
            </button>
          ))}
        </div>

        {drawing && (
          <div className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
            <div className="flex gap-0.5" role="tablist" aria-label="Timeframe">
              {TIMEFRAMES.map((t) => (
                <button
                  key={t.id}
                  role="tab"
                  aria-selected={t.id === timeframe}
                  onClick={() => onTimeframe(t.id)}
                  className={clsx('num h-7 min-w-[28px] rounded-full px-2 text-xs font-medium', t.id === timeframe ? 'bg-panel text-ink shadow-card' : 'text-mute hover:text-ink')}
                >
                  {t.id}
                </button>
              ))}
            </div>
            <span className="hidden h-4 w-px bg-line sm:block" aria-hidden="true" />
            <div className="flex items-center gap-0.5">
              <Tool label={chartType === 'candles' ? 'Show a line chart' : 'Show candles'} onClick={() => set('chartType', chartType === 'candles' ? 'line' : 'candles')}>
                {chartType === 'candles' ? <ChartCandlestick className="h-3.5 w-3.5" aria-hidden="true" /> : <ChartLine className="h-3.5 w-3.5" aria-hidden="true" />}
              </Tool>
              <Tool label="Volume" active={showVol} onClick={() => set('chartVolume', !showVol)}>
                Vol
              </Tool>
              <Tool label="20-period moving average" active={showSma} onClick={() => set('chartMa', !showSma)}>
                MA
              </Tool>
              {lines.length > 0 && (
                <Tool label="Show your open orders" active={showOrders} onClick={() => setShowOrders((v) => !v)}>
                  Orders
                </Tool>
              )}
              <Tool label="Save the chart as an image" onClick={screenshot}>
                <Camera className="h-3.5 w-3.5" aria-hidden="true" />
              </Tool>
              {typeof document !== 'undefined' && document.fullscreenEnabled && (
                <Tool label={full ? 'Leave full screen' : 'Full screen'} onClick={toggleFull}>
                  {full ? <Minimize2 className="h-3.5 w-3.5" aria-hidden="true" /> : <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />}
                </Tool>
              )}
            </div>
          </div>
        )}
      </div>

      <div className={clsx('relative -mx-1 mt-1.5', height, tab !== 'chart' && 'hidden')}>
        {noChart ? (
          <div className="absolute inset-0 grid place-items-center px-4 text-center">{noChart}</div>
        ) : (
          <>
            <div className="pointer-events-none absolute inset-0 grid place-items-center opacity-[0.06]" aria-hidden="true">
              <LogoMark size={140} decorative />
            </div>
            <Canvas api={api} candles={candles} timeframe={timeframe} lastPrice={lastPrice} scale={scale} lines={showOrders ? lines : []} onHover={setHovered} />
            {shown && <CandleLegend candle={shown} volumeInUsd={volumeInUsd} />}
            {loading && candles.length === 0 && <Skeleton className="absolute inset-2 rounded-2xl" />}
            {error && (
              <div className="absolute inset-x-3 top-3">
                <Notice tone="error" title="Market data unavailable">
                  {error.replace(/\.$/, '')}.
                </Notice>
              </div>
            )}
          </>
        )}
      </div>
      {tab === 'info' && <div className={clsx('thin-scroll mt-1.5 overflow-y-auto', height)}>{info}</div>}

      {drawing && (
        <div className="mt-1 flex items-center gap-2 text-[11px] text-mute">
          <span className={clsx('inline-flex shrink-0 items-center rounded-full px-2 py-0.5 font-semibold', live ? 'bg-pill-up text-up' : 'bg-raised')}>{live ? liveLabel : 'Not updating'}</span>
          <span className="min-w-0 flex-1 truncate" title={sourceLabel ?? undefined}>
            {sourceLabel ?? 'No market data for this asset.'}
          </span>
          <UtcClock />
          <div className="flex gap-0.5">
            <Tool label="Percent scale" active={scale === 'percent'} onClick={() => setScale((v) => (v === 'percent' ? 'linear' : 'percent'))}>
              %
            </Tool>
            <Tool label="Log scale" active={scale === 'log'} onClick={() => setScale((v) => (v === 'log' ? 'linear' : 'log'))}>
              Log
            </Tool>
            <Tool
              label="Fit the chart and reset the scale"
              onClick={() => {
                setScale('linear')
                api.current?.fit()
              }}
            >
              Auto
            </Tool>
          </div>
        </div>
      )}
    </div>
  )
}
