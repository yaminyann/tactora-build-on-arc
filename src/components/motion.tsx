import { useLayoutEffect, type ReactNode } from 'react'
import { motion, type HTMLMotionProps } from 'framer-motion'
import { useSettings } from '@/trading/settings'

/**
 * Entrance animations that obey Settings > Motion and the system "reduce motion" request.
 * With motion off the children render as they are, with no wrapper animation at all.
 */
export function Reveal({ children, delay = 0, y = 22, className, as = 'div' }: { children: ReactNode; delay?: number; y?: number; className?: string; as?: 'div' | 'section' | 'li' }) {
  const { animate, motion: level } = useSettings()
  if (!animate) {
    const Tag = as
    return <Tag className={className}>{children}</Tag>
  }
  const M = motion[as] as React.ComponentType<HTMLMotionProps<'div'>>
  // On phones nothing slides: content only fades in, so a section never looks like it moved away from under the thumb.
  const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches
  const lift = level === 'reduced' || phone ? 0 : y
  return (
    <M
      className={className}
      initial={{ opacity: 0, y: lift }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.05 }}
      transition={{ duration: level === 'reduced' || phone ? 0.2 : 0.5, delay: level === 'reduced' || phone ? 0 : delay, ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </M>
  )
}

/**
 * Fades a page in when it mounts, and starts every page at the top. There is no exit animation: the old page is
 * replaced at once, so the document never collapses to a blank screen while the scroll position is still deep.
 */
export function PageFade({ children, pageKey, className }: { children: ReactNode; pageKey: string; className?: string }) {
  const { animate } = useSettings()
  useLayoutEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior })
  }, [pageKey])
  if (!animate) return <div key={pageKey} className={className}>{children}</div>
  return (
    <motion.div key={pageKey} className={className} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.16, ease: 'easeOut' }}>
      {children}
    </motion.div>
  )
}
