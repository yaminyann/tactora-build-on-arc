import { useMemo } from 'react'
import { parsePath, usePath } from './route'

/** The parts of the address after the page name: `/docs/orders` gives `['orders']`. */
export function subPath(pathname: string = location.pathname): string[] {
  return parsePath(pathname).sub
}

/** Follows the address, so a page with its own sub-pages (docs, the admin) redraws on back, forward and links. */
export function useSubPath(): string[] {
  const path = usePath()
  return useMemo(() => subPath(path), [path])
}
