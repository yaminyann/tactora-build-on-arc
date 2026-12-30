import { useSyncExternalStore } from 'react'

/*
 * Clean addresses (`/markets`, `/docs/orders`, `/admin/users/0x...`) on the History API, with no `#`.
 *
 * - `PAGE_SLUG` is the single list of pages and the first part of each address. Home is the root. The API reference is `/api-reference`,
 *   not `/api`, because `/api/` belongs to the backend proxy (nginx and the Vite dev server) and a page there would never load.
 * - Links stay ordinary `<a href="/markets">` (copy, middle-click and open in a new tab all work); `installRouter` turns a plain click on one
 *   of our own pages into a client-side move, and leaves files such as `/brand/tactora-brand-kit.zip`, other sites and `#fragment` links alone.
 * - An address from the hash era (`/#/markets`, `/#/docs/orders`) is rewritten once to its clean form, so saved and shared links still open.
 */

/** Page name to the first part of its address. */
export const PAGE_SLUG = {
  home: '',
  markets: 'markets',
  trade: 'trade',
  dashboard: 'dashboard',
  agent: 'agent',
  bridge: 'bridge',
  settings: 'settings',
  admin: 'admin',
  platform: 'platform',
  'brand-kit': 'brand-kit',
  docs: 'docs',
  api: 'api-reference',
  changelog: 'changelog',
  announcements: 'announcements',
} as const

export type Page = keyof typeof PAGE_SLUG

const SLUG_PAGE = new Map<string, Page>((Object.entries(PAGE_SLUG) as [Page, string][]).map(([page, slug]) => [slug, page]))

/** An address to its page and the parts after it: `/docs/orders` gives `docs` and `['orders']`. An unknown first part is no page. */
export function parsePath(pathname: string): { page: Page | null; sub: string[] } {
  const parts = pathname.split('?')[0].split('/').filter(Boolean)
  const first = (parts[0] ?? '').toLowerCase()
  // `/home` is the landing page under its old name, and the SDK preview page is now part of the API reference.
  const page = first === 'home' ? 'home' : first === 'sdk' ? 'api' : (SLUG_PAGE.get(first) ?? null)
  return { page, sub: page && parts.length > 0 ? parts.slice(1) : [] }
}

/** The page named by an address (`/trade`), if it is one we have. The bare root is the landing page. */
export const pageFromPath = (pathname: string = location.pathname): Page | null => parsePath(pathname).page

/** The address of a page, with any parts after it: `pagePath('docs', 'orders')` is `/docs/orders`. */
export const pagePath = (page: Page, ...sub: string[]): string => '/' + [PAGE_SLUG[page], ...sub].filter(Boolean).join('/')

/** A hash-era address (`#/docs/orders?x=1`) as its clean path (`/docs/orders?x=1`), or null when it is not one of ours. */
export function legacyHashToPath(hash: string): string | null {
  const m = /^#\/([^?#]*)(\?.*)?$/.exec(hash)
  if (!m) return null
  // The hash era called the API reference `api`.
  const parts = m[1].split('/').filter(Boolean)
  if (parts[0]?.toLowerCase() === 'api') parts[0] = PAGE_SLUG.api
  const { page, sub } = parsePath('/' + parts.join('/'))
  return page ? pagePath(page, ...sub) + (m[2] ?? '') : null
}

const listeners = new Set<() => void>()
const emit = () => {
  for (const l of listeners) l()
}

/** Calls `cb` whenever the address changes: a link, `navigate`, or the back and forward buttons. Returns the unsubscribe function. */
export function subscribeRoute(cb: () => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

/** Goes to an address on this site. `replace` swaps the current history entry, so a redirect does not trap the back button. */
export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const next = new URL(to, location.href)
  if (next.origin !== location.origin) {
    location.assign(next.href)
    return
  }
  const url = next.pathname + next.search + next.hash
  if (url !== location.pathname + location.search + location.hash) {
    if (opts.replace) history.replaceState(null, '', url)
    else history.pushState(null, '', url)
  }
  emit()
}

/** The current path, kept in step with the address bar. */
export function usePath(): string {
  return useSyncExternalStore(subscribeRoute, () => location.pathname, () => '/')
}

function upgradeLegacyHash(): void {
  const path = legacyHashToPath(location.hash)
  if (path === null) return
  history.replaceState(null, '', path)
  emit()
}

/**
 * For a link that does something of its own on a plain click (close a menu, go back to the top): it stays a real `<a href>`, so
 * search engines can follow it and middle-click or "open in new tab" work, and a plain click runs `act` instead.
 */
export function onPlainClick(act: () => void) {
  return (e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault(): void }): void => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    act()
  }
}

function onClick(e: MouseEvent): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return
  const url = new URL(a.href, location.href)
  // Other sites, and files such as /brand/tactora-brand-kit.zip or /icon-512.png, load the normal way.
  if (url.origin !== location.origin || !pageFromPath(url.pathname)) return
  // Only a #fragment changed on this page: the browser scrolls to it.
  if (url.pathname === location.pathname && url.search === location.search && url.hash) return
  e.preventDefault()
  navigate(url.pathname + url.search + url.hash)
}

let installed = false

/** Call once before the app draws: rewrites a hash-era address, follows back and forward, and handles clicks on our own links. */
export function installRouter(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  upgradeLegacyHash()
  window.addEventListener('popstate', emit)
  // A hash-era link pasted into an open tab.
  window.addEventListener('hashchange', upgradeLegacyHash)
  document.addEventListener('click', onClick)
}
