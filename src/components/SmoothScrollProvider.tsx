import { useLayoutEffect, type ReactNode } from 'react'
import Lenis from 'lenis'
import 'lenis/dist/lenis.css'
import { gsap, ScrollTrigger } from '@/lib/gsap'
import { setScroller } from '@/lib/smoothScroll'

/*
 * Momentum scrolling for the page it wraps, driven by GSAP's ticker so there is one animation frame loop for both, with
 * ScrollTrigger updated from the same scroll events. Touch screens keep their native scrolling (Lenis leaves touch alone
 * by default). A Radix dialog or sheet locks the body; the scroller stops with it, so the page behind cannot move.
 * The cleanup is a layout effect on purpose: it runs before the next page scrolls itself to the top, so no momentum from
 * this page can carry over into it.
 */
export function SmoothScrollProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  useLayoutEffect(() => {
    if (!enabled) return
    const lenis = new Lenis({ lerp: 0.11, wheelMultiplier: 1, autoRaf: false })
    lenis.on('scroll', () => ScrollTrigger.update())
    const tick = (time: number) => lenis.raf(time * 1000)
    gsap.ticker.add(tick)
    gsap.ticker.lagSmoothing(0)
    setScroller({ scrollTo: (target, options) => lenis.scrollTo(target, options) })

    const sync = () => (document.body.hasAttribute('data-scroll-locked') ? lenis.stop() : lenis.start())
    const locks = new MutationObserver(sync)
    locks.observe(document.body, { attributes: true, attributeFilter: ['data-scroll-locked'] })
    sync()

    return () => {
      locks.disconnect()
      gsap.ticker.remove(tick)
      gsap.ticker.lagSmoothing(500, 33)
      setScroller(null)
      lenis.destroy()
    }
  }, [enabled])

  return <>{children}</>
}
