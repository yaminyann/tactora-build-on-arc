import { useMemo } from 'react'
import { rowsFromBoard, tabRows, useFavorites, useMainnetBoard } from '@/trading/markets'
import { MarketTicker } from './MarketTicker'

/** The Markets page's price tape, on the Trade page and the Dashboard: the same rows, and pressing a coin opens it for trading. */
export function MarketTradeTicker({ selected, onSelect }: { selected: string | undefined; onSelect: (address: string) => void }) {
  const board = useMainnetBoard()
  const { favorites } = useFavorites()
  const rows = useMemo(() => rowsFromBoard(board.data), [board.data])
  return <MarketTicker rows={tabRows(rows, 'top', favorites).slice(0, 16)} onPick={(row) => onSelect(row.address)} selected={selected?.toLowerCase()} />
}
