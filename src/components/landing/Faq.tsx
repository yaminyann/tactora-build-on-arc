import { Plus } from 'lucide-react'

const FAQ: { q: string; a: string }[] = [
  { q: 'Does the Agent trade on its own?', a: 'No. It turns your words into one proposal and shows it, and your wallet still asks you to sign. Inside limits you set, a command can run right after the readback if you allow it.' },
  { q: 'How does a stop order execute?', a: 'Your funds wait in an on-chain escrow. When the price feed reaches your trigger, a keeper submits the order, and the contract accepts a fill only at or above its price floor. Until it fills, you can cancel.' },
  { q: 'What if a transaction fails?', a: 'The trade does not happen and your tokens stay where they are. The Agent reports that nothing was completed, and you can adjust the request and run it again.' },
  { q: 'Which chains can I use?', a: 'Trading runs on Arc mainnet with real USDC. The bridge moves native USDC between Arc and Ethereum, Base, Arbitrum, OP Mainnet and Polygon.' },
]

export function Faq() {
  return (
    <section className="mx-auto max-w-[1240px] px-5 py-20 sm:px-8 lg:py-28" aria-labelledby="faq-title">
      <div className="grid gap-8 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)] lg:gap-20">
        <h2 id="faq-title" className="text-4xl font-semibold leading-[1.05] tracking-[-0.035em] sm:text-5xl">
          Before you start.
        </h2>
        <div className="border-t border-ink/15 dark:border-white/15">
          {FAQ.map((f) => (
            <details key={f.q} className="group border-b border-ink/15 dark:border-white/15">
              <summary className="flex min-h-[64px] cursor-pointer list-none items-center justify-between gap-6 py-4 text-lg font-semibold [&::-webkit-details-marker]:hidden">
                {f.q}
                <Plus className="h-5 w-5 shrink-0 text-mute transition-transform duration-200 group-open:rotate-45" aria-hidden="true" />
              </summary>
              <p className="max-w-2xl pb-5 leading-relaxed text-ink/70">{f.a}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}
