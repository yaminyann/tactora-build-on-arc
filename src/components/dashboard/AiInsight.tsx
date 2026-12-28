/**
 * A slim strip above the Overview: one reading of the portfolio with its main risk, and, when the AI is on and sharing is
 * allowed, a second opinion from it on request. Nothing is sent until the button is pressed.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2, ShieldAlert, Sparkles } from 'lucide-react'
import type { Address } from 'viem'
import { askAgentInsight } from '@/trading/agent/llm'
import { useShareAccount } from '@/trading/agent/shareAccount'
import { useBackendHealth } from '@/trading/hooks'
import type { AccountHoldings } from '@/trading/holdings'
import { localInsight } from '@/trading/insight'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { OrderType, Side, Status } from '@/trading/types'
import { useModelContext } from '../agent/useModelContext'

const STOPS: number[] = [OrderType.STOP_LOSS, OrderType.STOP_LIMIT, OrderType.TRAILING_STOP, OrderType.OCO]
const FRESH_MS = 5 * 60_000

export function AiInsight({ network, holdings: h, owner, tokens }: { network: NetworkConfig; holdings: AccountHoldings; owner: Address; tokens: TokenInfo[] }) {
  const health = useBackendHealth()
  const [share] = useShareAccount()
  const [asked, setAsked] = useState(false)
  const { pageForModel, accountForModel } = useModelContext(network)
  const symbolOf = new Map(tokens.map((t) => [t.address.toLowerCase(), t.symbol]))
  const stopped = new Set(
    h.account.orders
      .filter((o) => o.status === Status.OPEN && o.side === Side.SELL && STOPS.includes(o.orderType))
      .map((o) => symbolOf.get(o.base.toLowerCase()) ?? ''),
  )
  const local = h.loading || h.pricing ? null : localInsight(h.holdings.map((x) => ({ symbol: x.token.symbol, value: x.value, change24hPct: x.change24hPct, source: x.source })), stopped)
  const aiOn = health.data?.agentChat?.enabled === true && share

  const read = useQuery({
    queryKey: ['ai-insight', network.chainId, owner],
    enabled: asked && aiOn,
    staleTime: FRESH_MS,
    gcTime: FRESH_MS,
    retry: false,
    queryFn: async ({ signal }) => {
      const account = await accountForModel(true, null)
      if (!account) throw new Error('Your portfolio is still being read. Try again in a moment.')
      return askAgentInsight(tokens.map((t) => t.symbol), network.quote.symbol, { page: pageForModel(), account }, signal)
    },
  })

  if (!local) return null
  const answer = read.data

  return (
    <section aria-label="Portfolio insight" className="rounded-[22px] border border-brand/20 bg-brand/5 px-4 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72 text-[13px] leading-snug">
          <p className="font-medium">{local.text}</p>
          {local.risk && (
            <p className="mt-0.5 flex items-start gap-1.5 text-xs text-mute">
              <ShieldAlert className="mt-px h-3.5 w-3.5 shrink-0 text-brand" aria-hidden="true" />
              {local.risk}
            </p>
          )}
        </div>
        {aiOn && !answer && (
          <button
            type="button"
            onClick={() => (asked ? void read.refetch() : setAsked(true))}
            disabled={read.isFetching}
            className="press inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-full bg-brand px-3.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-60 dark:text-accent-ink"
          >
            {read.isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            {read.isFetching ? 'Reading' : read.isError ? 'Try again' : 'AI read'}
          </button>
        )}
      </div>
      {read.isError && !answer && (
        <p className="mt-1.5 text-xs text-mute" role="status">
          {read.error instanceof Error && !(read.error instanceof TypeError) ? read.error.message : 'The AI is not reachable just now.'}
        </p>
      )}
      {answer && (
        <div className="mt-2 border-t border-brand/15 pt-2 text-[13px] leading-snug" role="status">
          <p className="sensitive">{answer.reply}</p>
          {answer.risk && <p className="sensitive mt-0.5 text-xs text-mute">Risk: {answer.risk}</p>}
          <p className="mt-1 text-[11px] text-mute">
            <span className="font-semibold text-brand">AI</span> answers can be wrong and are not financial advice.
          </p>
        </div>
      )}
    </section>
  )
}
