import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { NetworkConfig } from '@/trading/networks'
import { BridgePanel } from './Bridge'

export interface DrawerPreset {
  /** USDC to fill in, as typed (for example "500"). */
  amount?: string
  /** A chain name as typed ("arbitrum", "base"): the source chain to start from, when it is one the app offers. */
  source?: string
}

interface Drawer {
  open: (preset?: DrawerPreset) => void
  close: () => void
  isOpen: boolean
  preset: DrawerPreset | null
  /** Counts up on every open, so a preset starts the form afresh. */
  epoch: number
}

const Ctx = createContext<Drawer>({ open: () => undefined, close: () => undefined, isOpen: false, preset: null, epoch: 0 })

/** Opens the quick-deposit drawer from anywhere (the Account box, the Agent), so a trader never leaves the chart to bring USDC in. */
export function useBridgeDrawer(): Drawer {
  return useContext(Ctx)
}

export function BridgeDrawerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ open: boolean; preset: DrawerPreset | null; key: number }>({ open: false, preset: null, key: 0 })
  const open = useCallback((preset?: DrawerPreset) => setState((s) => ({ open: true, preset: preset ?? null, key: s.key + 1 })), [])
  const close = useCallback(() => setState((s) => ({ ...s, open: false })), [])
  const value = useMemo(() => ({ open, close, isOpen: state.open, preset: state.preset, epoch: state.key }), [open, close, state.open, state.preset, state.key])
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

/** A panel that slides in from the right on a desktop and rises from the bottom on a phone. The page behind stays where it was. */
export function BridgeDrawer({ network }: { network: NetworkConfig }) {
  const { isOpen, close, preset, epoch } = useBridgeDrawer()
  useEffect(() => {
    if (!isOpen) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isOpen, close])
  if (!isOpen) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end bg-black/30 sm:items-stretch" onMouseDown={close}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Deposit USDC to Arc"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-panel shadow-[0_12px_40px_rgb(0_0_0/0.18)] sm:max-h-none sm:w-[440px] sm:rounded-none sm:border-y-0 sm:border-r-0"
      >
        <header className="flex items-center justify-between gap-3 border-b border-line px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold">Deposit USDC to Arc</h2>
            <p className="text-xs text-mute">From another chain, with Circle CCTP</p>
          </div>
          <button aria-label="Close" onClick={close} className="press grid h-8 w-8 place-items-center rounded-lg text-mute hover:bg-raised hover:text-ink">
            <X className="h-4 w-4" />
          </button>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <BridgePanel key={`${network.key}:${epoch}`} network={network} preset={preset ?? undefined} compact lockDirection />
        </div>
      </aside>
    </div>
  )
}
