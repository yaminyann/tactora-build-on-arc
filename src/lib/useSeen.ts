import { useEffect, useState, type RefObject } from 'react'

/** True once the element has come within `margin` of the screen, and stays true. */
export function useSeen(ref: RefObject<Element | null>, margin = '200px'): boolean {
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    const watch = new IntersectionObserver(([entry]) => entry?.isIntersecting && setSeen(true), { rootMargin: margin })
    watch.observe(el)
    return () => watch.disconnect()
  }, [ref, margin, seen])
  return seen
}
