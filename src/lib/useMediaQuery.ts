import { useCallback, useSyncExternalStore } from 'react'
import { dockedQuery, subscribeDock } from './dock'

/**
 * Whether a CSS media query matches now, following the window as it changes. A wide "min-width" query is answered for the room
 * the page really has: while the Agent panel is beside it, it switches that much later (see lib/dock.ts).
 */
export function useMediaQuery(query: string): boolean {
  const effective = useSyncExternalStore(
    subscribeDock,
    () => dockedQuery(query),
    () => query,
  )
  const subscribe = useCallback(
    (changed: () => void) => {
      const list = window.matchMedia(effective)
      list.addEventListener('change', changed)
      return () => list.removeEventListener('change', changed)
    },
    [effective],
  )
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(effective).matches,
    () => false,
  )
}
