import { useMemo, useState } from 'react'
import { useAccount, useSwitchChain } from 'wagmi'
import { arc } from 'viem/chains'
import type { NetworkConfig } from '@/trading/networks'
import { useSettings } from '@/trading/settings'
import { buildRows, nativeSource, rowsFromBoard, rowsFromTestnet, tabRows, tradeRoute, useFavorites, useMainnetBoard, useTestnetStats, type MarketRow } from '@/trading/markets'
import { MarketTicker } from './MarketTicker'
import { MainnetPrompt } from './MainnetPrompt'

/**
 * The Markets page's price tape, on the Trade page, with every coin pressable. The rows are the same as the Markets page (same hooks,
 * same data, same Mainnet marking), and a press is handled by the same rule:
 *  - a market of this network goes straight into the terminal (`onSelect`);
 *  - a Mainnet-only market on Testnet asks first (stay, trade the Testnet twin, or switch to Mainnet) and never trades silently.
 */
export function MarketTradeTicker({ network, selected, onSelect }: { network: NetworkConfig; selected: string | undefined; onSelect: (address: string) => void }) {
  const s = useSettings()
  const { isConnected } = useAccount()
  const { switchChainAsync } = useSwitchChain()
  const board = useMainnetBoard()
  const test = useTestnetStats(network)
  const { favorites } = useFavorites()
  const [prompt, setPrompt] = useState<{ row: MarketRow; twinSymbol: string | null; twinAddress: string | null } | null>(null)

  const mainnetRows = useMemo(() => rowsFromBoard(board.data), [board.data])
  const testnetRows = rowsFromTestnet(test.stats)
  const rows = tabRows(buildRows(network, mainnetRows, testnetRows), 'top', favorites, nativeSource(network)).slice(0, 16)

  const onPick = (row: MarketRow) => {
    const route = tradeRoute(row, network)
    if (route.kind === 'trade') return onSelect(row.address)
    setPrompt({ row, twinSymbol: route.twin?.symbol ?? null, twinAddress: route.twin?.address ?? null })
  }
  const toMainnet = async () => {
    if (!prompt) return
    const row = prompt.row
    setPrompt(null)
    s.setNetworkKey('arc')
    onSelect(row.address)
    // A connected wallet is asked to follow; if it declines, the header still offers "Switch network".
    if (isConnected) await switchChainAsync({ chainId: arc.id }).catch(() => undefined)
  }

  return (
    <>
      <MarketTicker rows={rows} network={network} onPick={onPick} selected={selected?.toLowerCase()} />
      {prompt && (
        <MainnetPrompt
          row={prompt.row}
          twinSymbol={prompt.twinSymbol}
          onClose={() => setPrompt(null)}
          onSwitch={() => void toMainnet()}
          onTwin={() => (prompt.twinAddress ? (setPrompt(null), onSelect(prompt.twinAddress)) : undefined)}
        />
      )}
    </>
  )
}
