/**
 * The trading statistics the Dashboard shows, read from the indexer (GET /api/pnl) for a window of days, and the small pure
 * steps that turn them into chart series. A day with no trades is a real zero and is drawn as one.
 */
import { useQuery } from '@tanstack/react-query'
import type { Address } from 'viem'
import { fetchPnl, type PnlDto } from './report'
import { usdc } from './holdings'

/** The windows offered, in days. 0 is the whole log. */
export const RANGES = [7, 30, 90, 0] as const
export type Range = (typeof RANGES)[number]
export const rangeLabel = (r: Range): string => (r === 0 ? 'All' : `${r}D`)
export const rangeWords = (r: Range): string => (r === 0 ? 'All time' : `Last ${r} days`)

export function usePnlStats(chainId: number, owner: Address | undefined, days: Range) {
  return useQuery<PnlDto>({
    queryKey: ['pnl-stats', chainId, owner, days],
    enabled: Boolean(owner),
    retry: 1,
    // The last figures stay on screen while another range is read, but never another wallet's.
    placeholderData: (previous, last) => (last?.queryKey[1] === chainId && last.queryKey[2] === owner ? previous : undefined),
    refetchInterval: 60_000,
    queryFn: ({ signal }) => fetchPnl(chainId, owner as Address, signal, days),
  })
}

const DAY_MS = 86_400_000
export const dayKey = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const toMs = (day: string): number => Date.parse(`${day}T00:00:00Z`)

export interface DayPoint {
  day: string
  volume: number
  realized: number
  cumulative: number
  trades: number
  fees: number
}

/** One point for every day from the start of the window (or the first trade) to today, with the running total carried over. */
export function fillDays(daily: PnlDto['daily'], days: Range, now = Date.now()): DayPoint[] {
  const today = toMs(dayKey(now))
  const byDay = new Map(daily.map((d) => [d.day, d]))
  const start = days > 0 ? today - (days - 1) * DAY_MS : daily.length ? toMs(daily[0].day) : today
  const out: DayPoint[] = []
  let running = 0
  for (let t = start; t <= today; t += DAY_MS) {
    const key = dayKey(t)
    const d = byDay.get(key)
    if (d) running = usdc(d.cumulative)
    out.push({ day: key, volume: d ? usdc(d.volume) : 0, realized: d ? usdc(d.realized) : 0, cumulative: running, trades: d?.trades ?? 0, fees: d ? usdc(d.fees) : 0 })
  }
  return out
}

/** Weeks ending today, named by their first day. Used when a window has too many days to draw a bar each. */
export function toWeeks(points: DayPoint[]): DayPoint[] {
  const out: DayPoint[] = []
  for (let end = points.length; end > 0; end -= 7) {
    const week = points.slice(Math.max(0, end - 7), end)
    out.push({
      day: week[0].day,
      volume: week.reduce((s, p) => s + p.volume, 0),
      realized: week.reduce((s, p) => s + p.realized, 0),
      cumulative: week[week.length - 1].cumulative,
      trades: week.reduce((s, p) => s + p.trades, 0),
      fees: week.reduce((s, p) => s + p.fees, 0),
    })
  }
  return out.reverse()
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const

/** Volume in USDC by day of the week (Monday first, UTC like the daily figures). */
export function byWeekday(daily: PnlDto['daily']): { day: (typeof WEEKDAYS)[number]; volume: number }[] {
  const sums = WEEKDAYS.map((day) => ({ day, volume: 0 }))
  for (const d of daily) sums[(new Date(toMs(d.day)).getUTCDay() + 6) % 7].volume += usdc(d.volume)
  return sums
}

/** Gross profit over gross loss. Null when nothing was lost, so it is never shown as infinite or zero. */
export function profitFactor(grossProfit: string, grossLoss: string): number | null {
  const loss = usdc(grossLoss)
  return loss > 0 ? usdc(grossProfit) / loss : null
}

export interface HeatDay {
  day: string
  trades: number
  volume: number
  /** 0 (no trades) to 4. */
  level: 0 | 1 | 2 | 3 | 4
}

const levelOf = (trades: number): HeatDay['level'] => (trades === 0 ? 0 : trades === 1 ? 1 : trades <= 3 ? 2 : trades <= 6 ? 3 : 4)

/** The last `weeks` calendar weeks (Monday first), one column per week. Days after today are null. */
export function heatWeeks(daily: PnlDto['daily'], weeks: number, now = Date.now()): (HeatDay | null)[][] {
  const today = toMs(dayKey(now))
  const weekday = (new Date(today).getUTCDay() + 6) % 7
  const monday = today - weekday * DAY_MS
  const byDay = new Map(daily.map((d) => [d.day, d]))
  return Array.from({ length: weeks }, (_, w) => {
    const start = monday - (weeks - 1 - w) * 7 * DAY_MS
    return Array.from({ length: 7 }, (__, i) => {
      const t = start + i * DAY_MS
      if (t > today) return null
      const key = dayKey(t)
      const d = byDay.get(key)
      const trades = d?.trades ?? 0
      return { day: key, trades, volume: d ? usdc(d.volume) : 0, level: levelOf(trades) }
    })
  })
}

/** "28 Dec", or "28 Dec 2026" where years differ. */
export function dayLabel(day: string, withYear = false): string {
  return new Date(toMs(day)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'UTC' })
}
