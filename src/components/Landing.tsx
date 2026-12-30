import { useEffect } from 'react'
import { ScrollTrigger } from '@/lib/gsap'
import { useCinematic } from '@/lib/useCinematic'
import { BridgeChainsSection } from './landing/BridgeChainsSection'
import { ExecutionFlow } from './landing/ExecutionFlow'
import { Faq } from './landing/Faq'
import { Features } from './landing/Features'
import { FinalCta } from './landing/FinalCta'
import { Hero } from './landing/Hero'
import { LiveMarkets } from './landing/LiveMarkets'
import { SayIt } from './landing/SayIt'
import { SmoothScrollProvider } from './SmoothScrollProvider'
import { ThemeVideoOverlay, type Beat, type Film } from './ThemeVideoOverlay'
import type { Theme } from '@/trading/settings'

/*
 * The landing page: white on indigo, told with engravings, type and live figures, never with screenshots of the app. In
 * order: the hero; a sentence the Agent reads; a pinned film with three beats; live markets; the bridge across chains; how
 * trading works; the path of a trade; four questions; one way in. Only live, plain facts: no user counts, partners,
 * testimonials or audit claims, and nothing that is not built is shown (owner's decision). Risk and audit facts live in the
 * Risk notice (LegalDialog), opened from the footer and the menu.
 * This file is loaded on its own, so the scrolling libraries never weigh on the app screens.
 */

// An armillary sphere turning, engraved, the same loop in each theme (scripts/brand/art/build.ts).
const FILMS: Record<Theme, Film> = {
  light: { src: '/film/tactora-film-light.mp4', poster: '/film/tactora-film-light-poster.webp' },
  dark: { src: '/film/tactora-film-dark.mp4', poster: '/film/tactora-film-dark-poster.webp' },
}

const BEATS: Beat[] = [
  { title: 'AI-assisted execution', body: 'Say what you want. The Agent reads it back as a precise order, and nothing moves until your wallet signs.' },
  { title: 'Every route, compared', body: 'Swap quotes arrive from several routers, and the one that guarantees you the most is the one you sign.' },
  { title: 'Multi-chain liquidity', body: 'Native USDC from Ethereum, Base, Arbitrum, OP Mainnet and Polygon reaches Arc through Circle CCTP.' },
]

export function Landing() {
  const cinematic = useCinematic()
  // Web fonts change heights a little: measure the scroll positions again once they are in.
  useEffect(() => {
    void document.fonts?.ready.then(() => ScrollTrigger.refresh())
  }, [])
  // A phone paints its status bar in the theme colour: the hero's indigo while the landing page is open.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
    if (!meta) return
    const before = meta.content
    meta.content = '#5131fa'
    return () => {
      meta.content = before
    }
  }, [])
  return (
    <SmoothScrollProvider enabled={cinematic}>
      <div className="w-full bg-panel text-ink dark:bg-canvas">
        <Hero />
        <SayIt />
        <ThemeVideoOverlay films={FILMS} beats={BEATS} label="How Tactora works" />
        <LiveMarkets />
        <BridgeChainsSection />
        <Features />
        <ExecutionFlow />
        <Faq />
        <FinalCta />
      </div>
    </SmoothScrollProvider>
  )
}
