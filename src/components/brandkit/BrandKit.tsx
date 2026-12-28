import { useEffect, useRef, useState } from 'react'
import { ArrowDown, Download } from 'lucide-react'
import { clsx } from 'clsx'
import { toast } from 'sonner'
import { BRAND } from '@/brand'
import { BRAND_COLORS, INDIGO_SCALE, UI_COLORS, contrast, hexToRgb, readableOn, rgbText } from '@/brand/palette'
import { useSettings } from '@/trading/settings'
import { Badge, Panel } from '../ui'
import { Reveal } from '../motion'
import { AvatarsSection, ImagerySection, MotionSection, PartnershipsSection } from './BrandLibrary'
import { DesktopSection } from './BrandDesktop'
import { MobileSection } from './BrandMobile'
import { CopyButton, Section, SubHead, Tile, ValueRow, copyText } from './parts'

const SECTIONS = [
  { id: 'overview', label: 'Overview' },
  { id: 'logo', label: 'Logo' },
  { id: 'colour', label: 'Colour' },
  { id: 'type', label: 'Typography' },
  { id: 'imagery', label: 'Imagery' },
  { id: 'motion', label: 'Motion' },
  { id: 'avatars', label: 'Avatars' },
  { id: 'partners', label: 'Partnerships' },
  { id: 'mobile', label: 'Mobile' },
  { id: 'desktop', label: 'Desktop' },
] as const

const L = (n: string) => `/brand/logo/${n}.svg`
const P = (n: string) => `/brand/png/${n}.png`
const files = (svg: string, png?: string) => [{ label: 'SVG', href: L(svg) }, ...(png ? [{ label: 'PNG', href: P(png) }] : [])]

export function BrandKitPage() {
  const { animate } = useSettings()
  const [active, setActive] = useState<string>('overview')
  const tabsRef = useRef<HTMLUListElement>(null)

  // On a phone the tab row scrolls sideways: keep the current tab in view.
  useEffect(() => {
    const row = tabsRef.current
    const tab = row?.querySelector<HTMLElement>('[aria-current=true]')
    if (!row || !tab) return
    const shift = tab.getBoundingClientRect().left - row.getBoundingClientRect().left - (row.clientWidth - tab.clientWidth) / 2
    row.scrollTo({ left: row.scrollLeft + shift, behavior: animate ? 'smooth' : 'auto' })
  }, [active, animate])

  // Highlights the tab of the last section whose top has passed 30% of the window. Read from the layout on every frame of a scroll,
  // so a jump across many sections lands on the right tab (an IntersectionObserver reports them in no useful order).
  useEffect(() => {
    let raf = 0
    const update = () => {
      raf = 0
      const line = window.innerHeight * 0.3
      let current: string = SECTIONS[0].id
      for (const s of SECTIONS) {
        const el = document.getElementById(`bk-${s.id}`)
        if (el && el.getBoundingClientRect().top <= line) current = s.id
      }
      setActive(current)
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    return () => {
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  const go = (id: string) => document.getElementById(`bk-${id}`)?.scrollIntoView({ behavior: animate ? 'smooth' : 'auto', block: 'start' })

  return (
    <div className="mx-auto w-full max-w-[1240px] pb-10">
      <Hero onLogo={() => go('logo')} animate={animate} />

      <nav aria-label="Brand kit sections" className="sticky top-[calc(var(--header-h)+env(safe-area-inset-top))] z-30 -mx-3 mt-4 bg-white/40 px-3 py-2 backdrop-blur-xl dark:bg-black/30 sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <ul ref={tabsRef} className="thin-scroll flex gap-1.5 overflow-x-auto">
          {SECTIONS.map((s) => (
            <li key={s.id} className="shrink-0">
              <button
                type="button"
                onClick={() => go(s.id)}
                aria-current={active === s.id ? 'true' : undefined}
                className={clsx('press min-h-[40px] rounded-full px-4 text-sm font-semibold', active === s.id ? 'bg-accent text-accent-ink' : 'bg-panel text-mute shadow-card hover:text-ink')}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <div className="mt-10 space-y-20">
        <Reveal>
          <OverviewSection />
        </Reveal>
        <LogoSection />
        <ColourSection />
        <TypeSection />
        <ImagerySection />
        <MotionSection />
        <AvatarsSection />
        <PartnershipsSection />
        <MobileSection />
        <DesktopSection />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- hero
function Hero({ onLogo, animate }: { onLogo: () => void; animate: boolean }) {
  return (
    <header className="relative overflow-hidden rounded-[32px] bg-tactora-deep text-white shadow-hard">
      <div className="relative grid items-center gap-8 px-6 py-12 sm:px-10 md:grid-cols-[1.1fr_1fr] md:py-16">
        <div>
          <h1 className="text-5xl font-semibold tracking-tight md:text-6xl">Brand guidelines</h1>
          <p className="mt-4 max-w-md text-base text-white/70">The Tactora logo, colours, type, images and motion in one place. Every file here is the one the product uses, so what you download matches what you see.</p>
          <div className="mt-7 flex flex-wrap gap-3">
            <a href="/brand/tactora-brand-kit.zip" download className="press inline-flex min-h-[48px] items-center gap-2 rounded-full bg-white px-5 text-sm font-semibold text-tactora-ink hover:bg-white/90">
              <Download className="h-4 w-4" aria-hidden="true" />
              Download brand assets
            </a>
            <button type="button" onClick={onLogo} className="press inline-flex min-h-[48px] items-center gap-2 rounded-full bg-white/10 px-5 text-sm font-semibold text-white hover:bg-white/15">
              <ArrowDown className="h-4 w-4" aria-hidden="true" />
              Logo files
            </button>
          </div>
        </div>
        <div className="grid place-items-center">
          <img
            src={animate ? '/brand/motion/tactora-motion-5s-intro-dark.svg' : '/brand/motion/tactora-motion-5s-intro-dark-poster.png'}
            alt="The Tactora logo assembling"
            width={640}
            height={297}
            className="h-auto w-full max-w-[520px] select-none"
            draggable={false}
          />
        </div>
      </div>
    </header>
  )
}

// ---------------------------------------------------------------- overview
const PRINCIPLES = [
  { title: 'Your keys, always', body: 'Tactora is non-custodial. Your wallet signs every transaction, and nothing here asks you to trust us with funds.' },
  { title: 'Plain words in, a plan out', body: 'The agent turns a sentence into a plan, reads it back, and waits for your yes. Nothing is sent before that.' },
  { title: 'Real numbers only', body: 'Prices, fees and balances come from live data. Where something is not live or not audited, we say so.' },
  { title: 'Calm by default', body: 'Soft glass, quiet colour, one near-black action per screen. The market is loud enough.' },
]

function OverviewSection() {
  return (
    <Section id="overview" title="Overview" intro="Who we are and how the brand speaks.">
      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <Panel className="p-6 sm:p-8">
          <p className="text-2xl font-semibold leading-snug tracking-tight sm:text-[1.7rem]">{BRAND.name} is a non-custodial trading terminal on Arc.</p>
          <p className="mt-4 max-w-xl text-base text-mute">
            Describe a strategy to an AI agent, or set limit, stop-loss, take-profit, trailing, OCO and DCA orders yourself. Review the plan, then approve every transaction in your own wallet.
          </p>
          <dl className="mt-6 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
            {[
              ['Name', BRAND.name],
              ['Tagline', BRAND.tagline],
              ['Site', BRAND.url.replace('https://', '')],
              ['Network', 'Arc, with USDC as the gas token'],
            ].map(([k, v]) => (
              <div key={k} className="flex gap-3 border-t border-line pt-3">
                <dt className="w-16 shrink-0 text-mute">{k}</dt>
                <dd className="min-w-0 font-medium">{v}</dd>
              </div>
            ))}
          </dl>
        </Panel>
        <Panel className="p-6 sm:p-8">
          <h3 className="text-lg font-semibold">The product family</h3>
          <ul className="mt-4 divide-y divide-line text-sm">
            {[
              ['Terminal', 'Market swaps and conditional orders.', null],
              ['Agent', 'Plain words to a plan you approve.', null],
              ['Bridge', 'USDC to and from Arc with CCTP.', null],
              ['Liquidity Hub', 'Provide liquidity and earn from it.', 'Coming soon'],
            ].map(([name, body, tag]) => (
              <li key={name} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <span>
                  <span className="block font-semibold">{name}</span>
                  <span className="block text-mute">{body}</span>
                </span>
                {tag && <Badge tone="accent">{tag}</Badge>}
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {PRINCIPLES.map((p) => (
          <Panel key={p.title} className="p-5">
            <h3 className="text-base font-semibold">{p.title}</h3>
            <p className="mt-2 text-sm text-mute">{p.body}</p>
          </Panel>
        ))}
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <Panel className="p-6">
          <h3 className="text-lg font-semibold">How we write</h3>
          <ul className="mt-3 space-y-2 text-sm">
            {['Short sentences. Say what will happen and what it costs.', 'Name the thing: "Limit buy", not "an advanced instrument".', 'Show the number with its unit, in tabular figures.', 'Say what is not done: "Not audited", "Coming soon".'].map((t) => (
              <li key={t} className="flex gap-2">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-up" aria-hidden="true" />
                {t}
              </li>
            ))}
          </ul>
        </Panel>
        <Panel className="p-6">
          <h3 className="text-lg font-semibold">What we avoid</h3>
          <ul className="mt-3 space-y-2 text-sm">
            {['Hype and promises: no "guaranteed", no "10x".', 'Figures we cannot show live: users, volume, returns.', 'Emoji and long dashes in product copy.', 'Implying a partner or an audit that does not exist.'].map((t) => (
              <li key={t} className="flex gap-2">
                <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-down" aria-hidden="true" />
                {t}
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </Section>
  )
}

// ---------------------------------------------------------------- logo
function LogoSection() {
  return (
    <Section id="logo" title="Logo" intro="A slanted T built from three blades: a bar, a stem and a shard. The wordmark is drawn to match, with round letters and one stroke weight.">
      <SubHead note="Use the colour version wherever the background allows. It sits on white, mist or the deep field.">Primary</SubHead>
      <div className="grid gap-4 md:grid-cols-2">
        <Tile title="Primary, light" sub="Colour mark, ink wordmark" src={L('tactora-logo')} files={files('tactora-logo', 'tactora-logo')} bg="light" imgClass="max-h-20" minH="min-h-[200px]" />
        <Tile title="Primary, dark" sub="Colour mark, white wordmark" src={L('tactora-logo-dark')} files={files('tactora-logo-dark', 'tactora-logo-dark')} bg="dark" imgClass="max-h-20" minH="min-h-[200px]" />
      </div>

      <SubHead note="When colour is not possible: one ink, one fill. The fold in the stem merges into it.">One colour</SubHead>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile title="Black" src={L('tactora-logo-black')} files={files('tactora-logo-black', 'tactora-logo-black')} bg="light" imgClass="max-h-12" />
        <Tile title="White" src={L('tactora-logo-white')} files={files('tactora-logo-white', 'tactora-logo-white')} bg="ink" imgClass="max-h-12" />
        <Tile title="White on indigo" src={L('tactora-logo-white')} files={files('tactora-logo-white', 'tactora-logo-white')} bg="indigo" imgClass="max-h-12" />
        <Tile title="Indigo" src={L('tactora-logo-brand')} files={files('tactora-logo-brand', 'tactora-logo-brand')} bg="mist" imgClass="max-h-12" />
      </div>

      <SubHead note="For square and narrow spaces. Use the colour version on a light field and the white one on indigo.">Stacked</SubHead>
      <div className="grid gap-4 sm:grid-cols-2">
        <Tile title="Stacked" sub="Colour mark, ink wordmark" src={L('tactora-logo-stacked')} files={files('tactora-logo-stacked', 'tactora-logo-stacked')} bg="light" imgClass="max-h-40" minH="min-h-[240px]" />
        <Tile title="Stacked, white on indigo" src={L('tactora-logo-stacked-white')} files={files('tactora-logo-stacked-white', 'tactora-logo-stacked-white')} bg="indigo" imgClass="max-h-40" minH="min-h-[240px]" />
      </div>

      <SubHead note="The symbol works alone as an icon, avatar or watermark. The wordmark works alone where the symbol already appears.">Symbol and wordmark</SubHead>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Tile title="Symbol" src={L('tactora-symbol')} files={files('tactora-symbol', 'tactora-symbol')} bg="light" imgClass="max-h-24" />
        <Tile title="Symbol, white" src={L('tactora-symbol-white')} files={files('tactora-symbol-white', 'tactora-symbol-white')} bg="dark" imgClass="max-h-24" />
        <Tile title="Symbol, black" src={L('tactora-symbol-black')} files={files('tactora-symbol-black', 'tactora-symbol-black')} bg="mist" imgClass="max-h-24" />
        <Tile title="Symbol, indigo" src={L('tactora-symbol-brand')} files={files('tactora-symbol-brand')} bg="light" imgClass="max-h-24" />
        <Tile title="Wordmark" src={L('tactora-wordmark')} files={files('tactora-wordmark', 'tactora-wordmark')} bg="light" imgClass="max-h-10" />
        <Tile title="Wordmark, white" src={L('tactora-wordmark-white')} files={files('tactora-wordmark-white', 'tactora-wordmark-white')} bg="dark" imgClass="max-h-10" />
        <Tile title="Wordmark, indigo" src={L('tactora-wordmark-brand')} files={files('tactora-wordmark-brand')} bg="mist" imgClass="max-h-10" />
        <Tile title="App icon" sub="1024 px, rounded" src={L('tactora-app-icon')} files={[...files('tactora-app-icon'), { label: 'PNG', href: P('tactora-app-icon-1024') }]} bg="mist" imgClass="max-h-24" />
      </div>

      <ClearSpace />
      <Misuse />
    </Section>
  )
}

function ClearSpace() {
  // The lockup is 238 units tall and its capital T is 140, so the T is 0.588 of the lockup height: that is the clear space "x".
  // --h is the lockup height: 48 px on a phone, 84 px from sm up.
  const x = 'calc(var(--h) * 0.588)'
  return (
    <>
      <SubHead note="Keep a margin of x on every side, where x is the height of the capital T. Nothing else enters it.">Clear space and size</SubHead>
      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <Panel className="grid place-items-center overflow-x-auto p-6 sm:p-8">
          <div className="relative border border-dashed border-tactora-indigo/60 [--h:48px] sm:[--h:84px]" style={{ padding: x }} role="img" aria-label="The lockup with a margin of x on every side">
            {(['left-0 top-0', 'right-0 top-0', 'left-0 bottom-0', 'right-0 bottom-0'] as const).map((pos) => (
              <span key={pos} aria-hidden="true" className={clsx('absolute grid place-items-center bg-tactora-indigo/15 text-xs font-semibold text-tactora-indigo dark:text-brand', pos)} style={{ width: x, height: x }}>
                x
              </span>
            ))}
            <img src={L('tactora-logo')} alt="" style={{ height: 'var(--h)', width: 'auto', maxWidth: 'none' }} draggable={false} className="relative block dark:hidden" />
            <img src={L('tactora-logo-dark')} alt="" style={{ height: 'var(--h)', width: 'auto', maxWidth: 'none' }} draggable={false} className="relative hidden dark:block" />
          </div>
        </Panel>
        <Panel className="p-6">
          <h3 className="text-base font-semibold">Smallest sizes</h3>
          <p className="mt-1 text-sm text-mute">Tested down to 16 px. Below these the fold and the gaps close up.</p>
          <div className="mt-5 flex items-end gap-6">
            {[16, 24, 32, 48].map((s) => (
              <div key={s} className="text-center">
                <img src={L('tactora-symbol')} alt="" height={s} style={{ height: s, width: 'auto' }} draggable={false} className="mx-auto block" />
                <span className="num mt-2 block text-xs text-mute">{s} px</span>
              </div>
            ))}
          </div>
          <dl className="mt-6 divide-y divide-line text-sm">
            <div className="flex justify-between py-2.5">
              <dt className="text-mute">Symbol alone</dt>
              <dd className="font-medium">16 px tall</dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-mute">Lockup, screen</dt>
              <dd className="font-medium">24 px tall</dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-mute">Lockup, print</dt>
              <dd className="font-medium">12 mm tall</dd>
            </div>
          </dl>
        </Panel>
      </div>
    </>
  )
}

function Misuse() {
  const bad = [
    { title: 'Do not stretch', style: { transform: 'scaleX(1.45)' } },
    { title: 'Do not rotate', style: { transform: 'rotate(-14deg)' } },
    { title: 'Do not recolour', style: { filter: 'hue-rotate(150deg) saturate(1.6)' } },
    { title: 'Do not add effects', style: { filter: 'drop-shadow(6px 8px 0 rgba(0,0,0,.35))' } },
  ]
  return (
    <>
      <SubHead>Please do not</SubHead>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {bad.map((b) => (
          <figure key={b.title} className="overflow-hidden rounded-[22px] bg-panel shadow-card">
            <div className="grid min-h-[130px] place-items-center overflow-hidden bg-white px-4 py-8">
              <img src={L('tactora-logo')} alt="" height={36} style={{ height: 36, width: 'auto', ...b.style }} draggable={false} />
            </div>
            <figcaption className="px-4 py-3 text-sm font-semibold text-down">{b.title}</figcaption>
          </figure>
        ))}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- colour
function ColourSection() {
  return (
    <Section id="colour" title="Colour" intro="One hue. Indigo carries the brand, a cool light blue sits beside it on dark, and the rest is deep field, ink and mist. Click the copy button beside any value.">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {BRAND_COLORS.map((c) => {
          const on = readableOn(c.hex)
          const white = contrast(c.hex, '#FFFFFF')
          return (
            <Panel key={c.name} className="overflow-hidden">
              <div className="flex h-32 flex-col justify-between p-4" style={{ background: c.hex, color: on }}>
                <span className="text-lg font-semibold">{c.name}</span>
                <span className="num text-xs opacity-80">{white.toFixed(1)}:1 with white text</span>
              </div>
              <div className="px-4 pb-2 pt-3">
                <p className="mb-1 min-h-[3.2rem] text-xs text-mute">{c.role}</p>
                <ValueRow label="HEX" value={c.hex} />
                <ValueRow label="RGB" value={rgbText(c.hex)} copy={`rgb(${hexToRgb(c.hex).join(', ')})`} />
                <ValueRow label="Tailwind" value={c.token} copy={`bg-${c.token}`} />
              </div>
            </Panel>
          )
        })}
      </div>

      <SubHead note="Tints and shades of the brand colour for borders, hover states and quiet fills. 500 is the brand colour. Click a step to copy it; in Tailwind it is bg-tactora-indigo-300 and so on.">Indigo scale</SubHead>
      <IndigoScale />

      <SubHead note="What the app itself paints with, in both themes. These are CSS variables, so a class follows the theme on its own.">Interface colours</SubHead>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {UI_COLORS.map((c) => (
          <Panel key={c.name} className="p-4">
            <div className="flex items-center gap-3">
              <span className="flex h-11 w-20 shrink-0 overflow-hidden rounded-xl border border-line" aria-hidden="true">
                <span className="flex-1" style={{ background: c.light }} />
                <span className="flex-1" style={{ background: c.dark }} />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold">{c.name}</span>
                <span className="block truncate text-xs text-mute">{c.role}</span>
              </span>
            </div>
            <div className="mt-2">
              <ValueRow label="Light" value={c.light} />
              <ValueRow label="Dark" value={c.dark} />
              <ValueRow label="Class" value={c.cls} />
            </div>
          </Panel>
        ))}
      </div>
    </Section>
  )
}

function IndigoScale() {
  const copy = async (hex: string) => {
    const ok = await copyText(hex)
    if (ok) toast.success(`Copied ${hex}`, { duration: 1600 })
    else toast.error('Copy is blocked in this browser')
  }
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-11">
      {INDIGO_SCALE.map((s) => (
        <li key={s.step}>
          <button
            type="button"
            onClick={() => void copy(s.hex)}
            aria-label={`Copy indigo ${s.step}, ${s.hex}`}
            className={clsx('press flex h-24 w-full flex-col justify-between rounded-2xl p-3 text-left shadow-card', s.step === 500 && 'ring-2 ring-ink ring-offset-2 ring-offset-canvas')}
            style={{ background: s.hex, color: readableOn(s.hex) }}
          >
            <span className="num text-sm font-semibold">{s.step}</span>
            <span className="num text-[11px] opacity-80">{s.hex}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}

// ---------------------------------------------------------------- typography
const WEIGHTS = [
  { w: 400, name: 'Regular', use: 'Body text, big numbers' },
  { w: 500, name: 'Medium', use: 'Labels, table text' },
  { w: 600, name: 'Semibold', use: 'Headings, buttons' },
  { w: 700, name: 'Bold', use: 'Emphasis' },
  { w: 800, name: 'Extra bold', use: 'Rare, display only' },
]

const SCALE = [
  { name: 'Display', px: 64, lh: 1.05, w: 600, track: -0.02, sample: 'Trade on Arc' },
  { name: 'Heading 1', px: 40, lh: 1.1, w: 600, track: -0.02, sample: 'Orders that wait for you' },
  { name: 'Heading 2', px: 28, lh: 1.2, w: 600, track: -0.015, sample: 'Set a stop loss in one sentence' },
  { name: 'Heading 3', px: 18, lh: 1.3, w: 600, track: -0.01, sample: 'Review the plan before you sign' },
  { name: 'Body', px: 16, lh: 1.5, w: 400, track: 0, sample: 'Describe it, review it, approve it in your wallet.' },
  { name: 'Small', px: 14, lh: 1.45, w: 400, track: 0, sample: 'Fees are shown before the wallet asks.' },
  { name: 'Caption', px: 12, lh: 1.4, w: 500, track: 0, sample: 'Prices update every few seconds.' },
]

const TYPE_ON = [
  { name: 'Ink', hex: '#18171A', on: '#FFFFFF', use: 'Headings and body on light surfaces' },
  { name: 'Indigo', hex: '#5131FA', on: '#FFFFFF', use: 'Links and selected text on light surfaces' },
  { name: 'Periwinkle', hex: '#7FA0FA', on: '#0A0A29', use: 'Links and accents on the deep field' },
]

function TypeColours() {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {TYPE_ON.map((t) => (
        <Panel key={t.name} className="overflow-hidden">
          <div className="px-4 py-5" style={{ background: t.on, color: t.hex }}>
            <p className="text-2xl font-semibold tracking-tight">{t.name}</p>
            <p className="mt-1 text-sm">Review the plan, then sign.</p>
          </div>
          <div className="px-4 py-3">
            <p className="text-xs text-mute">{t.use}</p>
            <p className="num mt-1 text-xs">
              {t.hex} on {t.on}, {contrast(t.hex, t.on).toFixed(1)}:1
            </p>
          </div>
        </Panel>
      ))}
    </div>
  )
}

function TypeSection() {
  return (
    <Section id="type" title="Typography" intro="Geist for everything you read, Geist Mono for code. Numbers always use tabular figures so columns line up.">
      <div className="grid gap-4 lg:grid-cols-[1fr_1.2fr]">
        <Panel className="flex flex-col justify-between overflow-hidden p-6 sm:p-8">
          <div>
            <p className="text-[9rem] font-semibold leading-none tracking-tight text-tactora-indigo dark:text-brand sm:text-[11rem]" aria-hidden="true">
              Aa
            </p>
            <h3 className="mt-2 text-3xl font-semibold tracking-tight">Geist</h3>
            <p className="mt-1 text-sm text-mute">Open source, SIL Open Font License. Loaded from Google Fonts, weights 400 to 800.</p>
          </div>
          <div className="mt-6 flex flex-wrap gap-2">
            <a href="https://fonts.google.com/specimen/Geist" target="_blank" rel="noopener noreferrer" className="press inline-flex h-9 items-center rounded-full bg-raised px-4 text-xs font-semibold hover:bg-control/50">
              Geist on Google Fonts
            </a>
            <a href="https://fonts.google.com/specimen/Geist+Mono" target="_blank" rel="noopener noreferrer" className="press inline-flex h-9 items-center rounded-full bg-raised px-4 text-xs font-semibold hover:bg-control/50">
              Geist Mono
            </a>
          </div>
        </Panel>
        <Panel className="p-6 sm:p-8">
          <p className="break-words text-2xl font-medium leading-relaxed tracking-tight sm:text-3xl">ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz</p>
          <p className="num mt-4 break-words text-2xl font-medium tracking-tight sm:text-3xl">0123456789 $ % + − = ( ) , . : /</p>
          <div className="mt-6 grid gap-x-10 sm:grid-cols-2">
            <div>
              <h4 className="text-sm font-semibold">Tabular figures</h4>
              <p className="mt-1 text-xs text-mute">Every digit has the same width, so a column of prices stays aligned.</p>
              <table className="num mt-3 w-full text-right text-lg">
                <tbody>
                  {['2,418.35', '1,111.11', '10.00', '0,000.00'].map((n) => (
                    <tr key={n} className="border-t border-line first:border-t-0">
                      <td className="py-1.5">{n}</td>
                      <td className="py-1.5 pl-4 text-sm text-mute">USDC</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-6 sm:mt-0">
              <h4 className="text-sm font-semibold">Geist Mono</h4>
              <p className="mt-1 text-xs text-mute">Code, hashes and API examples in the docs.</p>
              <pre className="mt-3 overflow-x-auto rounded-2xl bg-raised p-3 font-mono text-[13px] leading-6">
                <code>{`order = {\n  side: "buy",\n  type: "limit",\n  spend: "100 USDC",\n}`}</code>
              </pre>
            </div>
          </div>
        </Panel>
      </div>

      <SubHead note="Five weights. Headings are semibold with slightly tight tracking. Big prices are regular.">Weights</SubHead>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {WEIGHTS.map((w) => (
          <Panel key={w.w} className="p-4">
            <p className="text-3xl tracking-tight" style={{ fontWeight: w.w }}>
              Aa
            </p>
            <p className="mt-2 text-sm font-semibold">
              {w.name} <span className="num font-normal text-mute">{w.w}</span>
            </p>
            <p className="mt-0.5 text-xs text-mute">{w.use}</p>
          </Panel>
        ))}
      </div>

      <SubHead note="Text is ink on light and near-white on dark. Indigo is for links and selected text, never for body copy. Contrast is measured against the surface it sits on.">Type colours</SubHead>
      <TypeColours />

      <SubHead note="Sizes in pixels at the default interface size. The app scales them with Settings.">Hierarchy</SubHead>
      <Panel className="divide-y divide-line">
        {SCALE.map((s) => (
          <div key={s.name} className="grid items-baseline gap-x-6 gap-y-1 px-5 py-4 md:grid-cols-[150px_1fr_240px]">
            <span className="text-sm font-semibold">{s.name}</span>
            <span className="min-w-0 break-words" style={{ fontSize: s.px, lineHeight: s.lh, fontWeight: s.w, letterSpacing: `${s.track}em` }}>
              {s.sample}
            </span>
            <span className="num text-xs text-mute md:text-right">
              {s.px} px, line {s.lh}, weight {s.w}
              {s.track ? `, tracking ${s.track * 100}%` : ''}
            </span>
          </div>
        ))}
      </Panel>
      <p className="mt-3 flex items-center gap-2 text-sm text-mute">
        <CopyButton value="font-family: 'Geist', system-ui, sans-serif;" label="the font stack" />
        <code className="font-mono text-[13px]">font-family: &apos;Geist&apos;, system-ui, sans-serif;</code>
      </p>
    </Section>
  )
}
