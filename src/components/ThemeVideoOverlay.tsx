import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { clsx } from 'clsx'
import { gsap } from '@/lib/gsap'
import { useCinematic } from '@/lib/useCinematic'
import { useSeen } from '@/lib/useSeen'
import { useSettings, type Theme } from '@/trading/settings'

/*
 * A film pinned to the screen while the story beside it changes with the scroll. There is one film per theme with the same
 * cut, so switching the theme carries on at the same second: only the active one loads (`preload`), the other is loaded
 * when it is needed, moved to the same time, and only then shown. With motion reduced there is no pinning and no film,
 * just its poster and the story in order.
 */

export interface Film {
  src: string
  poster: string
}
export interface Beat {
  title: string
  body: string
}

const VARIANTS: Theme[] = ['light', 'dark']
const WIDTH = 1600
const HEIGHT = 900
// The film's own ground, so it has no edge on the stage (scripts/brand/art/page.ts paints the same colours).
const GROUND = 'bg-tactora-indigo dark:bg-tactora-deep'

export function ThemeVideoOverlay({ films, beats, label }: { films: Record<Theme, Film>; beats: Beat[]; label: string }) {
  const cinematic = useCinematic()
  return cinematic ? <Pinned films={films} beats={beats} label={label} /> : <Still films={films} beats={beats} label={label} />
}

function Pinned({ films, beats, label }: { films: Record<Theme, Film>; beats: Beat[]; label: string }) {
  const { theme } = useSettings()
  const root = useRef<HTMLElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const refs = { light: useRef<HTMLVideoElement>(null), dark: useRef<HTMLVideoElement>(null) }
  const near = useSeen(root, '600px')
  const [shown, setShown] = useState<Theme>(theme)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    const el = stage.current
    if (!el) return
    const watch = new IntersectionObserver(([entry]) => setVisible(Boolean(entry?.isIntersecting)), { threshold: 0.01 })
    watch.observe(el)
    return () => watch.disconnect()
  }, [])

  // Play the film on show while it is on screen; pause it when it is not.
  useEffect(() => {
    const video = refs[shown].current
    if (!video || !near) return
    video.muted = true // React sets the property late; some browsers refuse to autoplay until it is true
    if (visible) void video.play().catch(() => undefined)
    else video.pause()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the two refs never change
  }, [shown, visible, near])

  // A theme switch: load the other cut, move it to the same second, and swap only once it is there.
  useEffect(() => {
    if (theme === shown) return
    const next = refs[theme].current
    const prev = refs[shown].current
    if (!next || !near) {
      setShown(theme)
      return
    }
    let done = false
    const swap = () => {
      if (done) return
      done = true
      next.muted = true
      if (visible) void next.play().catch(() => undefined)
      setShown(theme)
      prev?.pause()
    }
    const align = () => {
      const at = prev?.currentTime ?? 0
      next.addEventListener('seeked', swap, { once: true })
      next.currentTime = next.duration > 0 ? at % next.duration : at
    }
    next.preload = 'auto'
    if (next.readyState >= 1) align()
    else {
      next.addEventListener('loadedmetadata', align, { once: true })
      next.load()
    }
    const fallback = window.setTimeout(swap, 2500)
    return () => {
      done = true
      window.clearTimeout(fallback)
      next.removeEventListener('loadedmetadata', align)
      next.removeEventListener('seeked', swap)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the two refs never change
  }, [theme, shown, near, visible])

  // The story: each beat rises in as the one before leaves, tied to the scroll; the bars under it fill in thirds.
  useLayoutEffect(() => {
    if (!root.current) return
    const context = gsap.context(() => {
      const items = gsap.utils.toArray<HTMLElement>('[data-beat]')
      const bars = gsap.utils.toArray<HTMLElement>('[data-progress]')
      const scrollTrigger = () => ({ trigger: root.current, start: 'top top', end: 'bottom bottom', scrub: 0.5 })
      gsap.set(items.slice(1), { opacity: 0, y: 48 })
      const story = gsap.timeline({ scrollTrigger: scrollTrigger() })
      items.forEach((el, i) => {
        if (i > 0) story.to(el, { opacity: 1, y: 0, duration: 0.3, ease: 'power2.out' }, i - 0.1)
        if (i < items.length - 1) story.to(el, { opacity: 0, y: -40, duration: 0.3, ease: 'power2.in' }, i + 0.6)
      })
      story.set({}, {}, items.length)
      const progress = gsap.timeline({ scrollTrigger: scrollTrigger() })
      bars.forEach((bar, i) => {
        progress.fromTo(bar, { scaleX: 0 }, { scaleX: 1, duration: 1, ease: 'none' }, i)
      })
    }, root)
    return () => context.revert()
  }, [beats.length])

  return (
    <section ref={root} className="relative h-[280vh]" aria-label={label}>
      <div ref={stage} className={clsx('sticky top-0 h-[100svh] w-full overflow-hidden text-white', GROUND)}>
        {/* Layer 0: the film. On a phone it is cut to a square around the sphere, above the story; from lg the whole frame fits the stage, whose colour it shares. */}
        <div className="absolute left-1/2 top-[max(calc(env(safe-area-inset-top)+4.5rem),calc(50svh-17rem))] aspect-square w-[min(calc(100vw-1.5rem),44svh)] -translate-x-1/2 overflow-hidden lg:inset-x-0 lg:bottom-0 lg:top-12 lg:aspect-auto lg:w-auto lg:translate-x-0">
          {VARIANTS.map((v) => (
            <video
              key={v}
              ref={refs[v]}
              src={films[v].src}
              poster={near && (v === shown || v === theme) ? films[v].poster : undefined}
              preload={near && v === shown ? 'auto' : 'none'}
              width={WIDTH}
              height={HEIGHT}
              muted
              loop
              playsInline
              disablePictureInPicture
              aria-hidden="true"
              tabIndex={-1}
              // While the other cut is still loading, the old one fades to the ground, so no light box sits on a dark stage.
              // The sphere fills 631 to 1481 of the frame's 1600 and 25 to 875 of its 900 (FILM in scripts/brand/art/build.ts).
              className={clsx('pointer-events-none absolute left-[-74.2%] top-[-2.9%] h-[105.9%] w-[188.2%] max-w-none select-none object-cover transition-opacity duration-500 lg:inset-0 lg:h-full lg:w-full lg:object-contain', v === shown && v === theme ? 'opacity-100' : 'opacity-0')}
            />
          ))}
        </div>
        {/* Layer 1: a scrim in the ground colour, so the words stay crisp where the film reaches under them: below on a phone, at the left on a wide screen. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[55%] bg-gradient-to-t from-tactora-indigo from-55% to-transparent lg:hidden dark:from-tactora-deep" aria-hidden="true" />
        <div className="pointer-events-none absolute inset-0 hidden bg-gradient-to-r from-tactora-indigo from-25% via-tactora-indigo/50 via-35% to-transparent to-40% lg:block dark:from-tactora-deep dark:via-tactora-deep/50" aria-hidden="true" />
        {/* Layer 2: the story. */}
        <div className="relative z-10 mx-auto flex h-full max-w-[1240px] flex-col justify-end px-5 pb-[calc(env(safe-area-inset-bottom)+6.5rem)] sm:px-8 lg:justify-center lg:pb-0">
          <div className="grid w-full lg:w-[360px] xl:w-[420px]">
            {beats.map((b, i) => (
              <div key={b.title} data-beat style={{ gridArea: '1 / 1' }} className={clsx('self-end lg:self-center', i > 0 && 'opacity-0')}>
                <h2 className="text-[clamp(2rem,6vw,3.6rem)] font-semibold leading-[1.02] tracking-[-0.035em]">{b.title}</h2>
                <p className="mt-4 max-w-md text-base leading-relaxed text-white/85 sm:text-lg">{b.body}</p>
              </div>
            ))}
          </div>
          <div className="mt-8 flex w-full max-w-[220px] gap-2" aria-hidden="true">
            {beats.map((b) => (
              <span key={b.title} className="h-1 flex-1 overflow-hidden rounded-full bg-white/25">
                <span data-progress className="block h-full origin-left scale-x-0 rounded-full bg-white" />
              </span>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}

function Still({ films, beats, label }: { films: Record<Theme, Film>; beats: Beat[]; label: string }) {
  const { theme } = useSettings()
  return (
    <section className={clsx('text-white', GROUND)} aria-label={label}>
      <div className="mx-auto grid max-w-[1240px] gap-10 px-5 py-16 sm:px-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-center lg:py-24">
        <ul className="space-y-8">
          {beats.map((b) => (
            <li key={b.title}>
              <h2 className="text-3xl font-semibold leading-tight tracking-[-0.03em] sm:text-4xl">{b.title}</h2>
              <p className="mt-3 max-w-md leading-relaxed text-white/85">{b.body}</p>
            </li>
          ))}
        </ul>
        <img src={films[theme].poster} alt="" aria-hidden="true" width={WIDTH} height={HEIGHT} loading="lazy" className="aspect-square w-full object-cover object-[70%_50%] lg:aspect-video" />
      </div>
    </section>
  )
}
