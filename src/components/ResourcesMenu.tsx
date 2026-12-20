import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { clsx } from 'clsx'
import { RESOURCES } from '@/content/nav'
import { useSettings, type Page } from '@/trading/settings'
import { Badge } from './ui'

/**
 * The "Resources" menu of the desktop header: the information pages in one place, so the page tabs stay short.
 * Liquidity Hub is listed as Soon and is not a link, because nothing is live behind it yet.
 * From lg up only: on a tablet the bar has no room for it, and the menu button carries the same links.
 */
export function ResourcesMenu() {
  const { page, setPage } = useSettings()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const active = RESOURCES.some((r) => r.page === page)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onDown)
    }
  }, [open])

  const go = (p: Page) => {
    setOpen(false)
    setPage(p)
  }

  return (
    <div ref={ref} className="relative hidden lg:block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={clsx('inline-flex min-h-[36px] items-center gap-1 rounded-full px-3 text-sm font-semibold lg:px-4', active ? 'bg-panel text-ink shadow-card' : 'text-mute hover:bg-white/50 hover:text-ink dark:hover:bg-white/10')}
      >
        Resources
        <ChevronDown className={clsx('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} aria-hidden="true" />
      </button>
      {open && (
        <div role="menu" aria-label="Resources" className="absolute left-1/2 top-full z-50 mt-2 w-72 -translate-x-1/2 rounded-[24px] bg-panel p-2 shadow-hard-lg">
          {RESOURCES.map((r) => (
            <button key={r.page} role="menuitem" onClick={() => go(r.page)} aria-current={page === r.page ? 'page' : undefined} className={clsx('flex min-h-[48px] w-full items-center justify-between gap-3 rounded-2xl px-3 text-left hover:bg-raised', page === r.page && 'bg-raised')}>
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{r.label}</span>
                <span className="block truncate text-xs text-mute">{r.hint}</span>
              </span>
              {r.badge && <Badge tone="mute">{r.badge}</Badge>}
            </button>
          ))}
          <div className="mt-1 border-t border-line pt-1">
            <div role="menuitem" aria-disabled="true" className="flex min-h-[48px] w-full cursor-default items-center justify-between gap-3 rounded-2xl px-3 opacity-80">
              <span className="min-w-0">
                <span className="block text-sm font-semibold">Liquidity Hub</span>
                <span className="block truncate text-xs text-mute">Not live yet</span>
              </span>
              <Badge tone="accent">Soon</Badge>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
