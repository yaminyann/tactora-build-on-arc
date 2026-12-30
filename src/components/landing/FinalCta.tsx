import { onPlainClick, pagePath } from '@/lib/route'
import { useSettings } from '@/trading/settings'
import { EditorialArtFrame } from '../EditorialArtFrame'
import { Reveal } from '../motion'

/** White on indigo: the last word, the monument to the mark, and one way in. */
export function FinalCta() {
  const { setPage } = useSettings()
  return (
    <section className="px-3 pb-6 sm:px-6 lg:pb-8" aria-labelledby="cta-title">
      <div className="on-indigo mx-auto grid max-w-[1360px] items-center gap-6 overflow-hidden rounded-[32px] bg-tactora-indigo px-6 py-14 text-white sm:px-12 lg:grid-cols-[minmax(0,6fr)_minmax(0,5fr)] lg:gap-10 lg:px-20 lg:py-20">
        <Reveal>
          <h2 id="cta-title" className="text-[clamp(2.6rem,6vw,4.75rem)] font-semibold leading-[1] tracking-[-0.04em]">
            Your price. Your signature.
          </h2>
          <p className="mt-5 max-w-lg text-lg leading-relaxed text-white/85">Connect a wallet, set your terms and follow every order from signature to settlement.</p>
          <div className="mt-9 flex flex-col gap-3 min-[420px]:flex-row">
            <a href={pagePath('trade')} onClick={onPlainClick(() => setPage('trade'))} draggable={false} className="press inline-flex h-[52px] items-center justify-center rounded-full bg-white px-8 text-[15px] font-semibold text-tactora-indigo-700 hover:bg-white/90">
              Launch Terminal
            </a>
            <a href={pagePath('markets')} className="press inline-flex h-[52px] items-center justify-center rounded-full px-8 text-[15px] font-semibold ring-1 ring-inset ring-white/50 hover:bg-white/10">
              See the markets
            </a>
          </div>
        </Reveal>
        <EditorialArtFrame art="monolith" drift={16} className="order-first w-full text-white lg:order-none" />
      </div>
    </section>
  )
}
