import { useCallback, useMemo } from 'react'
import { navigate, pagePath, parsePath, usePath } from '@/lib/route'

/** Every admin screen has its own address: /admin/users, /admin/stats, /admin/users/0x... so a screen can be linked, reloaded and reached with the back button. */
export const ADMIN_TABS = ['overview', 'users', 'stats', 'strategies', 'bridge', 'wallets', 'markets', 'logs', 'agent', 'news', 'models', 'voice', 'workers', 'keys', 'contract'] as const
export type AdminTab = (typeof ADMIN_TABS)[number]

export interface AdminRoute {
  tab: AdminTab
  /** The third part of the address: a wallet on the Users screen. */
  arg: string | null
}

const LEGACY: Record<string, AdminTab> = { platform: 'stats', statistics: 'stats', chat: 'agent' }
const ADDRESS = /^0x[0-9a-fA-F]{40}$/

/** `/admin/users/0xabc...` to its parts. An unknown or missing tab is the overview; a third part that is not a wallet is dropped. */
export function parseAdminPath(pathname: string): AdminRoute {
  const { page, sub } = parsePath(pathname)
  if (page !== 'admin') return { tab: 'overview', arg: null }
  const raw = (sub[0] ?? '').toLowerCase()
  const tab = (ADMIN_TABS as readonly string[]).includes(raw) ? (raw as AdminTab) : (LEGACY[raw] ?? 'overview')
  const arg = sub[1] && ADDRESS.test(sub[1]) ? sub[1].toLowerCase() : null
  return { tab, arg: tab === 'users' ? arg : null }
}

export const adminPath = (tab: AdminTab, arg?: string | null) => pagePath('admin', tab, ...(arg ? [arg] : []))

/** The current admin screen, kept in step with the address bar. */
export function useAdminRoute(): { route: AdminRoute; go: (tab: AdminTab, arg?: string | null) => void } {
  const path = usePath()
  const route = useMemo(() => parseAdminPath(path), [path])
  const go = useCallback((tab: AdminTab, arg?: string | null) => navigate(adminPath(tab, tab === 'users' ? arg : null)), [])
  return { route, go }
}
