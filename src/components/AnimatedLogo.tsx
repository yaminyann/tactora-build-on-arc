import { useEffect, useState } from 'react'
import { clsx } from 'clsx'
import { useSettings } from '@/trading/settings'
import { Logo, type Tone } from './Logo'

// The draw-in plays once per visit, not every time a header mounts.
let drawn = false

/**
 * The logo with its two motions: on the first load the blade outlines draw themselves and fill, and under the pointer the
 * three blades part a little and lock again, as in the brand film. Transforms and fills only (index.css); Settings >
 * Motion and the system "reduce motion" request turn the draw off. The splash has its own draw, so it is not repeated.
 */
export function AnimatedLogo({ size = 26, showName = true, tone = 'auto', nameClassName, className }: { size?: number; showName?: boolean; tone?: Tone; nameClassName?: string; className?: string }) {
  const { animate } = useSettings()
  const [first] = useState(() => !drawn && !document.documentElement.classList.contains('splash'))
  useEffect(() => {
    drawn = true
  }, [])
  return (
    <span className={clsx('logo-hover inline-flex', animate && first && 'anim-logo-intro', className)}>
      <Logo size={size} showName={showName} tone={tone} nameClassName={nameClassName} />
    </span>
  )
}
