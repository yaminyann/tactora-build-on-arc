import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { motion, useInView, useScroll, useSpring, useTransform } from 'framer-motion'
import { clsx } from 'clsx'
import { ART, type ArtName, type ArtSlot } from '@/content/art'
import { useCinematic } from '@/lib/useCinematic'
import { LogoMark } from './Logo'

type Load = 'waiting' | 'ready' | 'missing'

/** Fetches the picture once it is wanted, so a missing or broken file is known before anything is drawn. */
function usePicture(src: string, wanted: boolean): Load {
  const [state, setState] = useState<{ src: string; load: Load }>({ src, load: 'waiting' })
  useEffect(() => {
    if (!wanted) return
    const img = new Image()
    img.onload = () => setState({ src, load: 'ready' })
    img.onerror = () => setState({ src, load: 'missing' })
    img.src = src
    return () => {
      img.onload = null
      img.onerror = null
    }
  }, [src, wanted])
  return state.src === src ? state.load : 'waiting'
}

const masked = (src: string): CSSProperties => ({
  WebkitMaskImage: `url(${src})`,
  maskImage: `url(${src})`,
  WebkitMaskSize: 'contain',
  maskSize: 'contain',
  WebkitMaskRepeat: 'no-repeat',
  maskRepeat: 'no-repeat',
  WebkitMaskPosition: 'center',
  maskPosition: 'center',
})

/** The stand-in for a file that is not there: the mark inside a few engraved circles, in the same ink. */
function StandIn({ alt }: { alt: string }) {
  return (
    <span role="img" aria-label={alt} className="absolute inset-0 grid place-items-center opacity-60">
      <svg viewBox="0 0 100 100" className="absolute inset-[12%] h-[76%] w-[76%]" aria-hidden="true">
        {[18, 26, 34, 42, 49].map((r) => (
          <circle key={r} cx="50" cy="50" r={r} fill="none" stroke="currentColor" strokeWidth="0.35" />
        ))}
      </svg>
      <LogoMark size={64} decorative tone="white" />
    </span>
  )
}

/**
 * A frame for one piece of editorial art. It holds its shape before the file arrives (no layout shift), settles into place the
 * first time it is seen, and drifts a little against the scroll. Only transform and opacity move; with motion reduced or off
 * it is simply there. `children` are drawn over the picture and drift with it.
 */
export function EditorialArtFrame({ art, className, drift = 0, priority = false, children }: { art: ArtName; className?: string; drift?: number; priority?: boolean; children?: ReactNode }) {
  const slot: ArtSlot = ART[art]
  const ref = useRef<HTMLDivElement>(null)
  const near = useInView(ref, { once: true, margin: '400px 0px' })
  const seen = useInView(ref, { once: true, amount: 0.15 })
  const load = usePicture(slot.src, priority || near)
  const cinematic = useCinematic()
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start end', 'end start'] })
  const eased = useSpring(scrollYProgress, { stiffness: 110, damping: 28, mass: 0.4 })
  const y = useTransform(eased, [0, 1], [drift, -drift])
  const shown = load === 'ready' && (priority || seen)

  return (
    <div ref={ref} className={clsx('relative', className)} style={{ aspectRatio: `${slot.width} / ${slot.height}` }}>
      {load === 'missing' ? (
        <StandIn alt={slot.alt} />
      ) : (
        <motion.div className={clsx('absolute inset-0', cinematic && 'will-change-transform')} style={cinematic && drift ? { y } : undefined}>
          <motion.div className="absolute inset-0" initial={cinematic ? { opacity: 0, scale: 0.95 } : false} animate={!cinematic || shown ? { opacity: 1, scale: 1 } : undefined} transition={{ duration: 1.1, ease: [0.22, 1, 0.36, 1] }}>
            {slot.treatment === 'ink' ? (
              <span role="img" aria-label={slot.alt} className="absolute inset-0 bg-current" style={load === 'ready' ? masked(slot.src) : { display: 'none' }} />
            ) : (
              <img src={slot.src} alt={slot.alt} width={slot.width} height={slot.height} loading={priority ? 'eager' : 'lazy'} decoding="async" className="h-full w-full object-cover" />
            )}
          </motion.div>
          {shown && children}
        </motion.div>
      )}
    </div>
  )
}
