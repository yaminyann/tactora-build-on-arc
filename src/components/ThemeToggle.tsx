import { clsx } from 'clsx'
import { Moon, Sun } from 'lucide-react'
import { useSettings } from '@/trading/settings'

/** One button for light and dark. The icons turn into each other (transform and opacity only). */
export function ThemeToggle({ className }: { className?: string }) {
  const { theme, toggleTheme } = useSettings()
  const dark = theme === 'dark'
  const icon = 'absolute h-4 w-4 transition-[transform,opacity] duration-300 motion-reduce:transition-none'
  return (
    <button type="button" data-theme-toggle onClick={toggleTheme} aria-label={dark ? 'Switch to the light theme' : 'Switch to the dark theme'} title={dark ? 'Light theme' : 'Dark theme'} className={clsx('press relative shrink-0 place-items-center rounded-full', className ?? 'grid h-11 w-11')}>
      <Sun className={clsx(icon, dark ? 'rotate-0 scale-100 opacity-100' : '-rotate-90 scale-50 opacity-0')} aria-hidden="true" />
      <Moon className={clsx(icon, dark ? 'rotate-90 scale-50 opacity-0' : 'rotate-0 scale-100 opacity-100')} aria-hidden="true" />
    </button>
  )
}
