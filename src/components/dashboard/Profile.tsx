import { useState } from 'react'
import { useAccount } from 'wagmi'
import { clsx } from 'clsx'
import { Check, Copy, ExternalLink } from 'lucide-react'
import type { Address } from 'viem'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import type { NetworkConfig } from '@/trading/networks'
import { usePnlStats } from '@/trading/stats'
import { shortAddress } from './bits'

const date = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** Who the page is about: the address, the wallet it is, and its history here. */
export function Profile({ network, address, className }: { network: NetworkConfig; address: Address; className?: string }) {
  const { connector } = useAccount()
  const all = usePnlStats(network.chainId, address, 0)
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard?.writeText(address).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  const d = all.data
  const facts: [string, string][] = [
    ['Trading since', d ? (d.firstTradeAt ? date(d.firstTradeAt) : 'No trades yet') : '-'],
    ['All-time trades', d ? String(d.tradeCount) : '-'],
    ['Last trade', d?.lastTradeAt ? date(d.lastTradeAt) : '-'],
  ]
  const action = 'press inline-flex min-h-[32px] min-w-[32px] items-center justify-center gap-1.5 rounded-full border border-line px-2.5 text-xs font-semibold hover:bg-raised'
  // Between phone and very wide the card has no room for the words, so the icons stand alone.
  const word = 'sm:hidden 2xl:inline'
  return (
    <div className={clsx('flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3 rounded-2xl border border-line bg-panel px-4 py-3 shadow-card', className)}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="num grid h-10 w-10 shrink-0 place-items-center rounded-full bg-pill-up text-xs font-semibold uppercase text-up" aria-hidden="true">
          {address.slice(2, 4)}
        </span>
        <div className="min-w-0">
          <div className="num text-sm font-semibold" title={address}>
            {shortAddress(address)}
          </div>
          <div className="truncate text-[11px] text-mute">
            {connector?.name ?? 'Wallet'} on {network.label}
          </div>
        </div>
      </div>
      <dl className="flex flex-wrap gap-x-7 gap-y-2 sm:border-l sm:border-line sm:pl-6">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className="text-[11px] text-mute">{label}</dt>
            <dd className="num text-[13px] font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="flex gap-2 sm:ml-auto">
        <button type="button" onClick={copy} className={action} aria-label="Copy the address" title="Copy the address">
          {copied ? <Check className="h-3.5 w-3.5 text-up" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          <span className={word}>{copied ? 'Copied' : 'Copy'}</span>
        </button>
        <a href={buildAddressExplorerUrl(network.chainId, address)} target="_blank" rel="noopener noreferrer" className={action} aria-label="Open on the explorer" title="Open on the explorer">
          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          <span className={word}>Explorer</span>
        </a>
      </div>
    </div>
  )
}
