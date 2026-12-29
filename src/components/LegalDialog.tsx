import { BRAND } from '@/brand'
import { Modal } from './ui'

export type LegalKind = 'risk' | 'terms' | 'privacy'

const TITLES: Record<LegalKind, string> = { risk: 'Risk notice', terms: 'Terms of use', privacy: 'Privacy' }

/** The three notices, opened from the footer and the More menu. A terms or privacy address set by the operator replaces the placeholder. */
export function LegalDialog({ kind, onClose }: { kind: LegalKind | null; onClose: () => void }) {
  return (
    <Modal open={kind !== null} onClose={onClose} title={TITLES[kind ?? 'risk']} wide>
      <div className="space-y-4 text-sm leading-relaxed">
        {kind === 'risk' && (
          <>
            <p>Trading digital assets can lose all of its value. Prices move fast, and orders can fill at worse prices than expected.</p>
            <ul className="list-disc space-y-2 pl-5 text-mute">
              <li>The order contract is unaudited software on a young chain. Funds escrowed in it can be lost to bugs.</li>
              <li>Stop-loss and trailing orders follow a price oracle that can lag the market. A triggered order is not guaranteed to fill.</li>
              <li>Orders run only when a keeper submits them. If no keeper runs, nothing happens until one does.</li>
              <li>Limit orders for coins without a price feed rest in KyberSwap&apos;s order book, which others fill. You approve KyberSwap&apos;s contract for the amount, and an order may fill in parts or never.</li>
              <li>Tokens in the list can be routed, which is not an endorsement. Anyone can create a token, and many are worthless or hostile.</li>
              <li>The Agent turns text into transactions. Read each confirmation, and set limits you can afford to lose.</li>
            </ul>
          </>
        )}
        {kind === 'terms' && (
          <>
            <p>{BRAND.name} is software that helps you send transactions from your own wallet. It does not hold your keys or your funds, and it is not a broker, an exchange or an adviser.</p>
            <p>You are responsible for your transactions, for obeying the laws that apply to you, and for the tokens you choose to trade. The software is provided as is, without warranty.</p>
            {!BRAND.links.terms && <p className="rounded-2xl bg-raised p-4 text-xs">This is a plain-language placeholder. Have a lawyer replace it, then set VITE_TERMS_URL so this link opens your real terms.</p>}
          </>
        )}
        {kind === 'privacy' && (
          <>
            <p>The app stores your settings and recent swap hashes in your browser only. It reads public blockchain data for your wallet address.</p>
            <p>Quote requests, which include your wallet address, go through this site&apos;s backend to the swap routes (0x, KyberSwap, OpenOcean, LI.FI and SushiSwap). Chart and price data come through the backend from market data services, live prices from Coinbase load in your browser, and blockchain reads go to the RPC providers.</p>
            <p>Limit orders for coins without a price feed go from your browser straight to KyberSwap, which shows them publicly with your wallet address. To list your orders, your browser asks KyberSwap for them by wallet address. Services your browser reaches directly see your IP address.</p>
            {!BRAND.links.privacy && <p className="rounded-2xl bg-raised p-4 text-xs">This is a plain-language placeholder. Have a lawyer replace it, then set VITE_PRIVACY_URL so this link opens your real policy.</p>}
          </>
        )}
      </div>
    </Modal>
  )
}
