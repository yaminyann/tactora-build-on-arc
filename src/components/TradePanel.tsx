import { useState } from 'react'
import { useAccount } from 'wagmi'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import type { OracleState } from '@/trading/hooks'
import { useBackendHealth } from '@/trading/hooks'
import { useSettings } from '@/trading/settings'
import { Side } from '@/trading/types'
import { Chip, Notice, Panel, Segmented } from './ui'
import { ConditionalForm, type ConditionalKind } from './ConditionalForm'
import { DcaForm } from './DcaForm'
import { MarketForm } from './MarketForm'
import type { OkOracle, TradeCtx } from './TradeShared'

type Kind = 'market' | ConditionalKind | 'dca'

const KINDS: { id: Kind; label: string; sellOnly?: boolean; buyOnly?: boolean }[] = [
  { id: 'market', label: 'Market' },
  { id: 'limit', label: 'Limit' },
  { id: 'stop_loss', label: 'Stop-loss', sellOnly: true },
  { id: 'take_profit', label: 'Take-profit', sellOnly: true },
  { id: 'stop_limit', label: 'Stop-limit', sellOnly: true },
  { id: 'trailing', label: 'Trailing stop', sellOnly: true },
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

export function TradePanel({ network, base, oracle }: { network: NetworkConfig; base: TokenInfo | undefined; oracle: OracleState | undefined }) {
  const { address } = useAccount()
  const { slippageBps, expiryDays, defaultOrderType } = useSettings()
  const health = useBackendHealth()
  const [pickedSide, setSide] = useState<number>(Side.BUY)
  const [kind, setKind] = useState<Kind>(defaultOrderType)
  const current = KINDS.find((k) => k.id === kind)!
  const group = kindGroup(kind)
  // The order type can force a side (stops are sell-only, DCA is buy-only).
  const side = current.sellOnly ? Side.SELL : current.buyOnly ? Side.BUY : pickedSide

  const ctxOracle: OkOracle | undefined = oracle?.status === 'ok' ? oracle : undefined
  const ctx: TradeCtx | null = base ? { network, base, side, oracle: ctxOracle, address, slippageBps, expiryDays } : null

  // Why conditional orders can't be placed right now, if anything.
  let blocker: { title: string; body: string } | null = null
  if (kind !== 'market') {
    if (!network.ordersAddress) {
      blocker = { title: 'Orders are not available here yet', body: 'The order contract is not configured for this network. Market swaps still work where a router exists.' }
    } else if (oracle?.status === 'no-feed') {
      blocker = {
        title: `No oracle feed for ${base?.symbol ?? 'this token'}`,
        body: 'Orders need a validated onchain price and this token has no feed on the contract yet.',
      }
    } else if (oracle?.status === 'unavailable') {
      blocker = { title: 'Oracle price unavailable', body: oracle.message }
    }
  }

  return (
    <Panel glass className="space-y-3 p-3 sm:p-4">
      {/* Buy and Sell lead: they decide everything below. Stops and DCA force a side, so the other button is disabled. */}
      <Segmented
        className="w-full"
        value={side}
        onChange={setSide}
        options={[
          { id: Side.BUY, label: 'Buy', disabled: current.sellOnly },
          { id: Side.SELL, label: 'Sell', disabled: current.buyOnly },
        ]}
      />

      <div className="space-y-2">
        <Segmented className="w-full" value={group} onChange={(g) => setKind(GROUPS.find((x) => x.id === g)!.first)} options={GROUPS.map((g) => ({ id: g.id, label: g.label }))} />
        {group === 'stop' && (
          <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Stop order type">
            {KINDS.filter((k) => kindGroup(k.id) === 'stop').map((k) => (
              <Chip key={k.id} role="tab" aria-selected={k.id === kind} active={k.id === kind} onClick={() => setKind(k.id)} className="min-h-[36px] px-3.5 text-[13px]">
                {k.label}
              </Chip>
            ))}
          </div>
        )}
      </div>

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
      ) : (
        <ConditionalForm key={`${kind}-${side}-${base?.address}`} ctx={ctx} kind={kind} />
      )}

      {kind !== 'market' && !blocker && (
        <Notice>
          Orders fill when a keeper submits them, even with your browser closed. {health.data?.keeper.running ? 'The built-in keeper is running.' : 'The built-in keeper is not running, so orders wait until a keeper runs.'}
        </Notice>
      )}
    </Panel>
  )
}
