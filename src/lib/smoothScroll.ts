/**
 * The page's smooth scroller, when one is running (the landing page). The header and footer scroll through here, so they
 * never import the scrolling library themselves.
 */
export interface Scroller {
  scrollTo: (target: HTMLElement, options?: { offset?: number }) => void
}

let current: Scroller | null = null

export function setScroller(next: Scroller | null): void {
  current = next
}

const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Scrolls to the element with this id, leaving room for the floating header. A section with a tabindex takes the keyboard with it. */
export function scrollToId(id: string, offset = -64): void {
  const el = document.getElementById(id)
  if (!el) return
  if (el.hasAttribute('tabindex')) el.focus({ preventScroll: true })
  // Lenis takes the element's scroll margin off by itself, so it must not be taken off twice.
  if (current) current.scrollTo(el, { offset: offset + (Number.parseFloat(getComputedStyle(el).scrollMarginTop) || 0) })
  else window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY + offset, behavior: calm() || document.documentElement.dataset.motion === 'off' ? 'auto' : 'smooth' })
}

export function scrollToTop(): void {
  if (current) current.scrollTo(document.body, { offset: 0 })
  else window.scrollTo({ top: 0, behavior: calm() || document.documentElement.dataset.motion === 'off' ? 'auto' : 'smooth' })
}
