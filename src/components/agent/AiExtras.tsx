/**
 * What an AI answer carries besides its words: a risk line, the live figures the server gave the model, and a suggested order.
 * A suggestion only fills the Trade form or becomes a readback here: the trader checks it and confirms in the wallet.
 */
import { ShieldAlert } from 'lucide-react'
import type { AiMeta } from '@/trading/agent/context'
import { priceFmt } from '@/trading/format'
import type { AgentSession } from './useAgentSession'

const fact = (symbol: string, price: number, change: number | null) => `${symbol} $${priceFmt(price)}${change === null ? '' : ` (${change > 0 ? '+' : ''}${change.toFixed(1)}% 24h)`}`

export function AiExtras({ ai, a }: { ai: AiMeta; a: AgentSession }) {
  const quote = a.network.quote.symbol
  // Only a listed token can be filled in or turned into a command.
  const order = ai.prefill && a.listed(ai.prefill.symbol) ? ai.prefill : undefined
  const slippage = order?.slippagePct !== undefined && Math.abs(order.slippagePct - a.slippagePct) >= 0.05 ? order.slippagePct : undefined
  const pill = 'press min-h-[32px] rounded-full px-3 text-xs font-semibold disabled:opacity-50'

  return (
    <div className="mt-2 space-y-2">
      {ai.risk && (
        <p className="flex items-start gap-2 rounded-xl border border-brand/20 bg-brand/5 px-3 py-2 text-xs">
          <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
          <span>
            <span className="font-semibold">Risk: </span>
            {ai.risk}
          </span>
        </p>
      )}
      {order && (
        <div className="rounded-xl border border-line bg-panel p-3">
          <p className="num text-[13px] font-semibold">
            {order.side === 'buy' ? `Suggested: buy ${order.usdc} ${quote} of ${order.symbol}` : `Suggested: sell ${order.percent}% of your ${order.symbol}`}
          </p>
          {order.note && <p className="mt-0.5 text-xs text-mute">{order.note}</p>}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" onClick={() => a.fillTrade(order)} className={`${pill} bg-brand text-white hover:opacity-90 dark:text-accent-ink`}>
              Fill it in Trade
            </button>
            <button type="button" onClick={() => a.reviewPrefill(order)} disabled={a.thinking} className={`${pill} border border-line bg-panel hover:border-control`}>
              Review here
            </button>
            {slippage !== undefined && (
              <button type="button" onClick={() => a.applySlippage(slippage)} className={`${pill} border border-line bg-panel hover:border-control`}>
                Use {slippage}% slippage
              </button>
            )}
          </div>
        </div>
      )}
      <p className="num text-[11px] text-mute">
        <span className="font-semibold text-brand">AI</span>
        {ai.used?.length ? ` · ${ai.used.map((f) => fact(f.symbol, f.priceUsd, f.change24hPct)).join(' · ')}` : ''}
      </p>
    </div>
  )
}
