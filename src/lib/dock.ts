/**
 * The Agent panel beside the page. While it takes DOCK_WIDTH of a wide window, the page has less room than the window says, so
 * every layout that switches above 1024px has to switch DOCK_WIDTH later. CSS does that in postcss.config.js, JavaScript in
 * `dockedQuery` (used by useMediaQuery). Keep DOCK_WIDTH equal to the one in postcss.config.js.
 */
export const DOCK_WIDTH = 360
/** Narrower windows show the panel over the page: beside it, too little would be left (under about 980px). */
export const DOCK_MIN_WIDTH = 1340

let docked = false
const listeners = new Set<() => void>()

export const isDocked = () => docked

export function subscribeDock(changed: () => void) {
  listeners.add(changed)
  return () => void listeners.delete(changed)
}

/** Takes (or gives back) the room for the panel: `html[data-dock]` and `--dock` for the styles, listeners for the scripts. */
export function setDocked(next: boolean) {
  if (next === docked) return
  docked = next
  const root = document.documentElement
  if (next) {
    root.setAttribute('data-dock', '')
    root.style.setProperty('--dock', `${DOCK_WIDTH}px`)
  } else {
    root.removeAttribute('data-dock')
    root.style.removeProperty('--dock')
  }
  for (const l of listeners) l()
}

/** A "(min-width: Npx)" query as it reads now: the wide ones move by the width of the panel while it is beside the page. */
export function dockedQuery(query: string, on: boolean = docked): string {
  const m = /^\(min-width:\s*(\d+)px\)$/.exec(query)
  return on && m && Number(m[1]) > 1024 ? `(min-width: ${Number(m[1]) + DOCK_WIDTH}px)` : query
}
