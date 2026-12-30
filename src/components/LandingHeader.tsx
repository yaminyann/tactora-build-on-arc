import { useEffect, useState, type MouseEvent } from 'react'
import { motion, useScroll, useSpring } from 'framer-motion'
import { clsx } from 'clsx'
import { BRAND } from '@/brand'
import { onPlainClick, pagePath } from '@/lib/route'
import { scrollToId, scrollToTop } from '@/lib/smoothScroll'
import { useSettings } from '@/trading/settings'
import { useConnectDialog } from '@/wallet/ConnectDialog'
import { AnimatedLogo } from './AnimatedLogo'
import { ThemeToggle } from './ThemeToggle'

const SECTIONS = [
  { id: 'say', label: 'Agent' },
  { id: 'markets', label: 'Markets' },
  { id: 'chains', label: 'Chains' },
  { id: 'features', label: 'Features' },
] as const

/** The section crossing the middle of the screen, if it is one of the linked ones. */
function useCurrentSection(): string | null {
  const [current, setCurrent] = useState<string | null>(null)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return
    const visible = new Set<string>()
    const watch = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) visible.add(e.target.id)
          else visible.delete(e.target.id)
        }
        setCurrent(SECTIONS.find((s) => visible.has(s.id))?.id ?? null)
      },
      { rootMargin: '-45% 0px -50% 0px' },
    )
    // The page is its own chunk: look for its sections until they are in.
    let frame = 0
    const look = () => {
      const found = SECTIONS.map((s) => document.getElementById(s.id)).filter((el): el is HTMLElement => el !== null)
      if (found.length === SECTIONS.length) found.forEach((el) => watch.observe(el))
      else frame = requestAnimationFrame(look)
    }
    look()
    return () => {
      cancelAnimationFrame(frame)
      watch.disconnect()
    }
  }, [])
  return current
}

/**
 * The landing page's header: a floating bar over the indigo hero that turns into frosted white once the page moves, with a
 * line that fills as the page is read. Its section links scroll on this page and a pill moves to the one in view; Docs is a
 * page of its own. Phones get the logo, the theme and Launch only: every other way in is in the bottom dock.
 */
export function LandingHeader() {
  const { setPage, animate } = useSettings()
  const connect = useConnectDialog()
  const [solid, setSolid] = useState(false)
  const current = useCurrentSection()
  const { scrollYProgress } = useScroll()
  const read = useSpring(scrollYProgress, { stiffness: 140, damping: 30, mass: 0.3 })

  useEffect(() => {
    const check = () => setSolid(window.scrollY > 24)
    check()
    window.addEventListener('scroll', check, { passive: true })
    return () => window.removeEventListener('scroll', check)
  }, [])

  const jump = (id: string) => (e: MouseEvent) => {
    e.preventDefault()
    scrollToId(id)
  }
  const link = (active: boolean) =>
    clsx('relative inline-flex h-10 items-center rounded-full px-3 text-sm font-medium transition-colors', active ? (solid ? 'text-white' : 'text-tactora-indigo-700') : solid ? 'text-ink/75 hover:text-ink' : 'text-white/85 hover:text-white')

  return (
    <header className="pointer-events-none fixed inset-x-0 top-0 z-40 px-2.5 pt-[calc(env(safe-area-inset-top)+0.625rem)] sm:px-5 lg:pt-4">
      <div className={clsx('pointer-events-auto relative isolate mx-auto flex h-14 max-w-[1240px] items-center justify-between gap-3 rounded-full pl-4 pr-1.5 md:grid md:grid-cols-[1fr_auto_1fr]', solid ? 'text-ink' : 'on-indigo text-white')}>
        <span aria-hidden="true" className={clsx('absolute inset-0 -z-10 overflow-hidden rounded-full bg-white/85 shadow-card ring-1 ring-ink/10 backdrop-blur-xl transition-opacity duration-300 dark:bg-[#0d0f16]/85 dark:ring-white/10', solid ? 'opacity-100' : 'opacity-0')}>
          <motion.span className="absolute inset-x-7 bottom-0 h-[2px] origin-left bg-brand" style={{ scaleX: animate ? read : scrollYProgress }} />
        </span>

        <a
          href={pagePath('home')}
          onClick={(e) => {
            e.preventDefault()
            scrollToTop()
          }}
          aria-label={`${BRAND.name}, back to the top`}
          className="flex min-h-[44px] items-center justify-self-start rounded-full"
        >
          <AnimatedLogo size={24} tone={solid ? 'auto' : 'white'} nameClassName="block" />
        </a>

        <nav aria-label="Sections" className="hidden items-center md:flex">
          {SECTIONS.map((s) => {
            const active = current === s.id
            return (
              <a key={s.id} href={`/#${s.id}`} onClick={jump(s.id)} aria-current={active ? 'location' : undefined} className={link(active)}>
                {active && <motion.span layoutId="landing-nav-pill" className={clsx('absolute inset-0 rounded-full', solid ? 'bg-tactora-indigo' : 'bg-white')} transition={animate ? { type: 'spring', stiffness: 420, damping: 36 } : { duration: 0 }} aria-hidden="true" />}
                <span className="relative">{s.label}</span>
              </a>
            )
          })}
          <a href={pagePath('docs')} className={link(false)}>
            Docs
          </a>
        </nav>

        <div className="flex items-center gap-1 justify-self-end">
          <ThemeToggle className={clsx('grid h-11 w-11 md:h-10 md:w-10', solid ? 'hover:bg-ink/5' : 'hover:bg-white/10')} />
          <button type="button" onClick={connect.open} aria-haspopup="dialog" className={clsx('press hidden h-10 items-center whitespace-nowrap rounded-full px-4 text-[13px] font-semibold ring-1 ring-inset lg:inline-flex', solid ? 'ring-ink/20 hover:bg-ink/5' : 'ring-white/35 hover:bg-white/10')}>
            Connect Wallet
          </button>
          <a href={pagePath('trade')} onClick={onPlainClick(() => setPage('trade'))} draggable={false} className={clsx('press inline-flex h-11 items-center whitespace-nowrap rounded-full px-4 text-[13px] font-semibold md:h-10', solid ? 'bg-tactora-indigo text-white hover:bg-tactora-indigo-600' : 'bg-white text-tactora-indigo-700 hover:bg-white/90')}>
            Launch Terminal
          </a>
        </div>
      </div>
    </header>
  )
}
