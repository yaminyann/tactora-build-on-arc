/**
 * The 60-day schedule. Two slots a day (UTC): A at 08:00 and B at 15:00. Days 1 to 60 start on START_DATE.
 * `bun run scripts/social/schedule.ts` writes brand/social/schedule.csv and schedule.json from posts.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { POSTS, type Post } from './posts'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const START_DATE = '2026-11-30'
export const SLOT_UTC = { A: '08:00', B: '15:00' } as const

export interface Entry {
  id: string
  day: number
  slot: 'A' | 'B'
  date_utc: string
  time_utc: string
  datetime_utc: string
  datetime_dhaka: string
  text: string
  image: string
  alt_text: string
  chars: number
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Length as X counts it: every link counts as 23 characters, so "tactora.xyz" costs 23, not 11. */
export function xLength(text: string): number {
  const links = (text.match(/\b[a-z0-9-]+\.(?:xyz|com|org|io)\b/gi) ?? []).length
  const plain = text.replace(/\b[a-z0-9-]+\.(?:xyz|com|org|io)\b/gi, '')
  return [...plain].length + links * 23
}

export function buildSchedule(posts: Post[] = POSTS, start = START_DATE): Entry[] {
  return [...posts]
    .sort((a, b) => a.day - b.day || a.slot.localeCompare(b.slot))
    .map((p) => {
      const d = new Date(`${start}T00:00:00Z`)
      d.setUTCDate(d.getUTCDate() + p.day - 1)
      const date = d.toISOString().slice(0, 10)
      const time = SLOT_UTC[p.slot]
      const utc = new Date(`${date}T${time}:00Z`)
      const dhaka = new Date(utc.getTime() + 6 * 3600_000)
      const id = `day-${pad(p.day)}-${p.slot}`
      return {
        id,
        day: p.day,
        slot: p.slot,
        date_utc: date,
        time_utc: time,
        datetime_utc: utc.toISOString(),
        datetime_dhaka: `${dhaka.toISOString().slice(0, 10)} ${dhaka.toISOString().slice(11, 16)}`,
        text: p.caption,
        image: `posts/${id}.png`,
        alt_text: p.alt,
        chars: xLength(p.caption),
      }
    })
}

const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`

if (import.meta.main) {
  const rows = buildSchedule()
  const dir = path.resolve(HERE, '../../brand/social')
  fs.writeFileSync(path.join(dir, 'schedule.json'), JSON.stringify(rows, null, 2) + '\n')
  const head = ['id', 'day', 'slot', 'date_utc', 'time_utc', 'datetime_utc', 'datetime_dhaka', 'text', 'image', 'alt_text', 'chars']
  fs.writeFileSync(path.join(dir, 'schedule.csv'), [head.join(','), ...rows.map((r) => head.map((h) => csvCell((r as unknown as Record<string, string | number>)[h])).join(','))].join('\n') + '\n')
  console.log(`wrote ${rows.length} entries, ${rows[0].date_utc} to ${rows[rows.length - 1].date_utc}`)
}
