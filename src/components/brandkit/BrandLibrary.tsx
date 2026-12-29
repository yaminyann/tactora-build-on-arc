import { clsx } from 'clsx'
import assetList from '@/brand/assets.json'
import filmList from '@/brand/videos.json'
import { useSettings } from '@/trading/settings'
import { BrandVideo, type FilmId } from '../BrandVideo'
import { DownloadLinks, Section, TILE_BG } from './parts'

interface Asset {
  id: string
  kind: 'motion' | 'image' | 'avatar'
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
const still = (file: string) => [
  { label: 'SVG', href: url(`${file}.svg`) },
  { label: 'PNG', href: url(`${file}.png`) },
]

interface Film {
  id: FilmId
  name: string
  note: string
  w: number
  h: number
  seconds: number
  file: string
  bytes: { webm: number; mp4: number; poster: number }
}
// The film behind the front page. The other films in the download are the same three blades on other fields.
const HERO = (filmList as Film[]).find((f) => f.id === 'hero-loop')
const size = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`)

const card = 'flex flex-col overflow-hidden rounded-[22px] bg-panel shadow-card'

export function ImagesSection() {
  return (
    <Section id="images" title="Images" intro="The link preview card and two avatars. Platforms crop an avatar to a circle: the mark stays inside the safe area.">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {of('image').map((a) => (
          <figure key={a.id} className={clsx(card, 'col-span-2')}>
            <div className="grid flex-1 place-items-center bg-tactora-deep">
              <img src={url(`${a.file}.png`)} alt={a.name} width={a.w} height={a.h} loading="lazy" decoding="async" draggable={false} className="block h-auto w-full select-none" />
            </div>
            <figcaption className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span>
                <span className="block text-sm font-semibold">{a.name}</span>
                <span className="num block text-xs text-mute">
                  {a.w} x {a.h}
                </span>
              </span>
              <DownloadLinks files={still(a.file)} />
            </figcaption>
          </figure>
        ))}
        {of('avatar').map((a) => (
          <figure key={a.id} className={card}>
            <img src={url(`${a.file}.png`)} alt={`${a.name} avatar`} width={a.w} height={a.h} loading="lazy" decoding="async" draggable={false} className="block aspect-square w-full flex-1 select-none object-cover" />
            <figcaption className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span className="block text-sm font-semibold">{a.name} avatar</span>
              <DownloadLinks files={still(a.file)} />
            </figcaption>
          </figure>
        ))}
      </div>
    </Section>
  )
}

export function MotionSection() {
  const { animate } = useSettings()
  return (
    <Section id="motion" title="Motion" intro="A short reveal, a five second intro and the film behind the front page. The clips are animated SVG files for any image tag; the film is WebM and MP4 with a still poster.">
      <div className="grid gap-4 md:grid-cols-2">
        {of('motion').map((a) => (
          <figure key={a.id} className={card}>
            <div className={clsx('relative grid min-h-[220px] flex-1 place-items-center px-6 py-6', TILE_BG.dark)}>
              <img
                src={url(animate ? `${a.file}.svg` : `${a.file}-poster.png`)}
                alt={`${a.name}, animated Tactora logo`}
                width={a.w}
                height={a.h}
                loading="lazy"
                decoding="async"
                draggable={false}
                className={clsx('h-auto select-none', a.w > 1000 ? 'w-full' : 'w-3/4 max-w-[260px]')}
              />
            </div>
            <figcaption className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span>
                <span className="block text-sm font-semibold">{a.name}</span>
                <span className="num block text-xs text-mute">{a.seconds} seconds, loops</span>
              </span>
              <DownloadLinks
                files={[
                  { label: 'SVG', href: url(`${a.file}.svg`) },
                  { label: 'Still', href: url(`${a.file}-poster.png`) },
                ]}
              />
            </figcaption>
          </figure>
        ))}
        {HERO && (
          <figure className={clsx(card, 'md:col-span-2')}>
            <div className="relative overflow-hidden bg-tactora-deep" style={{ aspectRatio: `${HERO.w} / ${HERO.h}` }}>
              <BrandVideo id={HERO.id} className="absolute inset-0 h-full w-full object-cover" />
            </div>
            <figcaption className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <span>
                <span className="block text-sm font-semibold">{HERO.name}</span>
                <span className="num block text-xs text-mute">
                  {HERO.w} x {HERO.h}, {HERO.seconds} seconds, silent
                </span>
              </span>
              <DownloadLinks
                files={[
                  { label: `WebM ${size(HERO.bytes.webm)}`, href: url(`${HERO.file}.webm`) },
                  { label: `MP4 ${size(HERO.bytes.mp4)}`, href: url(`${HERO.file}.mp4`) },
                  { label: 'Poster', href: url(`${HERO.file}-poster.webp`) },
                ]}
              />
            </figcaption>
          </figure>
        )}
      </div>
    </Section>
  )
}
