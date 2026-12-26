import { clsx } from 'clsx'
import assetList from '@/brand/assets.json'
import filmList from '@/brand/videos.json'
import { useSettings } from '@/trading/settings'
import { Badge, Panel } from '../ui'
import { BrandVideo, type FilmId } from '../BrandVideo'
import { CopyButton, DownloadLinks, Section, SubHead, TILE_BG, type TileBg } from './parts'

interface Asset {
  id: string
  kind: 'motion' | 'image' | 'avatar' | 'partner'
  name: string
  note: string
  file: string
  w: number
  h: number
  seconds?: number
}
const ASSETS = assetList as Asset[]
const of = (kind: Asset['kind']) => ASSETS.filter((a) => a.kind === kind)
const url = (p: string) => `/brand/${p}`

interface Film {
  id: FilmId
  name: string
  note: string
  w: number
  h: number
  seconds: number
  surface: 'dark' | 'light'
  file: string
  bytes: { webm: number; mp4: number; poster: number }
}
const FILMS = filmList as Film[]
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`)

// ---------------------------------------------------------------- imagery
export function ImagerySection() {
  return (
    <Section id="imagery" title="Imagery" intro="Still images for hero banners, wallpapers and link share cards. They are numbered so a design file can say 'use 003'. Each has a vector source and a PNG.">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {of('image').map((a) => (
          <figure key={a.id} className="flex flex-col overflow-hidden rounded-[22px] bg-panel shadow-card">
            <div className="bg-tactora-deep">
              <img src={url(`${a.file}.png`)} alt={a.name} width={a.w} height={a.h} loading="lazy" decoding="async" draggable={false} className="block h-auto w-full select-none" />
            </div>
            <figcaption className="flex flex-1 flex-col gap-3 px-4 py-4">
              <span>
                <span className="flex items-center gap-2 text-sm font-semibold">
                  <span className="num rounded-full bg-raised px-2 py-0.5 text-xs text-mute">{a.id}</span>
                  {a.name}
                </span>
                <span className="mt-1.5 block text-sm text-mute">{a.note}</span>
              </span>
              <span className="mt-auto flex flex-wrap items-center justify-between gap-2">
                <span className="num text-xs text-mute">
                  {a.w} x {a.h}
                </span>
                <DownloadLinks files={[{ label: 'SVG', href: url(`${a.file}.svg`) }, { label: 'PNG', href: url(`${a.file}.png`) }]} />
              </span>
            </figcaption>
          </figure>
        ))}
      </div>
    </Section>
  )
}

// ---------------------------------------------------------------- motion
const bgFor = (a: Asset): TileBg => (a.file.endsWith('light') ? 'light' : 'dark')

export function MotionSection() {
  const { animate } = useSettings()
  const sample = of('motion').find((a) => a.seconds === 2)
  const snippet = `<img src="${'https://tactora.xyz'}/brand/${sample?.file ?? 'motion/tactora-motion-2s-assemble'}.svg" width="240" alt="Tactora">`
  return (
    <Section id="motion" title="Motion" intro="Two kinds of motion. Short loops of the three blades, two to five seconds, are small animated SVG files that stay sharp at any size and drop into any image tag. Four films are real video, WebM and MP4 with a still poster, for hero backgrounds and openers.">
      <div className="grid gap-4 sm:grid-cols-2">
        {of('motion').map((a) => {
          const bg = bgFor(a)
          const wide = a.w > 1000
          return (
            <figure key={a.id} className="flex flex-col overflow-hidden rounded-[22px] bg-panel shadow-card">
              <div className={clsx('relative grid min-h-[220px] flex-1 place-items-center px-6 py-6', TILE_BG[bg])}>
                <img
                  src={url(animate ? `${a.file}.svg` : `${a.file}-poster.png`)}
                  alt={`${a.name}, animated Tactora logo`}
                  width={a.w}
                  height={a.h}
                  loading="lazy"
                  decoding="async"
                  draggable={false}
                  className={clsx('h-auto select-none', wide ? 'w-full' : 'w-3/4 max-w-[260px]')}
                />
                <span className="num absolute left-4 top-4 rounded-full bg-white/90 px-2.5 py-1 text-xs font-semibold text-tactora-ink">{a.seconds} s</span>
              </div>
              <figcaption className="flex flex-col gap-3 px-4 py-4">
                <span>
                  <span className="block text-sm font-semibold">{a.name}</span>
                  <span className="mt-1 block text-sm text-mute">{a.note}</span>
                </span>
                <DownloadLinks files={[{ label: 'Animated SVG', href: url(`${a.file}.svg`) }, { label: 'Still PNG', href: url(`${a.file}-poster.png`) }]} />
              </figcaption>
            </figure>
          )
        })}
      </div>

      <SubHead note="Each clip loops and is built from the same blocks: a blade slide-in, a shine, a wordmark slide. They stand still for anyone who asks their device for less motion.">Use a clip</SubHead>
      <Panel className="p-5">
        <div className="flex items-start gap-2">
          <pre className="min-w-0 flex-1 overflow-x-auto rounded-2xl bg-raised p-3 font-mono text-[13px] leading-6">
            <code>{snippet}</code>
          </pre>
          <CopyButton value={snippet} label="the embed code" className="mt-1" />
        </div>
      </Panel>

      <FilmsBlock />
    </Section>
  )
}

// Brand films: silent video loops, drawn frame by frame from the logo geometry (scripts/brand/video).
function FilmsBlock() {
  const hero = FILMS.find((f) => f.id === 'hero-loop')
  const snippet = hero
    ? `<video autoplay muted loop playsinline poster="https://tactora.xyz/brand/${hero.file}-poster.webp">\n  <source src="https://tactora.xyz/brand/${hero.file}.mp4" type="video/mp4">\n  <source src="https://tactora.xyz/brand/${hero.file}.webm" type="video/webm">\n</video>`
    : ''
  return (
    <>
      <SubHead note="Video, silent, loops, light enough for a hero. Each file has a WebM, an MP4 for Safari and older phones, and a still poster that shows while it loads and for anyone who asks for less motion.">Films</SubHead>
      <div className="grid gap-4 sm:grid-cols-2">
        {FILMS.map((f) => (
          <figure key={f.id} className={clsx('flex flex-col overflow-hidden rounded-[22px] bg-panel shadow-card', f.id === 'hero-loop' && 'sm:col-span-2')}>
            <div className={clsx('relative overflow-hidden', f.surface === 'light' ? TILE_BG.light : 'bg-tactora-deep')} style={{ aspectRatio: `${f.w} / ${f.h}` }}>
              <BrandVideo id={f.id} className="absolute inset-0 h-full w-full object-cover" />
              <span className="num absolute left-4 top-4 rounded-full bg-white/90 px-2.5 py-1 text-xs font-semibold text-tactora-ink">{f.seconds} s</span>
            </div>
            <figcaption className="flex flex-col gap-3 px-4 py-4">
              <span>
                <span className="block text-sm font-semibold">{f.name}</span>
                <span className="mt-1 block text-sm text-mute">{f.note}</span>
              </span>
              <span className="flex flex-wrap items-center justify-between gap-2">
                <span className="num text-xs text-mute">
                  {f.w} x {f.h}
                </span>
                <DownloadLinks
                  files={[
                    { label: `WebM ${size(f.bytes.webm)}`, href: url(`${f.file}.webm`) },
                    { label: `MP4 ${size(f.bytes.mp4)}`, href: url(`${f.file}.mp4`) },
                    { label: 'Poster', href: url(`${f.file}-poster.webp`) },
                  ]}
                />
              </span>
            </figcaption>
          </figure>
        ))}
        <Panel className="p-5">
          <p className="text-sm font-semibold">Put a film on a page</p>
          <p className="mt-1 text-sm text-mute">Muted, looping and inline is what lets it start by itself on a phone. Keep it decorative: no sound, and show the poster when motion is reduced.</p>
          <div className="mt-3 flex items-start gap-2">
            <pre className="min-w-0 flex-1 overflow-x-auto rounded-2xl bg-raised p-3 font-mono text-[13px] leading-6">
              <code>{snippet}</code>
            </pre>
            <CopyButton value={snippet} label="the video embed code" className="mt-1" />
          </div>
          <ul className="mt-4 space-y-2 text-sm text-mute">
            <li>
              <span className="font-semibold text-ink">Silent.</span> The files carry no audio track.
            </li>
            <li>
              <span className="font-semibold text-ink">Light.</span> {size(Math.min(...FILMS.map((f) => f.bytes.mp4)))} to {size(Math.max(...FILMS.map((f) => f.bytes.webm)))} a film, so a hero stays under a megabyte.
            </li>
            <li>
              <span className="font-semibold text-ink">Built to loop.</span> The last frame leads back into the first without a jump.
            </li>
            <li>
              <span className="font-semibold text-ink">Paused out of view.</span> On this site a film stops while it is scrolled off screen and stands still on its poster when motion is reduced.
            </li>
          </ul>
        </Panel>
      </div>
    </>
  )
}

// ---------------------------------------------------------------- avatars
export function AvatarsSection() {
  return (
    <Section id="avatars" title="Avatars" intro="Six square avatars for profiles, communities and team accounts. Platforms crop them to a circle: the mark stays inside the safe area.">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
        {of('avatar').map((a) => (
          <figure key={a.id} className="overflow-hidden rounded-[22px] bg-panel shadow-card">
            <img src={url(`${a.file}.png`)} alt={`Avatar ${a.id}, ${a.name}`} width={a.w} height={a.h} loading="lazy" decoding="async" draggable={false} className="block aspect-square w-full select-none" />
            <figcaption className="flex items-center justify-between gap-2 px-3 py-2.5">
              <span className="min-w-0">
                <span className="num block text-xs font-semibold">{a.id}</span>
                <span className="block truncate text-xs text-mute">{a.name}</span>
              </span>
              <a href={url(`${a.file}.png`)} download className="press grid h-8 shrink-0 place-items-center rounded-full bg-raised px-3 text-xs font-semibold hover:bg-control/50" aria-label={`Download avatar ${a.id} as PNG`}>
                PNG
              </a>
            </figcaption>
          </figure>
        ))}
      </div>
      <p className="mt-3 text-sm text-mute">
        Vector versions: <a className="font-semibold text-brand underline-offset-2 hover:underline" href="/brand/tactora-brand-kit.zip">in the brand assets zip</a>, under avatars.
      </p>
    </Section>
  )
}

// ---------------------------------------------------------------- partnerships
const TEMPLATES = [
  { slug: 'arc', title: 'Tactora x Arc' },
  { slug: 'circle', title: 'Tactora x Circle' },
  { slug: 'partner', title: 'Tactora x Partner' },
]

export function PartnershipsSection() {
  const banners = of('partner')
  return (
    <Section id="partners" title="Partnerships" intro="Banner templates for announcements with a partner: 1500 by 500, the size of an X cover and a good fit for link headers.">
      <div className="space-y-4">
        {TEMPLATES.map((t) => {
          const pair = banners.filter((b) => b.file.includes(`-x-${t.slug}-`))
          return (
            <Panel key={t.slug} className="p-4 sm:p-5">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <h3 className="text-lg font-semibold">{t.title}</h3>
                <Badge tone="warn">Template</Badge>
              </div>
              <p className="mb-4 max-w-3xl text-sm text-mute">{pair[0]?.note}</p>
              <div className="grid gap-4 md:grid-cols-2">
                {pair.map((b) => (
                  <figure key={b.id} className="overflow-hidden rounded-2xl border border-line">
                    <img src={url(`${b.file}.png`)} alt={b.name} width={b.w} height={b.h} loading="lazy" decoding="async" draggable={false} className="block h-auto w-full select-none" />
                    <figcaption className="flex items-center justify-between gap-3 bg-panel px-3 py-2.5">
                      <span className="text-sm font-semibold">{b.file.endsWith('dark') ? 'Dark' : 'Light'}</span>
                      <DownloadLinks files={[{ label: 'SVG', href: url(`${b.file}.svg`) }, { label: 'PNG', href: url(`${b.file}.png`) }]} />
                    </figcaption>
                  </figure>
                ))}
              </div>
            </Panel>
          )
        })}
      </div>

      <SubHead>Rules for partner lockups</SubHead>
      <div className="grid gap-4 md:grid-cols-3">
        {[
          ['Both marks at the same optical height', 'Match the height of the Tactora lockup to the cap height of the partner mark, with a cross between them.'],
          ['Their mark, from their kit', 'Arc and Circle are set as plain text in the templates. Replace them with the official marks from their own brand pages.'],
          ['Only with approval', 'Use a partner banner only once the partner has agreed in writing. Never imply an endorsement or an audit that does not exist.'],
        ].map(([title, body]) => (
          <Panel key={title} className="p-5">
            <h4 className="text-base font-semibold">{title}</h4>
            <p className="mt-2 text-sm text-mute">{body}</p>
          </Panel>
        ))}
      </div>
    </Section>
  )
}
