import { clsx } from 'clsx'
import type { NetworkConfig } from '@/trading/networks'
import { changeText, priceText, type MarketRow } from '@/trading/markets'
import { TokenBase } from './TokenIcon'

/**
 * A live price tape along the bottom edge of the Markets page: the busiest markets with price and 24h change, sliding left forever.
 * Two copies of the list make the loop seamless; the second is hidden from screen readers. It pauses under the pointer, and
 * Settings > Motion (or the system setting) stops it, in which case the strip scrolls by hand. With `onPick` every item is a button
 * that chooses that market (the Markets page and the Trade page both use it this way).
 * Desktop only (lg and up): on phones and tablets the tape took room from the screen and the markets are one tap away in the list.
 */
export function MarketTicker({ rows, network, onPick, selected }: { rows: MarketRow[]; network: NetworkConfig; onPick?: (row: MarketRow) => void; selected?: string }) {
  if (rows.length === 0) return null
  const body = (r: MarketRow) => (
    <>
      <TokenBase token={{ symbol: r.symbol, logoURI: r.logoURI ?? undefined }} size={16} />
      <span className="font-semibold">{r.symbol}</span>
      <span className="num text-mute">${priceText(r.price)}</span>
      <span className={clsx('num font-semibold', (r.change24hPct ?? 0) >= 0 ? 'text-up' : 'text-down')}>
        {(r.change24hPct ?? 0) >= 0 ? '↑' : '↓'} {changeText(r.change24hPct).replace(/^[+-]/, '')}
      </span>
      {network.isTestnet && r.source === 'arc-mainnet' && <span className="rounded-full bg-raised px-1.5 py-0.5 text-[10px] text-mute">Mainnet</span>}
    </>
  )
  const item = (r: MarketRow, hidden: boolean) => (
    <li key={`${hidden ? 'b' : 'a'}${r.key}`} aria-hidden={hidden || undefined} className="shrink-0 text-xs">
      {onPick ? (
        <button
          type="button"
          tabIndex={hidden ? -1 : undefined}
          onClick={() => onPick(r)}
          aria-pressed={selected === r.address.toLowerCase() && !hidden ? true : undefined}
          aria-label={`${r.symbol}, $${priceText(r.price)}, ${changeText(r.change24hPct)}. Trade this market`}
          className={clsx('flex items-center gap-2 rounded-full px-4 py-1 hover:bg-raised focus-visible:bg-raised', selected === r.address.toLowerCase() && 'bg-raised')}
        >
          {body(r)}
        </button>
      ) : (
        <span className="flex items-center gap-2 px-4">{body(r)}</span>
      )}
    </li>
  )
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 hidden border-y border-line bg-panel/85 backdrop-blur-xl lg:block" role="region" aria-label="Live prices">
      <div className="overflow-hidden motion-reduce:overflow-x-auto">
        <ul className="anim-ticker flex w-max items-center py-2 motion-reduce:animate-none" style={{ ['--ticker-s' as string]: `${Math.max(30, rows.length * 5)}s` }}>
          {rows.map((r) => item(r, false))}
          {rows.map((r) => item(r, true))}
        </ul>
      </div>
    </div>
  )
}
