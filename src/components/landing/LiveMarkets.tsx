import { useEffect, useId, useRef, useState, type PointerEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import { clsx } from 'clsx'
import { pagePath } from '@/lib/route'
import { useSeen } from '@/lib/useSeen'
import { fetchCandles, fetchStats, type Candle } from '@/trading/market'
import { changeText, pickMarketForTrade, priceText, SOURCE_NAMES, useMainnetBoard } from '@/trading/markets'
import { useSettings } from '@/trading/settings'
import { EventChartLoader } from '../EventChartLoader'
import { TokenBase } from '../TokenIcon'
import { Reveal } from '../motion'

const PAIRS = [
  { symbol: 'BTC', product: 'BTC-USD' },
  { symbol: 'ETH', product: 'ETH-USD' },
  { symbol: 'SOL', product: 'SOL-USD' },
] as const
/** The loader stays at least this long once seen, so it reads as a start-up and never flickers. */
const LOADER_MS = 800

/** The closes as a line, with the area under it shaded by ruled lines, the way an engraver would. */
function EngravedLine({ candles, picked, onPick }: { candles: Candle[]; picked: number | null; onPick: (i: number | null) => void }) {
  const clip = useId().replace(/:/g, '')
  const lo = Math.min(...candles.map((c) => c.close))
  const hi = Math.max(...candles.map((c) => c.close))
  const x = (i: number) => (i / (candles.length - 1)) * 100
  const y = (p: number) => 6 + ((hi - p) / (hi - lo || 1)) * 82
  const line = candles.map((c, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)} ${y(c.close).toFixed(2)}`).join(' ')
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    onPick(Math.min(candles.length - 1, Math.max(0, Math.round(((e.clientX - box.left) / box.width) * (candles.length - 1)))))
  }
  const one = picked === null ? null : candles[picked]
  return (
    <div className="relative h-full w-full touch-pan-y" onPointerMove={pick} onPointerDown={pick} onPointerLeave={() => onPick(null)}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full text-brand" role="img" aria-label={`Closing prices of the last ${candles.length} hours, between ${priceText(lo)} and ${priceText(hi)} US dollars`}>
        <defs>
          <clipPath id={clip}>
            <path d={`${line} L100 100 L0 100 Z`} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clip})`} stroke="currentColor">
          {Array.from({ length: 46 }, (_, i) => (
            <line key={i} x1="0" x2="100" y1={i * 2.2 + 1} y2={i * 2.2 + 1} strokeWidth="1" opacity={0.55 - (i / 46) * 0.45} vectorEffect="non-scaling-stroke" />
          ))}
        </g>
        <path d={line} fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      {one && picked !== null && (
        <span className="pointer-events-none absolute inset-y-0 w-px bg-ink/30" style={{ left: `${x(picked)}%` }} aria-hidden="true">
          <span className="absolute -left-[5px] h-[11px] w-[11px] rounded-full border-2 border-panel bg-brand" style={{ top: `calc(${y(one.close)}% - 5.5px)` }} />
        </span>
      )}
    </div>
  )
}

function Reference() {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useSeen(ref, '0px')
  const { animate } = useSettings()
  const [pair, setPair] = useState<(typeof PAIRS)[number]>(PAIRS[0])
  const [picked, setPicked] = useState<number | null>(null)
  const [warm, setWarm] = useState(false)
  useEffect(() => {
    if (!seen) return
    const t = window.setTimeout(() => setWarm(true), LOADER_MS)
    return () => window.clearTimeout(t)
  }, [seen])

  const candles = useQuery({ queryKey: ['landing-candles', pair.product], queryFn: () => fetchCandles(pair.product, '1h', 1), enabled: seen, refetchInterval: 120_000, staleTime: 60_000, retry: 1 })
  const stats = useQuery({ queryKey: ['landing-stats', pair.product], queryFn: () => fetchStats(pair.product), enabled: seen, refetchInterval: 60_000, staleTime: 30_000, retry: 1 })
  const shown = (candles.data ?? []).slice(-72)
  const ready = warm && shown.length > 1
  const one = picked === null ? null : shown[picked]
  const s = stats.data
  const price = one ? one.close : (s?.last ?? null)

  return (
    <div ref={ref} className="min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div role="group" aria-label="Market" className="flex gap-5">
          {PAIRS.map((p) => {
            const active = p.symbol === pair.symbol
            return (
              <button
                key={p.symbol}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setPair(p)
                  setPicked(null)
                }}
                className={clsx('relative min-h-[44px] min-w-[44px] pb-1 text-lg font-semibold', active ? 'text-ink' : 'text-mute hover:text-ink')}
              >
                {p.symbol}
                {active && <motion.span layoutId="market-tab" className="absolute inset-x-0 bottom-0 h-[3px] rounded-full bg-brand" transition={animate ? { type: 'spring', stiffness: 420, damping: 36 } : { duration: 0 }} aria-hidden="true" />}
              </button>
            )
          })}
        </div>
        <p className="num h-6 text-sm">
          {one ? (
            <span className="text-mute">{new Date(one.time * 1000).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}</span>
          ) : ready && s ? (
            <span className={s.changePct >= 0 ? 'text-up' : 'text-down'}>{changeText(s.changePct * 100)} in 24 hours</span>
          ) : null}
        </p>
      </div>
      <p className="num mt-3 text-[clamp(2.75rem,7vw,4.75rem)] font-semibold leading-none tracking-[-0.04em]" aria-live="polite">
        {price === null || !ready ? <span className="inline-block h-[0.8em] w-64 max-w-full animate-pulse rounded-lg bg-raised align-middle" /> : `$${priceText(price)}`}
      </p>
      {/* A fixed height: everything inside is placed absolutely, so it would otherwise have none. */}
      <div className="relative mt-6 h-[240px] sm:h-[320px]">
        {ready ? (
          <div className="absolute inset-0">
            <EngravedLine candles={shown} picked={picked} onPick={setPicked} />
          </div>
        ) : candles.isError ? (
          <p className="grid h-full place-items-center px-6 text-center text-sm text-mute">The price feed did not answer. It will try again in a moment.</p>
        ) : (
          <EventChartLoader className="absolute inset-0" label="Reading the market" />
        )}
      </div>
      <p className="mt-3 border-t border-ink/15 pt-3 text-xs text-mute dark:border-white/15">Hourly closes, a reference price from Coinbase Exchange. Pool prices for coins you can trade are on the Markets page.</p>
    </div>
  )
}

function Busiest() {
  const { setPage } = useSettings()
  const board = useMainnetBoard()
  const top = [...(board.data?.markets ?? [])].sort((a, b) => b.volume24hUsd - a.volume24hUsd).slice(0, 6)
  const trade = (address: string) => {
    pickMarketForTrade(address)
    setPage('trade')
  }
  return (
    <div className="flex min-h-[360px] flex-col">
      <h3 className="flex min-h-[44px] items-center border-b-2 border-ink/80 text-lg font-semibold dark:border-white/60">Busiest pools now</h3>
      {top.length > 0 ? (
        <ul>
          {top.map((m) => (
            <li key={m.token} className="border-b border-ink/10 dark:border-white/10">
              <button type="button" onClick={() => trade(m.token)} className="group flex min-h-[60px] w-full items-center gap-3 text-left" title={`Trade ${m.symbol}`}>
                <TokenBase token={{ symbol: m.symbol, logoURI: m.logoURI ?? undefined }} size={28} />
                <span className="min-w-0 flex-1 truncate text-base font-semibold group-hover:text-brand">{m.symbol}</span>
                <span className="num text-base">${priceText(m.priceUsd)}</span>
                <span className={clsx('num w-[72px] text-right text-sm', (m.change24hPct ?? 0) >= 0 ? 'text-up' : 'text-down')}>{changeText(m.change24hPct)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : board.isError ? (
        <p className="grid flex-1 place-items-center text-center text-sm text-mute">Pool data did not answer. It will try again shortly.</p>
      ) : (
        <EventChartLoader className="mt-3 flex-1" label="Reading the pools" />
      )}
      {board.data && <p className="mt-3 text-xs text-mute">Read from pools on Arc{board.data.source ? `, via ${SOURCE_NAMES[board.data.source]}` : ''}.</p>}
    </div>
  )
}

/** Real figures only, read as the page is open: one reference chart and the busiest pools. */
export function LiveMarkets() {
  return (
    <section id="markets" tabIndex={-1} className="mx-auto max-w-[1240px] scroll-mt-16 px-5 py-20 outline-none sm:px-8 lg:py-28" aria-labelledby="markets-title">
      <Reveal className="flex flex-wrap items-end justify-between gap-4">
        <h2 id="markets-title" className="text-[clamp(2.4rem,6vw,4.25rem)] font-semibold leading-[1] tracking-[-0.04em]">
          Markets, live.
        </h2>
        <a href={pagePath('markets')} className="inline-flex min-h-[44px] items-center text-base font-semibold text-brand underline underline-offset-4">
          All markets
        </a>
      </Reveal>
      <div className="mt-10 grid gap-12 lg:grid-cols-[minmax(0,8fr)_minmax(0,4fr)] lg:gap-14">
        <Reference />
        <Busiest />
      </div>
    </section>
  )
}
