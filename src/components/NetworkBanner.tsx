import type { NetworkConfig } from '@/trading/networks'
import { Notice } from './ui'

/** The standing warning that trading here moves real money. */
export function NetworkBanner({ network }: { network: NetworkConfig }) {
  return (
    <Notice tone="warn" title="Arc mainnet: real funds">
      Transactions are irreversible. {network.ordersAddress ? '' : 'The order contract is not set up for mainnet yet.'}
    </Notice>
  )
}
