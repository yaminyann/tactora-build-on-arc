/**
 * Whether the trader has the Agent panel open. It can be opened on any app page from the header ("Ask AI") and stays open while
 * moving between pages and across a reload of this tab.
 */
import { createContext, useCallback, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { DOCK_MIN_WIDTH } from '@/lib/dock'

const KEY = 'tactora-agent-dock'

export interface AgentDock {
  open: boolean
  setOpen: (open: boolean) => void
  toggle: () => void
}

const Ctx = createContext<AgentDock | null>(null)

export function useAgentDock(): AgentDock {
  const c = useContext(Ctx)
  if (!c) throw new Error('useAgentDock must be used inside AgentDockProvider')
  return c
}

const read = () => {
  try {
    return sessionStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}

export function AgentDockProvider({ children }: { children: ReactNode }) {
  const [open, setState] = useState(read)
  const setOpen = useCallback((next: boolean) => {
    setState(next)
    try {
      if (next) sessionStorage.setItem(KEY, '1')
      else sessionStorage.removeItem(KEY)
    } catch {
      /* private mode: the panel is just not remembered */
    }
  }, [])
  const toggle = useCallback(() => setOpen(!open), [open, setOpen])
  const value = useMemo(() => ({ open, setOpen, toggle }), [open, setOpen, toggle])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

const wide = `(min-width: ${DOCK_MIN_WIDTH}px)`

/** Whether the window has room for the panel beside the page. Measured on the window itself, never shifted by the panel. */
export function useRoomBeside(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const list = window.matchMedia(wide)
      list.addEventListener('change', changed)
      return () => list.removeEventListener('change', changed)
    },
    () => window.matchMedia(wide).matches,
    () => false,
  )
}
