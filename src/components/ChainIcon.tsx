import { NetworkArbitrumOne, NetworkArc, NetworkBase, NetworkEthereum, NetworkOptimism, NetworkPolygon } from '@web3icons/react'

type Icon = typeof NetworkArc

/** Chain logos from the @web3icons package. A testnet wears the logo of the chain it imitates; its name next to it says it is a testnet. */
const ICONS: Record<string, Icon> = {
  arc: NetworkArc,
  ethereum: NetworkEthereum,
  base: NetworkBase,
  arbitrum: NetworkArbitrumOne,
  optimism: NetworkOptimism,
  op: NetworkOptimism,
  polygon: NetworkPolygon,
}

/** `chain` is a route id ("base-sepolia", "arbitrum") or "arc". Unknown chains get a neutral disc with their initial, never a wrong logo. */
export function ChainIcon({ chain, size = 22 }: { chain: string; size?: number }) {
  const key = chain.toLowerCase().replace(/-sepolia$|-testnet$/, '')
  const Known = ICONS[key]
  if (Known) return <Known variant={key === 'arc' ? 'background' : 'branded'} size={size} className="shrink-0 overflow-hidden rounded-full" aria-hidden="true" />
  return (
    <span className="grid shrink-0 place-items-center rounded-full border border-line bg-raised text-[10px] font-semibold uppercase" style={{ width: size, height: size }} aria-hidden="true">
      {key.slice(0, 1)}
    </span>
  )
}
