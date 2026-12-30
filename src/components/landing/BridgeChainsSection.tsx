import { useRef } from 'react'
import { motion, useScroll, useSpring, useTransform, type MotionValue } from 'framer-motion'
import { clsx } from 'clsx'
import { pagePath } from '@/lib/route'
import { useCinematic } from '@/lib/useCinematic'
import { CCTP_ROUTES } from '@/trading/cctp'
import { ChainMark } from '../ChainIcon'
import { EditorialArtFrame } from '../EditorialArtFrame'
import { Reveal } from '../motion'

/** One leg of the route. A dot runs along it over its share of the scroll (transform only); with motion off it is just a line. */
function Leg({ progress, from, to, vertical, moving }: { progress: MotionValue<number>; from: number; to: number; vertical: boolean; moving: boolean }) {
  const travel = useTransform(progress, [from, to], ['0%', '100%'])
  const shown = useTransform(progress, [from - 0.02, from, to, to + 0.02], [0, 1, 1, 0])
  return (
    <span className={clsx('relative block shrink-0', vertical ? 'h-10 w-px self-center' : 'h-px min-w-[28px] flex-1')} aria-hidden="true">
      <span className="absolute inset-0 bg-white/40" />
      {moving && (
        <motion.span className="absolute inset-0 block" style={vertical ? { y: travel, opacity: shown } : { x: travel, opacity: shown }}>
          <span className={clsx('absolute h-2.5 w-2.5 rounded-full bg-white', vertical ? '-left-[4.5px] -top-[5px]' : '-left-[5px] -top-[4.5px]')} />
        </motion.span>
      )}
    </span>
  )
}

function ChainColumn({ id, label, size = 40 }: { id: string; label: string; size?: number }) {
  return (
    <li className="flex min-w-0 flex-col items-center gap-2 text-center text-white">
      <ChainMark chain={id} size={size} />
      <span className="text-[13px] font-medium leading-tight">{label}</span>
    </li>
  )
}

/** The bridge, told as one route: the source chains, Circle CCTP, and the wallet on Arc. */
export function BridgeChainsSection() {
  const route = useRef<HTMLDivElement>(null)
  const cinematic = useCinematic()
  const { scrollYProgress } = useScroll({ target: route, offset: ['start 92%', 'end 45%'] })
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 30, mass: 0.4 })

  const cctp = <p className="shrink-0 text-center text-sm font-semibold">Circle CCTP</p>
  const arc = (
    <ul className="shrink-0" aria-label="Destination">
      <ChainColumn id="arc" label="Your wallet on Arc" size={56} />
    </ul>
  )

  return (
    <section id="chains" tabIndex={-1} className="on-indigo scroll-mt-16 overflow-hidden bg-tactora-indigo text-white outline-none" aria-labelledby="chains-title">
      <div className="mx-auto max-w-[1240px] px-5 py-20 sm:px-8 lg:py-28">
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-14">
          <Reveal>
            <h2 id="chains-title" className="text-[clamp(2.4rem,6vw,4.25rem)] font-semibold leading-[1] tracking-[-0.04em]">
              USDC, across chains.
            </h2>
            <p className="mt-5 max-w-md text-lg leading-relaxed text-white/85">Move native USDC between Arc and five networks. Circle CCTP burns it on one side and mints it on the other, and every step is signed in your own wallet.</p>
            <a href={pagePath('bridge')} className="press mt-8 inline-flex h-[52px] items-center justify-center rounded-full bg-white px-7 text-[15px] font-semibold text-tactora-indigo-700 hover:bg-white/90">
              Open the bridge
            </a>
          </Reveal>
          <EditorialArtFrame art="bridge" drift={22} className="w-full text-white" />
        </div>

        <div ref={route} className="mt-16 border-t border-white/25 pt-10">
          <div className="hidden items-center gap-4 lg:flex">
            <ul className="flex shrink-0 gap-6 xl:gap-9" aria-label="Source chains">
              {CCTP_ROUTES.map((r) => (
                <ChainColumn key={r.id} id={r.id} label={r.label} />
              ))}
            </ul>
            <Leg progress={progress} from={0} to={0.5} vertical={false} moving={cinematic} />
            {cctp}
            <Leg progress={progress} from={0.5} to={1} vertical={false} moving={cinematic} />
            {arc}
          </div>
          <div className="flex flex-col items-center gap-3 lg:hidden">
            <ul className="grid w-full grid-cols-3 gap-y-6 min-[420px]:grid-cols-5" aria-label="Source chains">
              {CCTP_ROUTES.map((r) => (
                <ChainColumn key={r.id} id={r.id} label={r.label} size={36} />
              ))}
            </ul>
            <Leg progress={progress} from={0} to={0.5} vertical moving={cinematic} />
            {cctp}
            <Leg progress={progress} from={0.5} to={1} vertical moving={cinematic} />
            {arc}
          </div>
        </div>
      </div>
    </section>
  )
}
