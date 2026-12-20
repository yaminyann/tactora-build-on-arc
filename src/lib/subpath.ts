import { useEffect, useState } from 'react'

/** The parts of the hash after the page name: `#/docs/orders` gives `['orders']`. */
export function subPath(hash: string = location.hash): string[] {
  const [path = ''] = hash.replace(/^#\/?/, '').split('?')
  return path.split('/').slice(1).filter(Boolean)
}

/** Follows the hash, so a page with its own sub-pages (docs, the admin) redraws on back, forward and links. */
export function useSubPath(): string[] {
  const [parts, setParts] = useState<string[]>(() => subPath())
  useEffect(() => {
    const on = () => setParts(subPath())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return parts
}
