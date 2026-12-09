import { useEffect } from 'react'
import { useAccount } from 'wagmi'
import { Toaster } from 'sonner'
import { NETWORKS } from '@/trading/networks'
import { SettingsProvider, useSettings } from '@/trading/settings'
import { Header } from '@/components/Header'
import { BridgePage } from '@/components/Bridge'
import { BridgeDrawer, BridgeDrawerProvider } from '@/components/BridgeDrawer'
import { BottomNav } from '@/components/BottomNav'
import { Footer } from '@/components/Footer'
import { Terminal } from '@/components/Terminal'
import { MarketsPage } from '@/components/Markets'
import { Dashboard } from '@/components/Dashboard'
import { AdminGate } from '@/components/AdminGate'
import { AgentStation } from '@/components/AgentStation'
import { SettingsPage } from '@/components/SettingsPage'
import { Landing } from '@/components/Landing'
import { PageFade } from '@/components/motion'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { Skeleton } from '@/components/ui'
import { useShortcuts } from '@/lib/shortcuts'
import { useReportWalletConnected } from '@/wallet/report'
import { ConnectDialogProvider } from '@/wallet/ConnectDialog'

function Shell() {
  const { networkKey, page, setPage, toasts, toastPosition, theme } = useSettings()
  const { isConnected, status } = useAccount()
  const network = NETWORKS[networkKey]
  const reconnecting = status === 'connecting' || status === 'reconnecting'
  useShortcuts()
  useReportWalletConnected()

  // A connected wallet means the visitor is a user: skip the landing page and open the terminal.
  useEffect(() => {
    if (page === 'home' && isConnected) setPage('trade', { replace: true })
  }, [page, isConnected, setPage])

  // The old platform page is part of the admin now.
  useEffect(() => {
    if (page === 'platform') setPage('admin', { replace: true })
  }, [page, setPage])

  const showLanding = page === 'home' && !isConnected
  // The Bridge is one card that fits the window: the page itself does not scroll and there is no footer under it.
  const fitWindow = page === 'bridge'

  // The admin is a full page of its own: no app header, footer or bottom bar, and its own scrolling.
  if (page === 'admin') {
    return (
      <div className="app-bg text-ink">
        <ErrorBoundary resetKey={page}>
          <AdminGate network={network} />
        </ErrorBoundary>
        {toasts !== 'off' && <Toaster position={toastPosition} offset={16} duration={5000} theme={theme} />}
      </div>
    )
  }

  return (
    <div className="app-bg text-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-full focus:bg-accent focus:px-4 focus:py-2 focus:text-accent-ink">
        Skip to content
      </a>
      <Header network={network} />
      <main
        id="main"
        className={
          fitWindow
            ? 'h-[calc(100dvh-3.5rem-env(safe-area-inset-top))] w-full overflow-hidden px-3 pb-[5.5rem] sm:px-6 md:pb-3 lg:px-8'
            : `w-full overflow-x-clip px-3 pt-2 sm:px-6 lg:px-8 ${showLanding ? 'pb-6' : 'pb-28 md:pb-6'}`
        }
      >
        <PageFade key={page} pageKey={page} className={fitWindow ? 'h-full' : undefined}>
            <ErrorBoundary resetKey={page}>
              {page === 'home' && (reconnecting ? <Skeleton className="h-[60vh]" /> : showLanding ? <Landing /> : null)}
              {page === 'markets' && <MarketsPage network={network} />}
              {page === 'trade' && <Terminal network={network} />}
              {page === 'dashboard' && <Dashboard network={network} />}
              {page === 'agent' && <AgentStation network={network} />}
              {page === 'bridge' && <BridgePage network={network} />}
              {page === 'settings' && <SettingsPage network={network} />}
            </ErrorBoundary>
        </PageFade>
      </main>
      {/* The footer belongs to the landing page only: every other page is a focused app screen with nothing under it. */}
      {showLanding && <Footer />}
      <BottomNav />
      <BridgeDrawer network={network} />
      {toasts !== 'off' && <Toaster position={toastPosition} offset={toastPosition === 'top-center' ? 64 : 76} duration={5000} theme={theme} />}
    </div>
  )
}

export default function App() {
  return (
    <SettingsProvider>
      <ConnectDialogProvider>
        <BridgeDrawerProvider>
          <Shell />
        </BridgeDrawerProvider>
      </ConnectDialogProvider>
    </SettingsProvider>
  )
}
