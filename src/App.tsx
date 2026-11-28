import { useEffect } from 'react'
import { useAccount } from 'wagmi'
import { AnimatePresence } from 'framer-motion'
import { Toaster } from 'sonner'
import { NETWORKS } from '@/trading/networks'
import { SettingsProvider, useSettings } from '@/trading/settings'
import { Header } from '@/components/Header'
import { BottomNav } from '@/components/BottomNav'
import { Footer } from '@/components/Footer'
import { Terminal } from '@/components/Terminal'
import { Dashboard } from '@/components/Dashboard'
import { Admin } from '@/components/Admin'
import { Platform } from '@/components/Platform'
import { AgentStation } from '@/components/AgentStation'
import { SettingsPage } from '@/components/SettingsPage'
import { Landing } from '@/components/Landing'
import { PageFade } from '@/components/motion'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { Skeleton } from '@/components/ui'
import { useShortcuts } from '@/lib/shortcuts'
import { ConnectDialogProvider } from '@/wallet/ConnectDialog'

function Shell() {
  const { networkKey, page, setPage, toasts, toastPosition, theme } = useSettings()
  const { isConnected, status } = useAccount()
  const network = NETWORKS[networkKey]
  const reconnecting = status === 'connecting' || status === 'reconnecting'
  useShortcuts()

  // A connected wallet means the visitor is a user: skip the landing page and open the terminal.
  useEffect(() => {
    if (page === 'home' && isConnected) setPage('trade', { replace: true })
  }, [page, isConnected, setPage])

  const showLanding = page === 'home' && !isConnected

  return (
    <div className="app-bg text-ink md:p-4 lg:p-6">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded-full focus:bg-accent focus:px-4 focus:py-2 focus:text-accent-ink">
        Skip to content
      </a>
      <div className="app-frame mx-auto min-h-dvh max-w-[1560px] border-white/70 md:min-h-[calc(100dvh-2rem)] md:rounded-[36px] md:border lg:min-h-[calc(100dvh-3rem)]">
      <Header network={network} />
      <main id="main" className="w-full px-3 pb-6 pt-2 sm:px-6 lg:px-8">
        <AnimatePresence mode="wait" initial={false}>
          <PageFade key={page} pageKey={page}>
            <ErrorBoundary resetKey={page}>
              {page === 'home' && (reconnecting ? <Skeleton className="h-[60vh]" /> : showLanding ? <Landing /> : null)}
              {page === 'trade' && <Terminal network={network} />}
              {page === 'dashboard' && <Dashboard network={network} />}
              {page === 'agent' && <AgentStation network={network} />}
              {page === 'settings' && <SettingsPage network={network} />}
              {page === 'admin' && <Admin network={network} />}
              {page === 'platform' && <Platform />}
            </ErrorBoundary>
          </PageFade>
        </AnimatePresence>
      </main>
      <Footer />
      </div>
      <BottomNav />
      {toasts !== 'off' && <Toaster position={toastPosition} offset={toastPosition === 'top-center' ? 64 : 76} duration={5000} theme={theme} />}
    </div>
  )
}

export default function App() {
  return (
    <SettingsProvider>
      <ConnectDialogProvider>
        <Shell />
      </ConnectDialogProvider>
    </SettingsProvider>
  )
}
