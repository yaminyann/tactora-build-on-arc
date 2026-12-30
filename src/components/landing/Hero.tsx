import { onPlainClick, pagePath } from '@/lib/route'
import { useSettings } from '@/trading/settings'
import { EditorialArtFrame } from '../EditorialArtFrame'
import { HeroStory } from './HeroStory'

/** The headline, two ways in, and the engraving of a phonograph: you say the trade, the Agent writes it up, you sign. */
export function Hero() {
  const { setPage } = useSettings()
  return (
    <section className="on-indigo relative isolate overflow-hidden bg-tactora-indigo text-white" aria-labelledby="hero-title">
      <div className="mx-auto grid max-w-[1280px] items-center gap-4 px-5 pb-10 pt-[calc(env(safe-area-inset-top)+6.5rem)] sm:px-8 lg:min-h-[100svh] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:gap-8 lg:pb-12 lg:pt-24">
        <div className="min-w-0">
          <h1 id="hero-title" className="text-[clamp(2.75rem,12vw,5.5rem)] font-semibold leading-[0.96] tracking-[-0.045em] lg:text-[clamp(3.25rem,5.8vw,5.75rem)]">
            Say the trade.{' '}
            <br />
            Sign it yourself.
          </h1>
          <p className="mt-7 max-w-lg text-lg leading-relaxed text-white/85">A non-custodial trading terminal. Tell the AI Agent what you want in plain words, or place limit, stop, OCO and DCA orders yourself. Swaps are compared across routers, and nothing moves until your wallet signs.</p>
          <div className="mt-8 flex flex-col gap-3 min-[420px]:flex-row">
            <a href={pagePath('trade')} onClick={onPlainClick(() => setPage('trade'))} draggable={false} className="press inline-flex h-[52px] items-center justify-center rounded-full bg-white px-7 text-[15px] font-semibold text-tactora-indigo-700 hover:bg-white/90">
              Launch Terminal
            </a>
            <a href={pagePath('agent')} className="press inline-flex h-[52px] items-center justify-center rounded-full px-7 text-[15px] font-semibold ring-1 ring-inset ring-white/50 hover:bg-white/10">
              Try the AI Agent
            </a>
          </div>
        </div>
        <EditorialArtFrame art="phonograph" priority drift={26} className="mx-auto w-full max-w-[460px] text-white sm:max-w-[540px] lg:max-w-none">
          <HeroStory />
        </EditorialArtFrame>
      </div>
    </section>
  )
}
