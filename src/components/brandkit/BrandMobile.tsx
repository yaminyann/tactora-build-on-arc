import { useState } from 'react'
import { Notice, Segmented } from '../ui'
import { DownloadLinks, Section } from './parts'

/**
 * Real screenshots of the app on a phone, taken by scripts/brand/capture-mobile.ts (Arc Testnet, no wallet connected, live prices)
 * and framed here with CSS. Nothing is mocked up: if the app changes, retake the screens and the showcase images.
 */
const SCREENS = [
  { id: 'home', title: 'Home', note: 'The landing page with the agent prompt.' },
  { id: 'markets', title: 'Markets', note: 'Every token with a real pool on Arc.' },
  { id: 'trade', title: 'Trade', note: 'The order form: market, limit, stops and DCA.' },
  { id: 'agent', title: 'Agent', note: 'Plain words in, a plan you approve out.' },
  { id: 'more', title: 'More', note: 'Bridge, settings, resources and the theme.' },
] as const

type Theme = 'light' | 'dark'
const shot = (theme: Theme, id: string) => `/brand/mobile/screens/${theme}-${id}.png`
const showcase = (theme: Theme) => `/brand/mobile/tactora-mobile-showcase-${theme}.png`

/** A plain phone frame around one screenshot. No notch: the app draws its own header at the very top. */
function Phone({ src, alt }: { src: string; alt: string }) {
  return (
    <div className="mx-auto w-full max-w-[230px] rounded-[2.4rem] bg-tactora-ink p-[5px] shadow-hard-lg ring-1 ring-black/10 dark:ring-white/15">
      <img src={src} alt={alt} width={780} height={1688} loading="lazy" decoding="async" draggable={false} className="block aspect-[390/844] w-full select-none rounded-[2.1rem] object-cover" />
    </div>
  )
}

export function MobileSection() {
  const [theme, setTheme] = useState<Theme>('light')
  return (
    <Section id="mobile" title="Mobile" intro="The app on a phone: a compact header, a floating tab bar with four pages and More, and the page you are on shown by name. These are real screenshots, not drawings.">
      <Notice tone="info" title="What these are">
        Taken from the running app on Arc Testnet with no wallet connected, at 390 by 844 and twice the pixels. Prices were live when the screens were taken. Test tokens have no value. Desktop screenshots are not part of the kit yet.
      </Notice>

      <div className="mt-5 overflow-hidden rounded-[22px] bg-panel shadow-card">
        <img src={showcase(theme)} alt={`Three phones showing the Tactora Markets, Trade and Agent screens, ${theme} theme`} width={2400} height={1350} loading="lazy" decoding="async" draggable={false} className="block h-auto w-full select-none" />
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="min-w-0">
            <span className="block text-sm font-semibold">Showcase, {theme}</span>
            <span className="block text-xs text-mute">2400 by 1350, for a banner, a post or a slide.</span>
          </span>
          <DownloadLinks files={[{ label: 'PNG', href: showcase(theme) }]} />
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-semibold">Screens</h3>
        <Segmented
          value={theme}
          onChange={setTheme}
          options={[
            { id: 'light', label: 'Light' },
            { id: 'dark', label: 'Dark' },
          ]}
        />
      </div>
      <ul className="-mx-1 flex snap-x gap-4 overflow-x-auto px-1 pb-3 lg:grid lg:grid-cols-5 lg:overflow-visible" aria-label="Phone screens">
        {SCREENS.map((s) => (
          <li key={s.id} className="w-[200px] shrink-0 snap-start lg:w-auto">
            <Phone src={shot(theme, s.id)} alt={`${s.title} screen on a phone, ${theme} theme`} />
            <div className="mt-3 flex items-start justify-between gap-2">
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{s.title}</span>
                <span className="block text-xs text-mute">{s.note}</span>
              </span>
              <DownloadLinks files={[{ label: 'PNG', href: shot(theme, s.id) }]} />
            </div>
          </li>
        ))}
      </ul>
    </Section>
  )
}
