import { useState, type ReactNode } from 'react'
import { ChevronRight, Spline, TrendingDown, TrendingUp, type LucideIcon } from 'lucide-react'
import { clsx } from 'clsx'
import { useAccount } from 'wagmi'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import type { OracleState } from '@/trading/hooks'
import { useBackendHealth } from '@/trading/hooks'
import { useSettings } from '@/trading/settings'
import { useTradePrefill } from '@/trading/tradePrefill'
import { KYBER_CHAIN_ID } from '@/trading/kyberLimit'
import { Side } from '@/trading/types'
import { Chip, Notice } from './ui'
import { ConditionalForm, type ConditionalKind } from './ConditionalForm'
import { DcaForm } from './DcaForm'
import { KyberLimitForm } from './KyberLimitForm'
import { MarketForm } from './MarketForm'
import type { OkOracle, TradeCtx } from './TradeShared'

type Kind = 'market' | ConditionalKind | 'dca'

const KINDS: { id: Kind; label: string; sellOnly?: boolean; buyOnly?: boolean }[] = [
  { id: 'market', label: 'Market' },
  { id: 'limit', label: 'Limit' },
  { id: 'stop_loss', label: 'Stop-loss', sellOnly: true },
  { id: 'take_profit', label: 'Take-profit', sellOnly: true },
  { id: 'stop_limit', label: 'Stop-limit', sellOnly: true },
  { id: 'trailing', label: 'Trailing', sellOnly: true },
  { id: 'oco', label: 'OCO', sellOnly: true },
  { id: 'dca', label: 'DCA', buyOnly: true },
]

type Group = 'market' | 'limit' | 'stop' | 'dca'

function kindGroup(k: Kind): Group {
  return k === 'market' ? 'market' : k === 'limit' ? 'limit' : k === 'dca' ? 'dca' : 'stop'
}

/** The four top-level tabs. Everything that sells at a trigger sits under "Stops". */
const GROUPS: { id: Group; label: string; first: Kind }[] = [
  { id: 'market', label: 'Market', first: 'market' },
  { id: 'limit', label: 'Limit', first: 'limit' },
  { id: 'stop', label: 'Stops', first: 'stop_loss' },
  { id: 'dca', label: 'DCA', first: 'dca' },
]

/** Shortcuts to the exit orders, as their own list: they are separate orders, not attached to a market swap. */
const EXITS: { id: ConditionalKind; label: string; hint: string; icon: LucideIcon }[] = [
  { id: 'take_profit', label: 'Take profit', hint: 'Sell when the price reaches your target', icon: TrendingUp },
  { id: 'stop_loss', label: 'Stop loss', hint: 'Sell if the price falls to your stop', icon: TrendingDown },
  { id: 'trailing', label: 'Trailing stop', hint: 'Follow the price up, sell when it turns', icon: Spline },
]

export function TradePanel({ network, base, oracle, priceUsd, picker }: { network: NetworkConfig; base: TokenInfo | undefined; oracle: OracleState | undefined; priceUsd: number | null; picker: ReactNode }) {
  const { address } = useAccount()
  const { slippageBps, expiryDays, defaultOrderType } = useSettings()
  const health = useBackendHealth()
  const [pickedSide, setSide] = useState<number>(Side.BUY)
  const [kind, setKind] = useState<Kind>(defaultOrderType)
  // A suggestion from the assistant opens the market form on its side; the form takes the amount (MarketForm).
  const suggested = useTradePrefill(base?.address)
  const [seen, setSeen] = useState(0)
  if (suggested && suggested.nonce !== seen) {
    setSeen(suggested.nonce)
    setKind('market')
    setSide(suggested.side === 'buy' ? Side.BUY : Side.SELL)
  }
  const current = KINDS.find((k) => k.id === kind)!
  const group = kindGroup(kind)
  // The order type can force a side (stops are sell-only, DCA is buy-only).
  const side = current.sellOnly ? Side.SELL : current.buyOnly ? Side.BUY : pickedSide

  const ctxOracle: OkOracle | undefined = oracle?.status === 'ok' ? oracle : undefined
  const ctx: TradeCtx | null = base ? { network, base, side, oracle: ctxOracle, address, slippageBps, expiryDays, priceUsd, picker } : null

  // A coin without a price feed cannot have an escrowed order; its limit and take-profit go to KyberSwap's order book instead.
  const noFeed = oracle?.status === 'no-feed' && network.chainId === KYBER_CHAIN_ID
  const viaKyber = noFeed && (kind === 'limit' || kind === 'take_profit')

  // Why an exit shortcut cannot lead anywhere for this token.
  const exitOff = (id: ConditionalKind) => {
    if (noFeed) return id === 'take_profit' ? null : 'No price feed'
    if (!network.ordersAddress) return 'Exit orders need the order contract, which is not set up here.'
    return oracle?.status === 'no-feed' ? 'No price feed' : null
  }
  const exitNote = noFeed
    ? `${base?.symbol ?? 'This token'} has no on-chain price feed: take profit works as a limit sell, stops need a feed.`
    : !network.ordersAddress
      ? 'Exit orders need the order contract, which is not set up here.'
      : null

  // Why conditional orders can't be placed right now, if anything.
  let blocker: { title: string; body: string } | null = null
  if (kind !== 'market' && !viaKyber) {
    if (noFeed && kind !== 'dca') {
      blocker = { title: `No price feed for ${base?.symbol ?? 'this token'}`, body: 'Stops sell at an on-chain price, and this coin has none. Limit and take-profit orders work, through KyberSwap.' }
    } else if (!network.ordersAddress) {
      blocker = { title: 'Orders are not available here yet', body: 'The order contract is not configured for this network. Market swaps still work where a router exists.' }
    } else if (oracle?.status === 'no-feed') {
      blocker = {
        title: `No price feed for ${base?.symbol ?? 'this token'}`,
        body: 'Recurring buys run at an on-chain price, and this token has no feed yet.',
      }
    } else if (oracle?.status === 'unavailable') {
      blocker = { title: 'Oracle price unavailable', body: oracle.message }
    }
  }

  const sideButton = (id: number, label: string, off: boolean, tone: string) => (
    <button
      type="button"
      role="tab"
      aria-selected={side === id}
      disabled={off}
      onClick={() => setSide(id)}
      className={clsx('min-h-[40px] rounded-full text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-40', side === id ? tone : 'bg-panel/60 text-mute hover:text-ink')}
    >
      {label}
    </button>
  )

  return (
    <div className="glass space-y-2 rounded-[22px] p-2.5">
      <div className="grid grid-cols-4 gap-1 rounded-full bg-panel/60 p-1" role="tablist" aria-label="Order type">
        {GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={group === g.id}
            onClick={() => setKind(g.first)}
            className={clsx('min-h-[30px] rounded-full text-[13px] font-semibold', group === g.id ? 'bg-accent text-accent-ink' : 'text-mute hover:text-ink')}
          >
            {g.label}
          </button>
        ))}
      </div>

      {/* Stops and DCA force a side, so the other button is disabled. */}
      <div className="grid grid-cols-2 gap-1.5" role="tablist" aria-label="Side">
        {sideButton(Side.BUY, 'Buy', Boolean(current.sellOnly), 'bg-pill-up text-up ring-1 ring-inset ring-up/30')}
        {sideButton(Side.SELL, 'Sell', Boolean(current.buyOnly), 'bg-pill-down text-down ring-1 ring-inset ring-down/30')}
      </div>

      {group === 'stop' && (
        <div className="flex flex-wrap gap-0.5" role="tablist" aria-label="Stop order type">
          {KINDS.filter((k) => kindGroup(k.id) === 'stop').map((k) => (
            <Chip key={k.id} role="tab" aria-selected={k.id === kind} active={k.id === kind} onClick={() => setKind(k.id)} className="!min-h-[28px] !px-1.5 !text-[11px]">
              {k.label}
            </Chip>
          ))}
        </div>
      )}

      {!ctx ? (
        <Notice tone="warn" title="No tradable tokens on this network">Select a token.</Notice>
      ) : blocker ? (
        <Notice tone="warn" title={blocker.title}>
          {blocker.body}
        </Notice>
      ) : kind === 'market' ? (
        <MarketForm ctx={ctx} />
      ) : kind === 'dca' ? (
        <DcaForm ctx={ctx} />
      ) : viaKyber ? (
        <KyberLimitForm key={`${kind}-${side}-${base?.address}`} ctx={ctx} takeProfit={kind === 'take_profit'} />
      ) : (
        <ConditionalForm key={`${kind}-${side}-${base?.address}`} ctx={ctx} kind={kind} />
      )}

      {kind === 'market' && base && (
        <div className="px-1.5 pt-1">
          <div className="pb-0.5 text-[13px] font-semibold">Exit orders</div>
          {EXITS.map((x) => (
            <button
              key={x.id}
              type="button"
              title={exitOff(x.id) ?? x.hint}
              disabled={Boolean(exitOff(x.id))}
              onClick={() => setKind(x.id)}
              className="-mx-1.5 flex min-h-[32px] w-[calc(100%+0.75rem)] items-center gap-2.5 rounded-xl px-1.5 text-left text-[13px] font-medium hover:bg-panel/70 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
            >
              <span className="grid h-6 w-6 shrink-0 place-items-center rounded-lg bg-panel/70 text-mute">
                <x.icon className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1 truncate">{x.label}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-mute" aria-hidden="true" />
            </button>
          ))}
          {exitNote && <p className="pt-1 text-[11px] text-mute">{exitNote}</p>}
        </div>
      )}

      {kind !== 'market' && !blocker && (
        <p className="px-1 text-[11px] text-mute">
          {viaKyber
            ? "KyberSwap's order book: the order fills when a taker meets your price. Your coins stay in your wallet until then."
            : `Orders fill when a keeper submits them, even with your browser closed. ${health.data?.keeper.running ? 'The built-in keeper is running.' : 'The built-in keeper is not running, so orders wait until a keeper runs.'}`}
        </p>
      )}
    </div>
  )
}
