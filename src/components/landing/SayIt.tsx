import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { motion } from 'framer-motion'
import { clsx } from 'clsx'
import { setAgentPrefill } from '@/trading/agent/prefill'
import { fetchStats } from '@/trading/market'
import { useSettings } from '@/trading/settings'
import { ScrollTrigger } from '@/lib/gsap'
import { Reveal } from '../motion'
import type { Reading } from './reading'

type Reader = typeof import('./reading').readSentence
// The real parser is fetched once the page has drawn (this section is below the hero), and kept for the next visit.
let parser: Reader | null = null

// Each of these is read by the real parser: a limit buy, a DCA and a market buy in Bangla.
const EXAMPLES = [
  { chip: 'Buy the dip', text: 'Buy $100 of WETH when the price drops 5%' },
  { chip: 'DCA for a week', text: 'DCA $500 into WETH over the next 7 days' },
  { chip: 'বাংলায়', text: '২০ ডলারের cirBTC কিনতে চাই' },
]

/** The Agent's reading of the sentence, set as type. Nothing is sent from here. Undefined while the parser is on its way. */
function ReadingOut({ reading }: { reading: Reading | null | undefined }) {
  if (reading === undefined) return null
  if (reading?.kind !== 'proposal') return <p className="max-w-xl text-lg leading-relaxed text-ink/70">{reading ? reading.text : 'Type an order and the Agent shows what it understood.'}</p>
  return (
    <>
      <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <span className="text-3xl font-semibold tracking-tight text-brand sm:text-4xl">{reading.label}</span>
        <span className="text-sm text-mute">Ready for your review</span>
      </p>
      <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
        {reading.fields.slice(1, 5).map(([k, v]) => (
          <div key={k} className="min-w-0 border-t border-ink/15 pt-3 dark:border-white/15">
            <dt className="text-sm text-mute">{k}</dt>
            <dd className="num mt-1 break-words text-lg font-semibold leading-snug">{v}</dd>
          </div>
        ))}
      </dl>
    </>
  )
}

/** A sentence, large, read by the app's own parser as you change it: no window around it, no mock screen. */
export function SayIt() {
  const { setPage, animate } = useSettings()
  const [text, setText] = useState(EXAMPLES[0].text)
  // The price behind a "drops 5%" trigger, from a public reference feed.
  const eth = useQuery({ queryKey: ['landing-stats', 'ETH-USD'], queryFn: () => fetchStats('ETH-USD'), refetchInterval: 60_000, staleTime: 30_000, retry: 1 })
  const price = eth.data?.last ?? null
  const [read, setRead] = useState<Reader | null>(() => parser)
  useEffect(() => {
    if (read) return
    let alive = true
    void import('./reading').then(
      (m) => {
        parser = m.readSentence
        if (alive) setRead(() => m.readSentence)
      },
      () => {
        if (alive) setRead(() => () => null)
      },
    )
    return () => {
      alive = false
    }
  }, [read])
  const reading = useMemo(() => (read ? read(text, price) : undefined), [read, text, price])
  // The words can make the section a little taller once the parser is in: the scroll positions below are measured again.
  useEffect(() => {
    if (read) ScrollTrigger.refresh()
  }, [read])
  const open = () => {
    setAgentPrefill(text)
    setPage('agent')
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    open()
  }

  return (
    <section id="say" tabIndex={-1} className="mx-auto max-w-[1240px] scroll-mt-16 px-5 py-20 outline-none sm:px-8 lg:py-32" aria-labelledby="say-title">
      <div className="grid gap-10 lg:grid-cols-[minmax(0,4fr)_minmax(0,8fr)] lg:gap-16">
        <Reveal>
          <h2 id="say-title" className="text-4xl font-semibold leading-[1.05] tracking-[-0.035em] sm:text-5xl">
            Say it the way you would say it.
          </h2>
          <p className="mt-5 max-w-md text-lg leading-relaxed text-ink/70">English, Bangla, Banglish, Hindi or Hinglish, typed or spoken. The Agent reads every request back before it acts.</p>
        </Reveal>

        <form
          className="min-w-0"
          onSubmit={(e) => {
            e.preventDefault()
            open()
          }}
        >
          <div role="group" aria-label="Example sentences" className="flex flex-wrap gap-1">
            {EXAMPLES.map((ex) => {
              const active = text === ex.text
              return (
                <button key={ex.chip} type="button" onClick={() => setText(ex.text)} aria-pressed={active} className={clsx('relative inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-semibold', active ? 'text-accent-ink' : 'text-ink/70 hover:text-ink')}>
                  {active && <motion.span layoutId="say-chip" className="absolute inset-0 rounded-full bg-accent" transition={animate ? { type: 'spring', stiffness: 420, damping: 36 } : { duration: 0 }} aria-hidden="true" />}
                  <span className="relative">{ex.chip}</span>
                </button>
              )
            })}
          </div>

          <label htmlFor="say-input" className="sr-only">
            Tell the Agent what you want
          </label>
          <textarea
            id="say-input"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            rows={2}
            autoComplete="off"
            spellCheck={false}
            placeholder="Buy $100 of WETH when it drops 5%"
            className="mt-5 block w-full resize-none border-0 border-b-2 border-ink/70 bg-transparent px-0 py-3 text-[clamp(1.6rem,4vw,2.6rem)] max-md:!text-2xl font-semibold leading-[1.2] tracking-[-0.025em] outline-none placeholder:text-ink/35 focus:border-brand focus:ring-0 dark:border-white/60"
          />

          <div className="mt-8 min-h-[190px]" aria-live="polite">
            <ReadingOut reading={reading} />
          </div>

          <button type="submit" className="press mt-6 inline-flex h-[52px] items-center justify-center rounded-full bg-tactora-indigo px-7 text-[15px] font-semibold text-white hover:bg-tactora-indigo-600">
            Review it in the Agent
          </button>
        </form>
      </div>
    </section>
  )
}
