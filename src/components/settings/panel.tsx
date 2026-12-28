/** Opens the settings panel from anywhere: the header's gear, the phone's More sheet, a `/settings` link. */
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'

export type SettingsView = 'home' | 'accent' | 'display' | 'trading' | 'chart' | 'notifications' | 'time' | 'start' | 'shortcuts' | 'agent' | 'data' | 'about'

interface Panel {
  isOpen: boolean
  view: SettingsView
  open: (view?: SettingsView) => void
  close: () => void
  show: (view: SettingsView) => void
}

const Ctx = createContext<Panel>({ isOpen: false, view: 'home', open: () => undefined, close: () => undefined, show: () => undefined })

export function useSettingsPanel(): Panel {
  return useContext(Ctx)
}

export function SettingsPanelProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ open: boolean; view: SettingsView }>({ open: false, view: 'home' })
  const open = useCallback((view?: SettingsView) => setState({ open: true, view: view ?? 'home' }), [])
  // The view is kept while the panel slides out, so it does not jump back to the list on the way.
  const close = useCallback(() => setState((s) => ({ ...s, open: false })), [])
  const show = useCallback((view: SettingsView) => setState((s) => ({ ...s, view })), [])
  const value = useMemo(() => ({ isOpen: state.open, view: state.view, open, close, show }), [state.open, state.view, open, close, show])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
