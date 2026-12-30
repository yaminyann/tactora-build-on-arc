import { useEffect } from 'react'

/** Long enough for the logo to draw itself, short enough to feel instant. Counted from the page starting to load. */
const SHOW_MS = 700
const FADE_MS = 300

/**
 * Takes away the splash that index.html drew. It shows on the first visit to the landing page in a tab only; on any other
 * page it is removed at once. The splash is a fixed layer in the brand indigo, like the hero under it, so nothing shifts.
 */
export function Preloader() {
  useEffect(() => {
    const root = document.documentElement
    const splash = document.getElementById('splash')
    if (!splash) return
    if (!root.classList.contains('splash')) {
      splash.remove()
      return
    }
    try {
      sessionStorage.setItem('tactora-splash', '1')
    } catch {
      /* without storage the splash simply shows again next time */
    }
    const timers: number[] = []
    const fade = () => {
      splash.classList.add('splash-out')
      timers.push(
        window.setTimeout(() => {
          splash.remove()
          root.classList.remove('splash')
        }, FADE_MS),
      )
    }
    timers.push(window.setTimeout(fade, Math.max(0, SHOW_MS - performance.now())))
    return () => timers.forEach((t) => window.clearTimeout(t))
  }, [])
  return null
}
