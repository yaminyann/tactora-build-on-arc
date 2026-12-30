import { NetworkArbitrumOne, NetworkArc, NetworkBase, NetworkEthereum, NetworkOptimism, NetworkPolygon } from '@web3icons/react'

type Icon = typeof NetworkArc

/** Chain logos from the @web3icons package. */
const ICONS: Record<string, Icon> = {
  arc: NetworkArc,
  ethereum: NetworkEthereum,
  base: NetworkBase,
  arbitrum: NetworkArbitrumOne,
  optimism: NetworkOptimism,
  op: NetworkOptimism,
  polygon: NetworkPolygon,
}

/** `chain` is a route id ("arbitrum", "base") or "arc". Unknown chains get a neutral disc with their initial, never a wrong logo. */
export function ChainIcon({ chain, size = 22 }: { chain: string; size?: number }) {
  const key = chain.toLowerCase()
  const Known = ICONS[key]
  if (Known) return <Known variant={key === 'arc' ? 'background' : 'branded'} size={size} className="shrink-0 overflow-hidden rounded-full" aria-hidden="true" />
  return (
    <span className="grid shrink-0 place-items-center rounded-full border border-line bg-raised text-[10px] font-semibold uppercase" style={{ width: size, height: size }} aria-hidden="true">
      {key.slice(0, 1)}
    </span>
  )
}

// Each mark is drawn about 18 units into its 24px box, but their shapes weigh differently: a solid square (Base) looks far
// larger than a narrow diamond (Ethereum). These factors make them read as one size side by side.
const OPTICAL: Record<string, number> = { base: 0.72, ethereum: 1.12, optimism: 1.08, arc: 0.95 }

/** One-colour mark in the text colour, for rows of chains where brand colours would shout. `size` is the box it is centred in. */
export function ChainMark({ chain, size = 40 }: { chain: string; size?: number }) {
  const key = chain.toLowerCase()
  const Known = ICONS[key]
  if (!Known) return <ChainIcon chain={chain} size={size} />
  return (
    <span className="grid shrink-0 place-items-center" style={{ width: size, height: size }} data-chain-mark={key} aria-hidden="true">
      <Known variant="mono" size={Math.round(size * (OPTICAL[key] ?? 1))} />
    </span>
  )
}
