import { useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { clsx } from 'clsx'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { shortAddr } from '@/trading/format'
import { useBackendHealth } from '@/trading/shellHooks'
import { NETWORKS } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { EditorialArtFrame } from '../EditorialArtFrame'
import { Reveal } from '../motion'
import { ORDER_KINDS, OrderDiagram, PICTURES, type OrderKind } from './OrderDiagram'

const ROUTERS = ['0x', 'KyberSwap', 'OpenOcean', 'LI.FI', 'SushiSwap']
const h3 = 'text-3xl font-semibold leading-[1.08] tracking-[-0.03em] sm:text-4xl'
const rule = 'border-t border-ink/15 dark:border-white/15'

/** One swap asked of the routers, and the best guaranteed amount taken. A drawing of the flow, not of a real quote. */
function RouteDiagram() {
  const ys = [28, 74, 120, 166, 212]
  return (
    <svg viewBox="0 0 440 240" className="h-auto w-full text-ink" role="img" aria-label="Your swap is quoted by 0x, KyberSwap, OpenOcean, LI.FI and SushiSwap; the best guaranteed amount is the one you sign">
      {ys.map((y) => (
        <g key={y} fill="none" className="stroke-ink/30" strokeWidth="1.25">
          <path d={`M92 120 C128 120 128 ${y} 166 ${y}`} />
          <path d={`M276 ${y} C314 ${y} 314 120 346 120`} />
        </g>
      ))}
      <circle cx="88" cy="120" r="5" fill="currentColor" />
      <text x="0" y="104" fill="currentColor" className="text-[14px] font-semibold">
        Your swap
      </text>
      {ROUTERS.map((r, i) => (
        <text key={r} x="221" y={ys[i] + 5} textAnchor="middle" fill="currentColor" className="text-[15px] font-semibold">
          {r}
        </text>
      ))}
      <circle cx="352" cy="120" r="7" className="fill-brand" />
      <text x="440" y="150" textAnchor="end" className="fill-brand text-[14px] font-semibold">
        Best amount,
      </text>
      <text x="440" y="169" textAnchor="end" className="fill-brand text-[14px] font-semibold">
        you sign
      </text>
    </svg>
  )
}

function OrderTypes() {
  const { animate } = useSettings()
  const health = useBackendHealth()
  const fee = health.data?.platformFee
  const [kind, setKind] = useState<OrderKind>('Limit')
  return (
    <div className={clsx(rule, 'py-16 lg:py-20')}>
      <Reveal className="max-w-2xl">
        <h3 className={h3}>Eight order types, one screen.</h3>
      </Reveal>
      <div role="group" aria-label="Order type" className="mt-8 flex flex-wrap gap-x-1 gap-y-1">
        {ORDER_KINDS.map((k) => {
          const active = k === kind
          return (
            <button key={k} type="button" aria-pressed={active} onClick={() => setKind(k)} className={clsx('relative inline-flex min-h-[44px] items-center rounded-full px-4 text-sm font-semibold', active ? 'text-white' : 'text-ink/70 hover:text-ink')}>
              {active && <motion.span layoutId="order-tab" className="absolute inset-0 rounded-full bg-tactora-indigo" transition={animate ? { type: 'spring', stiffness: 420, damping: 36 } : { duration: 0 }} aria-hidden="true" />}
              <span className="relative">{k}</span>
            </button>
          )
        })}
      </div>
      <div className="mt-8 grid items-center gap-10 lg:grid-cols-[minmax(0,7fr)_minmax(0,4fr)] lg:gap-16">
        <div className="min-w-0" aria-live="polite">
          <AnimatePresence mode="wait" initial={false}>
            <motion.figure key={kind} initial={animate ? { opacity: 0, y: 10 } : false} animate={{ opacity: 1, y: 0 }} exit={animate ? { opacity: 0, y: -8 } : undefined} transition={{ duration: 0.18 }}>
              <OrderDiagram kind={kind} className="h-auto w-full max-w-[540px]" />
              <figcaption className="mt-4 max-w-md text-xl font-medium leading-snug">{PICTURES[kind].body}</figcaption>
            </motion.figure>
          </AnimatePresence>
          <p className="mt-6 max-w-xl text-sm leading-relaxed text-ink/70">
            Orders on coins with a price feed wait in an on-chain escrow that only you can cancel, ready for your price. Limit and take-profit orders on other coins are posted to KyberSwap&apos;s order book for takers to fill.{' '}
            {!health.data ? 'Every fee is shown before you confirm.' : fee ? `Market swaps carry a ${(fee.bps / 100).toFixed(2)}% platform fee, and orders pay a keeper fee shown before you confirm.` : 'No platform fee on market swaps. Orders pay a keeper fee shown before you confirm.'}
          </p>
        </div>
        <EditorialArtFrame art="hourglass" drift={18} className="mx-auto hidden w-full max-w-[340px] text-brand sm:block" />
      </div>
    </div>
  )
}

function Keys() {
  const arc = NETWORKS.arc
  return (
    <div className={clsx(rule, 'grid items-center gap-10 py-16 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-20 lg:py-20')}>
      <EditorialArtFrame art="key" drift={18} className="order-last mx-auto w-full max-w-[420px] text-brand lg:order-first" />
      <Reveal>
        <h3 className={h3}>Your keys stay yours.</h3>
        <p className="mt-5 max-w-md text-lg leading-relaxed text-ink/70">Non-custodial. Your wallet signs, and you can cancel your own order and take your funds back. The Agent cannot move anything without your signature.</p>
        {arc.ordersAddress && (
          <a href={buildAddressExplorerUrl(arc.chainId, arc.ordersAddress)} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex min-h-[44px] items-center text-base font-semibold text-brand underline underline-offset-4">
            Order contract {shortAddr(arc.ordersAddress)} on the explorer
          </a>
        )}
      </Reveal>
    </div>
  )
}

export function Features() {
  return (
    <section id="features" tabIndex={-1} className="mx-auto max-w-[1240px] scroll-mt-16 px-5 pt-20 outline-none sm:px-8 lg:pt-28" aria-labelledby="features-title">
      <Reveal className="max-w-3xl pb-12">
        <h2 id="features-title" className="text-[clamp(2.4rem,6vw,4.25rem)] font-semibold leading-[1] tracking-[-0.04em]">
          Execution on your terms.
        </h2>
        <p className="mt-5 max-w-xl text-lg leading-relaxed text-ink/70">AI-assisted order entry, best-route swaps and conditional orders in one terminal, with your wallet holding the final say.</p>
      </Reveal>
      <div className={clsx(rule, 'grid items-center gap-10 py-16 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-20 lg:py-20')}>
        <Reveal>
          <h3 className={h3}>The best route wins.</h3>
          <p className="mt-5 max-w-md text-lg leading-relaxed text-ink/70">Quotes from up to five routers are compared, and the one that guarantees you the most is used. Each swap is decoded and checked again before you sign.</p>
        </Reveal>
        <RouteDiagram />
      </div>
      <OrderTypes />
      <Keys />
    </section>
  )
}
