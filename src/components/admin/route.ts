import { useCallback, useEffect, useState } from 'react'

/** Every admin screen has its own address: #/admin/users, #/admin/stats, #/admin/users/0x... so a screen can be linked, reloaded and reached with the back button. */
export const ADMIN_TABS = ['overview', 'users', 'stats', 'bridge', 'wallets', 'markets', 'logs', 'agent', 'models', 'voice', 'workers', 'keys', 'contract'] as const
export type AdminTab = (typeof ADMIN_TABS)[number]

export interface AdminRoute {
  tab: AdminTab
  /** The third part of the address: a wallet on the Users screen. */
  arg: string | null
}

const LEGACY: Record<string, AdminTab> = { platform: 'stats', statistics: 'stats', chat: 'agent' }
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** `#/admin/users/0xabc...` to its parts. An unknown or missing tab is the overview; a third part that is not a wallet is dropped. */
export function parseAdminHash(hash: string): AdminRoute {
  const parts = hash.replace(/^#\/?/, '').split(/[/?]/)
  if (parts[0] !== 'admin') return { tab: 'overview', arg: null }
  const raw = (parts[1] ?? '').toLowerCase()
  const tab = (ADMIN_TABS as readonly string[]).includes(raw) ? (raw as AdminTab) : (LEGACY[raw] ?? 'overview')
  const arg = parts[2] && ADDRESS.test(parts[2]) ? parts[2].toLowerCase() : null
  return { tab, arg: tab === 'users' ? arg : null }
}

export const adminHash = (tab: AdminTab, arg?: string | null) => `#/admin/${tab}${arg ? `/${arg}` : ''}`

/** The current admin screen, kept in step with the address bar. */
export function useAdminRoute(): { route: AdminRoute; go: (tab: AdminTab, arg?: string | null) => void } {
  const [route, setRoute] = useState<AdminRoute>(() => parseAdminHash(location.hash))
  useEffect(() => {
    const on = () => {
      if (pageIsAdmin(location.hash)) setRoute(parseAdminHash(location.hash))
    }
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const go = useCallback((tab: AdminTab, arg?: string | null) => {
    const next = adminHash(tab, arg)
    if (location.hash !== next) location.hash = next.slice(1)
    setRoute({ tab, arg: tab === 'users' && arg ? arg.toLowerCase() : null })
  }, [])
  return { route, go }
}

const pageIsAdmin = (hash: string) => hash.replace(/^#\/?/, '').split(/[/?]/)[0] === 'admin'
