import { AlertTriangle } from 'lucide-react'
import { clsx } from 'clsx'
import type { NetworkConfig } from '@/trading/networks'
import { Notice } from './ui'

/**
 * The standing warning that trading here moves real money. `compact` is one slim line for the trading screen, left out from
 * xl, where the header's Arc chip says it (the warning is its tooltip), unless there is something else to report.
 */
export function NetworkBanner({ network, compact }: { network: NetworkConfig; compact?: boolean }) {
  if (compact)
    return (
      <p className={clsx('flex flex-wrap items-center gap-x-1.5 gap-y-0.5 rounded-full bg-panel/60 px-3 py-1 text-xs', network.ordersAddress && 'xl:hidden')}>
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warn" aria-hidden="true" />
        <span className="font-semibold xl:hidden">Real funds on Arc.</span>
        <span className="text-mute xl:hidden">Transactions cannot be undone.</span>
        {!network.ordersAddress && <span className="text-mute">The order contract is not set up yet.</span>}
      </p>
    )
  return (
    <Notice tone="warn" title="Real funds on Arc">
      Transactions cannot be undone. {network.ordersAddress ? '' : 'The order contract is not set up yet.'}
    </Notice>
  )
}
