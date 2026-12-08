import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { ArrowDownToLine, ExternalLink } from 'lucide-react'
import type { NetworkConfig } from '@/trading/networks'
import { useAccountSummary } from '@/trading/account'
import { useSettings } from '@/trading/settings'
import { formatToken } from '@/trading/math'
import { clsx } from 'clsx'
import { Panel, Skeleton } from './ui'
import { TokenBase } from './TokenIcon'
import { useBridgeDrawer } from './BridgeDrawer'

/** Below this much free USDC the deposit button becomes the main action of the box. */
const LOW_USDC = 10n

function Tile({ label, value, tone }: { label: string; value: string; tone?: 'up' | 'down' }) {
  return (
    <div className="min-w-0 rounded-2xl bg-panel px-3.5 py-2.5 shadow-card">
      <div className="truncate text-[11px] text-mute">{label}</div>
      <div className={clsx('num sensitive mt-0.5 truncate text-sm font-semibold', tone === 'up' && 'text-up', tone === 'down' && 'text-down')}>{value}</div>
    </div>
  )
}

/** Compact account box beside the order form: value, free and escrowed USDC, PnL and what you hold. */
export function AccountPanel({ network }: { network: NetworkConfig }) {
  const a = useAccountSummary(network)
  const { setPage } = useSettings()
  const bridge = useBridgeDrawer()
  const q = network.quote
  const usd = (v: bigint) => `${formatToken(v, q.decimals, 2)} USDC`
  const held = a.rows.filter((r) => r.available + r.locked > 0n && r.token.address !== q.address)

  return (
    <Panel glass className="p-5">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-lg font-semibold">Account</h3>
        <button onClick={() => setPage('dashboard')} className="min-h-[36px] rounded-full bg-panel px-3.5 text-xs font-semibold shadow-card hover:bg-raised">
          Dashboard
        </button>
      </div>

      {!a.connected ? (
        <div className="space-y-3 py-2 text-center">
          <p className="text-xs text-mute">Connect a wallet to see your balances and trade.</p>
          <ConnectWalletButton className="min-h-[44px] w-full text-sm" />
        </div>
      ) : a.loading ? (
        <Skeleton className="h-24" />
      ) : (
        <>
          <div className="num sensitive text-[32px] font-medium leading-tight tracking-tight">{usd(a.total)}</div>
          <div className="mb-2 text-[11px] text-mute">Account value{a.unpriced ? ` (${a.unpriced} unpriced token left out)` : ''}</div>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Tile label="Available" value={usd(a.available)} />
            <Tile label="In orders" value={usd(a.locked)} />
            <Tile label="Realized PnL" value={usd(a.realized)} tone={a.realized > 0n ? 'up' : a.realized < 0n ? 'down' : undefined} />
            <Tile label="Unrealized PnL" value={usd(a.unrealized)} tone={a.unrealized > 0n ? 'up' : a.unrealized < 0n ? 'down' : undefined} />
          </div>
          {held.length > 0 && (
            <ul className="mt-3 space-y-2 border-t border-line/60 pt-3">
              {held.slice(0, 6).map((r) => (
                <li key={r.token.address} className="flex items-center gap-2 text-xs">
                  <TokenBase token={r.token} size={16} />
                  <span>{r.token.symbol}</span>
                  <span className="num ml-auto">{formatToken(r.available + r.locked, r.token.decimals, 6)}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <div className={clsx('mt-4 grid gap-2 empty:hidden', a.connected && network.isTestnet ? 'sm:grid-cols-2' : 'grid-cols-1')}>
      {a.connected && (
        // The quick way to bring USDC in without leaving the chart. It is the main button when the balance is low, a quiet link otherwise.
        <button
          onClick={() => bridge.open()}
          className={
            a.available < LOW_USDC * 10n ** BigInt(q.decimals)
              ? 'press flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-accent text-sm font-semibold text-accent-ink hover:opacity-90'
              : 'press flex min-h-[48px] w-full items-center justify-center gap-2 rounded-full bg-panel text-sm font-semibold shadow-card hover:bg-raised'
          }
        >
          <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
          {a.available < LOW_USDC * 10n ** BigInt(q.decimals) ? 'Deposit via CCTP' : 'Deposit USDC'}
        </button>
      )}

      {network.isTestnet && (
        <a href="https://faucet.circle.com" target="_blank" rel="noopener noreferrer" className="press flex min-h-[48px] items-center justify-center gap-1.5 rounded-full bg-panel text-sm font-semibold shadow-card hover:bg-raised">
          Get test USDC <ExternalLink className="h-3 w-3" />
        </a>
      )}
      </div>
    </Panel>
  )
}
