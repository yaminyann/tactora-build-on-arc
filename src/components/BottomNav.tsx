import { ArrowDownToLine, ChartCandlestick, ChartNoAxesColumn, Command, House, SlidersHorizontal, Wallet } from 'lucide-react'
import { clsx } from 'clsx'
import { useSettings, type Page } from '@/trading/settings'
import { usePageLinks } from './Header'

const ICONS: Partial<Record<Page, typeof House>> = {
  home: House,
  markets: ChartNoAxesColumn,
  trade: ChartCandlestick,
  dashboard: Wallet,
  agent: Command,
  bridge: ArrowDownToLine,
  settings: SlidersHorizontal,
}

/**
 * The phone's tab bar. Every tab has an icon and a label, is at least 56px tall, and the bar reserves
 * the safe-area inset so it never sits under a home indicator. The page adds matching bottom padding.
 */
export function BottomNav() {
  const { page, setPage } = useSettings()
  const tabs = [...usePageLinks(), { id: 'settings' as Page, label: 'Settings' }]
  return (
    <nav aria-label="Pages" className="pb-safe fixed inset-x-3 bottom-3 z-40 md:hidden">
      <ul className="grid rounded-full bg-panel/90 p-1.5 shadow-hard-lg backdrop-blur-xl" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
        {tabs.map((t) => {
          const Icon = ICONS[t.id] ?? House
          const active = page === t.id
          return (
            <li key={t.id}>
              <button
                onClick={() => setPage(t.id)}
                aria-current={active ? 'page' : undefined}
                className={clsx('flex min-h-[50px] w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-full px-0.5 font-semibold', tabs.length > 6 ? 'text-[9.5px] tracking-tight' : 'text-[10.5px]', active ? 'bg-accent text-accent-ink' : 'text-mute')}
              >
                <Icon className="h-5 w-5" />
                {t.label}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
