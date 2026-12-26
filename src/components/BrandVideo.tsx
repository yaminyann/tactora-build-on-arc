import { useEffect, useRef } from 'react'
import { clsx } from 'clsx'
import films from '@/brand/videos.json'
import { useSettings } from '@/trading/settings'

/*
 * A brand film (public/brand/video, built by scripts/brand/video/build-video.ts) as a silent, looping, decorative background.
 * `autoplay muted loop playsInline` is what lets it start by itself on a phone. A film that is not `priority` (not the first thing on
 * the page) loads nothing until it scrolls into view. It stands still on its poster when motion is
 * reduced or off (Settings > Motion, or the device asking for less), and it pauses while it is scrolled out of view.
 */

export type FilmId = (typeof films)[number]['id']

export function BrandVideo({ id, className, priority = false }: { id: FilmId; className?: string; priority?: boolean }) {
  const { animate } = useSettings()
  const ref = useRef<HTMLVideoElement>(null)
  const film = films.find((f) => f.id === id)
  const base = film ? `/brand/${film.file}` : ''

  useEffect(() => {
    const video = ref.current
    if (!video || !animate) return
    video.muted = true // React sets the property late; some browsers refuse to autoplay until it is true
    const play = () => void video.play().catch(() => undefined)
    if (typeof IntersectionObserver === 'undefined') {
      play()
      return
    }
    const watch = new IntersectionObserver(([entry]) => (entry?.isIntersecting ? play() : video.pause()), { threshold: 0.05 })
    watch.observe(video)
    return () => watch.disconnect()
  }, [animate, id])

  if (!film) return null
  const poster = `${base}-poster.webp`
  if (!animate) return <img src={poster} alt="" aria-hidden="true" width={film.w} height={film.h} className={clsx('select-none', className)} draggable={false} />
  return (
    <video
      ref={ref}
      poster={poster}
      width={film.w}
      height={film.h}
      autoPlay={priority}
      muted
      loop
      playsInline
      disablePictureInPicture
      preload={priority ? 'auto' : 'none'}
      aria-hidden="true"
      tabIndex={-1}
      className={clsx('pointer-events-none select-none', className)}
    >
      {/* MP4 first: the current WebM files are full-range VP9, which Chrome on Windows can fail to decode (frozen on frame 2). */}
      <source src={`${base}.mp4`} type="video/mp4" />
      <source src={`${base}.webm`} type="video/webm; codecs=vp9" />
    </video>
  )
}
