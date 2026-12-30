import type { ReactNode } from 'react'
import { clsx } from 'clsx'
import { Badge } from '../ui'

/**
 * The frame of an information page: a width, a title, one line of intro and an optional label such as Demo data. A page under it
 * with a heading of its own (a docs topic) passes `titleAs="p"`, so there is still one h1; the title looks the same.
 */
export function ContentPage({ title, titleAs: Title = 'h1', intro, badge, wide, children }: { title: string; titleAs?: 'h1' | 'p'; intro?: ReactNode; badge?: { label: string; tone?: 'warn' | 'accent' | 'mute' }; wide?: boolean; children: ReactNode }) {
  return (
    <div className={clsx('mx-auto w-full pb-10', wide ? 'max-w-[1240px]' : 'max-w-[1000px]')}>
      <header className="px-1 pb-6 pt-6 sm:pt-10">
        <div className="flex flex-wrap items-center gap-3">
          <Title className="text-balance text-4xl font-semibold tracking-tight sm:text-5xl">{title}</Title>
          {badge && <Badge tone={badge.tone ?? 'warn'}>{badge.label}</Badge>}
        </div>
        {intro && <p className="mt-3 max-w-2xl text-base text-mute sm:text-lg">{intro}</p>}
      </header>
      {children}
    </div>
  )
}

/** A date such as 2026-12-20 written for people: 20 Dec 2026. */
export function niceDate(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number) as [number, number, number]
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
}
