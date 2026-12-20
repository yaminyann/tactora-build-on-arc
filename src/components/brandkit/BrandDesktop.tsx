import { useState } from 'react'
import { Notice, Segmented } from '../ui'
import { DownloadLinks, Section } from './parts'

/**
 * Real screenshots of the app on a desktop screen, taken by scripts/brand/capture-desktop.ts (no wallet connected, live prices)
 * and framed here with CSS. Nothing is mocked up: if the app changes, retake the screens and the showcase images.
 */
const SCREENS = [
  { id: 'home', title: 'Home', note: 'The landing page with the agent prompt, on Arc Testnet.' },
  { id: 'markets', title: 'Markets', note: 'Every token with a real pool on Arc, on Arc Testnet.' },
  { id: 'trade', title: 'Trade', note: 'Chart, order form and the price tape, on Arc Mainnet.' },
  { id: 'agent', title: 'Agent', note: 'Plain words in, a plan you approve out, on Arc Testnet.' },
] as const

type Theme = 'light' | 'dark'
const shot = (theme: Theme, id: string) => `/brand/desktop/screens/${theme}-${id}.png`
const showcase = (theme: Theme) => `/brand/desktop/tactora-desktop-showcase-${theme}.png`

export function DesktopSection() {
  const [theme, setTheme] = useState<Theme>('light')
  return (
    <Section id="desktop" title="Desktop" intro="The app on a wide screen: one slim header, full-width pages on the soft wash, and a live price tape along the bottom of Markets and Trade. These are real screenshots, not drawings.">
      <Notice tone="info" title="What these are">
        Taken from the running app with no wallet connected, at 1440 by 900 and one and a half times the pixels. Trade is on Arc Mainnet because that is where the chart has real pools; the order contract is not set up on Mainnet yet, and the page says so. The other screens are on Arc Testnet, where test tokens have no value. Prices were live when the screens were taken.
      </Notice>

      <div className="mt-5 overflow-hidden rounded-[22px] bg-panel shadow-card">
        <img src={showcase(theme)} alt={`Two browser windows showing the Tactora Trade and Markets screens, ${theme} theme`} width={2400} height={1350} loading="lazy" decoding="async" draggable={false} className="block h-auto w-full select-none" />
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
      <ul className="grid gap-5 md:grid-cols-2" aria-label="Desktop screens">
        {SCREENS.map((s) => (
          <li key={s.id} className="min-w-0">
            <div className="overflow-hidden rounded-2xl bg-panel shadow-card ring-1 ring-black/5 dark:ring-white/10">
              <img src={shot(theme, s.id)} alt={`${s.title} screen on a desktop, ${theme} theme`} width={2160} height={1350} loading="lazy" decoding="async" draggable={false} className="block aspect-[1440/900] h-auto w-full select-none object-cover" />
            </div>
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
