import { ConnectWalletButton } from '@/wallet/ConnectDialog'
import { ArrowDownToLine } from 'lucide-react'
import { useAccount } from 'wagmi'
import type { NetworkConfig } from '@/trading/networks'
import { openPositions, usdc, useHoldings } from '@/trading/holdings'
import { usePnlStats } from '@/trading/stats'
import { useSettings } from '@/trading/settings'
import { money } from '@/trading/report'
import { clsx } from 'clsx'
import { Skeleton } from './ui'
import { useBridgeDrawer } from './BridgeDrawer'

/** Below this much free USDC the deposit button becomes the main action of the box. */
const LOW_USDC = 10n

function Line({ label, value, tone }: { label: string; value: string; tone?: 'up' | 'down' }) {
  return (
    <div className="flex items-baseline justify-between gap-2 py-0.5 text-xs">
      <span className="text-mute">{label}</span>
      <span className={clsx('num sensitive truncate font-semibold', tone === 'up' && 'text-up', tone === 'down' && 'text-down')}>{value}</span>
    </div>
  )
}

/** Compact account box under the order form: value, free and escrowed USDC and PnL. Holdings are in the tabs under the chart. */
export function AccountPanel({ network }: { network: NetworkConfig }) {
  // The same figures as the Dashboard: holdings at current prices, and profit and loss from the trade history.
  const h = useHoldings(network)
  const { address } = useAccount()
  const stats = usePnlStats(network.chainId, address, 0)
  const { setPage } = useSettings()
  const bridge = useBridgeDrawer()
  const usd = (v: number) => money(v, network.quote.symbol)
  const free = h.account.available
  const low = free < LOW_USDC * 10n ** BigInt(network.quote.decimals)
  const realized = stats.data ? usdc(stats.data.realized) : null
  const unrealized = stats.data ? openPositions(stats.data.positions, h.holdings).unrealized : null
  const tone = (v: number | null) => (v === null ? undefined : v > 0.000001 ? ('up' as const) : v < -0.000001 ? ('down' as const) : undefined)
  const pnl = (v: number | null) => (v === null ? '-' : money(v, network.quote.symbol, true))

  return (
    <div className="glass rounded-[22px] p-3">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Account</h3>
        <button onClick={() => setPage('dashboard')} className="min-h-[28px] rounded-full bg-panel/70 px-3 text-xs font-semibold text-mute hover:text-ink">
          Dashboard
        </button>
      </div>

      {!h.connected ? (
        <div className="space-y-2 pt-1 text-center">
          <p className="text-xs text-mute">Connect a wallet to see your balances and trade.</p>
          <ConnectWalletButton className="min-h-[40px] w-full text-sm" />
        </div>
      ) : h.loading ? (
        <Skeleton className="mt-2 h-20" />
      ) : (
        <>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="num sensitive text-xl font-semibold tracking-tight">{usd(h.total)}</span>
            <span className="text-[11px] text-mute" title={h.unpriced ? `${h.unpriced} unpriced token left out` : undefined}>
              Account value{h.unpriced ? '*' : ''}
            </span>
          </div>
          <div className="mt-1.5 rounded-2xl bg-panel/60 px-3 py-1.5">
            <Line label="Available" value={usd(Number(free) / 10 ** network.quote.decimals)} />
            <Line label="In orders" value={usd(h.locked)} />
            <Line label="Realized PnL" value={pnl(realized)} tone={tone(realized)} />
            <Line label="Unrealized PnL" value={pnl(unrealized)} tone={tone(unrealized)} />
          </div>
          {/* The quick way to bring USDC in without leaving the chart. It is the main button when the balance is low. */}
          <button
            onClick={() => bridge.open()}
            className={clsx('press mt-2 flex min-h-[40px] w-full items-center justify-center gap-2 rounded-full text-sm font-semibold', low ? 'bg-accent text-accent-ink hover:opacity-90' : 'bg-panel shadow-card hover:bg-raised')}
          >
            <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
            {low ? 'Deposit via CCTP' : 'Deposit USDC'}
          </button>
        </>
      )}
    </div>
  )
}
