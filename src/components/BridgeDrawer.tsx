import { createContext, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import type { NetworkConfig } from '@/trading/networks'
import { lazyPage } from '@/lib/lazyPage'
import { Sheet } from './ui'

// The bridge's code arrives when the drawer (or the Bridge page) is first opened.
const BridgePanel = lazyPage(() => import('./Bridge').then((m) => m.BridgePanel))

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
  return (
    <Sheet open={isOpen} onClose={close} title="Deposit USDC to Arc" description="From another chain, with Circle CCTP" className="sm:w-[480px]">
      <div className="px-5 py-5 sm:px-6">
        <Suspense fallback={<div className="min-h-[24rem]" aria-hidden="true" />}>
          <BridgePanel key={`${network.key}:${epoch}`} network={network} preset={preset ?? undefined} compact lockDirection />
        </Suspense>
      </div>
    </Sheet>
  )
}
