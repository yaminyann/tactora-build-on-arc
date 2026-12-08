import { compactUsd, priceText, type MarketRow } from '@/trading/markets'
import { Button, Modal, Notice } from './ui'

/**
 * Asked before anything else when a market whose data comes from Arc Mainnet is chosen for trading while the app is on Testnet.
 * Nothing is traded or switched until a button is pressed; `twinSymbol` offers the Testnet token of the same name, when there is one.
 */
export function MainnetPrompt({ row, twinSymbol, onClose, onSwitch, onTwin }: { row: MarketRow; twinSymbol: string | null; onClose: () => void; onSwitch: () => void; onTwin: () => void }) {
  return (
    <Modal open onClose={onClose} title={`${row.symbol} is an Arc Mainnet market`}>
      <div className="space-y-4">
        <Notice tone="warn" title="You are on Arc Testnet">
          The price, volume and chart for {row.symbol} are real Arc Mainnet data. There is no {row.symbol} token on Arc Testnet, so nothing can be traded here. Trading it means switching to Arc Mainnet, where orders use real funds.
        </Notice>
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <div className="rounded-2xl bg-raised p-3">
            <dt className="text-xs text-mute">Mainnet price</dt>
            <dd className="num mt-0.5 font-semibold">${priceText(row.price)}</dd>
          </div>
          <div className="rounded-2xl bg-raised p-3">
            <dt className="text-xs text-mute">24h volume</dt>
            <dd className="num mt-0.5 font-semibold">{row.volume24hUsd === null ? '-' : compactUsd(row.volume24hUsd)}</dd>
          </div>
        </dl>
        <div className="flex flex-col gap-2">
          <Button variant="primary" onClick={onSwitch}>
            Switch to Arc Mainnet (real funds)
          </Button>
          {twinSymbol && (
            <Button variant="ghost" onClick={onTwin}>
              Trade {twinSymbol} on Testnet instead
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Stay on Testnet
          </Button>
        </div>
      </div>
    </Modal>
  )
}
