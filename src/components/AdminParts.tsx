import type { ReactNode } from 'react'
import { ExternalLink } from 'lucide-react'
import { buildAddressExplorerUrl } from '@/onchain-facts'
import { shortAddr } from '@/trading/format'
import type { NetworkConfig } from '@/trading/networks'
import { Panel } from './ui'

/** A titled card used by every admin section. */
export function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <Panel glass className="p-5">
      <h2 className="text-lg font-semibold">{title}</h2>
      {hint && <p className="mb-3 mt-0.5 text-xs text-mute">{hint}</p>}
      {!hint && <div className="mb-3" />}
      {children}
    </Panel>
  )
}

export function AddressLink({ network, address, label }: { network: NetworkConfig; address: string; label?: string }) {
  return (
    <a href={buildAddressExplorerUrl(network.chainId, address)} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2" title={address}>
      {label ? `${label} ${shortAddr(address)}` : shortAddr(address)}
      <ExternalLink className="h-3 w-3" aria-hidden="true" />
    </a>
  )
}
