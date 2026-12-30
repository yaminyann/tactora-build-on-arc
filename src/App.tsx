import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useAccount } from 'wagmi'
import { Toaster } from 'sonner'
import { MotionConfig } from 'framer-motion'
import { NETWORKS } from '@/trading/networks'
import { SettingsProvider, useSettings, type Page } from '@/trading/settings'
import { Header } from '@/components/Header'
import { BridgePage } from '@/components/Bridge'
import { BridgeDrawer, BridgeDrawerProvider } from '@/components/BridgeDrawer'
import { LandingHeader } from '@/components/LandingHeader'
import { MobileBottomNav } from '@/components/MobileBottomNav'
import { Preloader } from '@/components/Preloader'
import { Footer } from '@/components/Footer'
import { Terminal } from '@/components/Terminal'
import { MarketsPage } from '@/components/Markets'
import { Dashboard } from '@/components/Dashboard'
import { AdminGate } from '@/components/AdminGate'
import { AgentHost } from '@/components/agent/AgentHost'
import { AgentDockProvider, useAgentDock, useRoomBeside } from '@/components/agent/dock'
import { setDocked } from '@/lib/dock'
import { SettingsPanelProvider, useSettingsPanel } from '@/components/settings/panel'
import { SettingsPanel } from '@/components/settings/SettingsPanel'
import { BrandKitPage } from '@/components/brandkit/BrandKit'
import { AnnouncementsPage } from '@/components/content/Announcements'
import { ApiReferencePage } from '@/components/content/ApiReference'
import { ChangelogPage } from '@/components/content/Changelog'
import { DocsPage } from '@/components/content/Docs'
import { CONTENT_PAGES } from '@/content/nav'
import { PageFade } from '@/components/motion'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { useShortcuts } from '@/lib/shortcuts'
import { useReportWalletConnected } from '@/wallet/report'
import { ConnectDialogProvider } from '@/wallet/ConnectDialog'

// The landing page and its motion libraries are a chunk of their own: the app screens never load them.
const Landing = lazy(() => import('@/components/Landing').then((m) => ({ default: m.Landing })))
// The same indigo as the hero, so nothing flashes while the page is on its way.
const landingHold = <div className="min-h-[100svh] bg-tactora-indigo" aria-hidden="true" />

function Shell() {
  const { networkKey, page, setPage, toasts, toastPosition, theme } = useSettings()
  const { isConnected, status } = useAccount()
  const network = NETWORKS[networkKey]
  // wagmi stays "reconnecting" until it has tried every connector, and WalletConnect can take a long time to start. A returning
  // wallet is back within a moment, so wait that long for it and then show the landing page instead of an empty card.
  const waiting = (status === 'connecting' || status === 'reconnecting') && !isConnected
  const [gaveUp, setGaveUp] = useState(false)
  useEffect(() => {
    if (!waiting) return
    const t = setTimeout(() => setGaveUp(true), 1500)
    return () => clearTimeout(t)
  }, [waiting])
  const reconnecting = waiting && !gaveUp
  useShortcuts()
  useReportWalletConnected()

  // `/settings` is a panel over the page you were on (Markets when the link is opened directly), not a page of its own.
  const [under, setUnder] = useState<Page>(page === 'settings' ? 'markets' : page)
  if (page !== 'settings' && under !== page) setUnder(page)
  const shown = page === 'settings' ? under : page
  const openSettings = useSettingsPanel().open
  useEffect(() => {
    if (page !== 'settings') return
    openSettings()
    setPage(under, { replace: true })
  }, [page, under, openSettings, setPage])

  // A connected wallet means the visitor is a user: skip the landing page and open the Markets page.
  useEffect(() => {
    if (page === 'home' && isConnected) setPage('markets', { replace: true })
  }, [page, isConnected, setPage])

  // The old platform page is part of the admin now.
  useEffect(() => {
    if (page === 'platform') setPage('admin', { replace: true })
  }, [page, setPage])

  const showLanding = shown === 'home' && !isConnected
  // Information pages (docs, API, changelog and the rest) read like a site, so they end with the footer too.
  const showFooter = showLanding || CONTENT_PAGES.includes(shown)
  // The Bridge is one card that fits the window: the page itself does not scroll and there is no footer under it.
  const fitWindow = shown === 'bridge'
  // The connected Dashboard has its own side menu against the left edge, so from lg it takes the whole window and pads itself.
  const edgeToEdge = shown === 'dashboard' && isConnected

  // The Agent panel can be opened beside any app page. It is not offered on the Agent page (that is the Agent already), the landing
  // page or the admin.
  const dock = useAgentDock()
  const roomBeside = useRoomBeside()
  const panelOpen = dock.open && shown !== 'agent' && shown !== 'admin' && !showLanding
  const beside = panelOpen && roomBeside
  useLayoutEffect(() => {
    setDocked(beside)
  }, [beside])
  // The Agent mounts the first time it is used and then stays for the visit, so its conversation carries across pages.
  const [agentUsed, setAgentUsed] = useState(false)
  if (!agentUsed && (shown === 'agent' || panelOpen)) setAgentUsed(true)
  // On a phone the panel fills the screen, so going to another page (from inside it, too) closes it.
  const lastPage = useRef(shown)
  useEffect(() => {
    if (lastPage.current === shown) return
    lastPage.current = shown
    if (dock.open && window.matchMedia('(max-width: 639px)').matches) dock.setOpen(false)
  }, [shown, dock])

  // The admin is a full page of its own: no app header, footer or bottom bar, and its own scrolling.
  if (shown === 'admin') {
    return (
      <div className="app-bg text-ink">
        <ErrorBoundary resetKey={shown}>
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
      {showLanding ? <LandingHeader /> : <Header network={network} />}
      <main
        id="main"
        className={
          showLanding
            ? 'w-full overflow-x-clip'
            : fitWindow
            ? 'h-[calc(100dvh-var(--header-h)-env(safe-area-inset-top))] w-full overflow-hidden px-3 pb-[5.5rem] pt-2 sm:px-6 md:pb-3 lg:px-8'
            : `w-full overflow-x-clip px-3 pt-2 sm:px-6 ${edgeToEdge ? 'lg:p-0' : shown === 'trade' ? 'lg:px-3' : 'lg:px-8'} ${showFooter ? 'pb-6' : 'pb-28 md:pb-6'}`
        }
      >
        <PageFade key={shown} pageKey={shown} className={fitWindow ? 'h-full' : undefined}>
            <ErrorBoundary resetKey={shown}>
              {shown === 'home' && (reconnecting ? landingHold : showLanding ? <Suspense fallback={landingHold}><Landing /></Suspense> : null)}
              {shown === 'markets' && <MarketsPage />}
              {shown === 'trade' && <Terminal network={network} />}
              {shown === 'dashboard' && <Dashboard network={network} />}
              {shown === 'bridge' && <BridgePage network={network} />}
              {shown === 'brand-kit' && <BrandKitPage />}
              {shown === 'docs' && <DocsPage />}
              {shown === 'api' && <ApiReferencePage />}
              {shown === 'changelog' && <ChangelogPage />}
              {shown === 'announcements' && <AnnouncementsPage />}
            </ErrorBoundary>
        </PageFade>
        {agentUsed && (
          <ErrorBoundary widget="The Agent" resetKey={shown}>
            <AgentHost network={network} onPage={shown === 'agent'} panel={panelOpen} beside={beside} />
          </ErrorBoundary>
        )}
      </main>
      {/* The footer belongs to the landing page and the information pages: every app screen is a focused page with nothing under it. */}
      {showFooter && <Footer />}
      <MobileBottomNav />
      <Preloader />
      <BridgeDrawer network={network} />
      <SettingsPanel network={network} />
      {toasts !== 'off' && <Toaster position={toastPosition} offset={toastPosition === 'top-center' ? 64 : 76} duration={5000} theme={theme} />}
    </div>
  )
}

/** Every Motion animation follows the device's reduced-motion request, and Settings > Motion when it is off. */
function MotionRoot({ children }: { children: ReactNode }) {
  const { animate } = useSettings()
  return <MotionConfig reducedMotion={animate ? 'user' : 'always'}>{children}</MotionConfig>
}

export default function App() {
  return (
    <SettingsProvider>
      <MotionRoot>
        <ConnectDialogProvider>
          <BridgeDrawerProvider>
            <AgentDockProvider>
              <SettingsPanelProvider>
                <Shell />
              </SettingsPanelProvider>
            </AgentDockProvider>
          </BridgeDrawerProvider>
        </ConnectDialogProvider>
      </MotionRoot>
    </SettingsProvider>
  )
}
