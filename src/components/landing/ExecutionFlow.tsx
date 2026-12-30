import { useRef } from 'react'
import { motion, useScroll, useSpring } from 'framer-motion'
import { pagePath } from '@/lib/route'
import { useCinematic } from '@/lib/useCinematic'
import { Reveal } from '../motion'

// The path every trade takes, in order. Only what the app does today.
const STEPS: { stage: string; title: string; body: string }[] = [
  { stage: 'Intent', title: 'Say it or set it.', body: 'Describe the trade to the AI Agent in plain words, or set a limit, stop, OCO, trailing or DCA order yourself.' },
  { stage: 'Routing', title: 'The best guaranteed amount.', body: 'Swaps are quoted across up to five routers and ranked by what each one guarantees you.' },
  { stage: 'Signature', title: 'Your wallet decides.', body: 'Amounts and fees are shown first, and nothing moves until you sign.' },
  { stage: 'Settlement', title: 'Settled on chain.', body: 'Swaps settle on Arc in seconds. Escrowed orders wait for your price, and a keeper submits them when it arrives.' },
]

/** From a sentence to a settled trade; the line beside the steps fills as they are read. */
export function ExecutionFlow() {
  const list = useRef<HTMLOListElement>(null)
  const cinematic = useCinematic()
  const { scrollYProgress } = useScroll({ target: list, offset: ['start 85%', 'end 60%'] })
  const grow = useSpring(scrollYProgress, { stiffness: 120, damping: 30, mass: 0.4 })
  return (
    <section className="border-y border-ink/10 bg-raised/50 dark:border-white/10 dark:bg-white/[0.02]" aria-labelledby="flow-title">
      <div className="mx-auto grid max-w-[1240px] gap-10 px-5 py-20 sm:px-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-20 lg:py-28">
        <Reveal>
          <h2 id="flow-title" className="text-4xl font-semibold leading-[1.05] tracking-[-0.035em] sm:text-5xl">
            From intent to settlement.
          </h2>
          <a href={pagePath('docs')} className="mt-6 inline-flex min-h-[44px] items-center text-base font-semibold text-brand underline underline-offset-4">
            Read the docs
          </a>
        </Reveal>
        <ol ref={list} className="relative pl-8">
          <span className="absolute bottom-3 left-[5px] top-8 w-px bg-ink/20 dark:bg-white/20" aria-hidden="true" />
          <motion.span className="absolute bottom-3 left-[4px] top-8 w-[3px] origin-top rounded-full bg-brand" style={cinematic ? { scaleY: grow } : undefined} aria-hidden="true" />
          {STEPS.map((s) => (
            <li key={s.stage} className="relative">
              <span className="absolute -left-8 top-8 h-[11px] w-[11px] rounded-full bg-brand" aria-hidden="true" />
              <div className="grid gap-x-8 gap-y-2 py-6 sm:grid-cols-[140px_minmax(0,1fr)]">
                <p className="text-sm font-semibold text-brand">{s.stage}</p>
                <div>
                  <h3 className="text-2xl font-semibold leading-snug tracking-[-0.02em]">{s.title}</h3>
                  <p className="mt-2 max-w-xl leading-relaxed text-ink/70">{s.body}</p>
                </div>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}
