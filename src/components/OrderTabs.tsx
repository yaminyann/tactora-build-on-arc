import { useMemo, useState } from 'react'
import { useAccount } from 'wagmi'
import { useQueryClient } from '@tanstack/react-query'
import { clsx } from 'clsx'
import { useDcas, useExecutionLogs, useNowSeconds, useOracle, useOrders } from '@/trading/hooks'
import { useLocalTrades } from '@/trading/localTrades'
import { useServerSwaps } from '@/trading/history'
import { activityTable, useActivity } from '@/trading/activity'
import { RelayError, useGasless } from '@/trading/gasless'
import { useTx } from '@/trading/tx'
import { ordersAbi } from '@/trading/ordersAbi'
import { averagePrice18, formatPrice18, formatToken } from '@/trading/math'
import { computePositions, unrealizedQuote, type Position } from '@/trading/portfolio'
import { fmtDateTime } from '@/trading/format'
import { ORDER_TYPE_LABEL, Side, Status, type DcaView, type OrderView } from '@/trading/types'
import { useAccountSummary } from '@/trading/account'
import { useSettings } from '@/trading/settings'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { Empty, Notice, Panel, Skeleton } from './ui'
import { HoldingsTable } from './HoldingsTable'
import { DcaTable, OpenOrdersTable, OrderHistoryTable, ServerTable, Table, TxLink, lookupToken } from './OrderTables'

const TABS = [
  { id: 'open', label: 'Open orders' },
  { id: 'dca', label: 'DCA plans' },
  { id: 'history', label: 'Order history' },
  { id: 'trades', label: 'Trades' },
  { id: 'fees', label: 'Fees and gas' },
  { id: 'positions', label: 'Positions' },
] as const
type TabId = (typeof TABS)[number]['id'] | 'market' | 'holdings'
/** Shorter names for the Trade page's narrow row. */
const TRADE_LABELS: Partial<Record<TabId, string>> = { dca: 'DCA', trades: 'My trades', fees: 'Fees' }

/** The Trade page's extras over the Dashboard's tabs. */
export interface TradeTabs {
  /** The token on the chart: orders can be narrowed to it. */
  token: TokenInfo
  /** The pool's recent trades, when they have no column of their own. */
  market?: React.ReactNode
  /** A row in Holdings was pressed. */
  onPickToken: (address: string) => void
}

export function OrderTabs({ network, trade }: { network: NetworkConfig; trade?: TradeTabs }) {
  const { address } = useAccount()
  const [picked, setTab] = useState<TabId | null>(null)
  const [thisToken, setThisToken] = useState(false)
  const tabs: { id: TabId; label: string }[] = trade
    ? [...(trade.market ? [{ id: 'market' as const, label: 'Trades' }] : []), { id: 'holdings', label: 'Holdings' }, ...TABS.map((t) => ({ id: t.id, label: TRADE_LABELS[t.id] ?? t.label }))]
    : [...TABS]
  // The market tab comes and goes with the window's width: a choice that is gone falls back to the first tab.
  const tab: TabId = picked && tabs.some((t) => t.id === picked) ? picked : trade ? tabs[0].id : 'open'
  const narrowed = Boolean(trade && thisToken && ['open', 'dca', 'history'].includes(tab))
  const mine = (base: string) => !narrowed || base.toLowerCase() === trade!.token.address.toLowerCase()
  // The Trades and Fees tabs read one page at a time from the backend history (20 rows a page), not the whole log.
  const [pageNo, setPageNo] = useState(1)
  const orders = useOrders(network, address)
  const dcas = useDcas(network, address)
  const logs = useExecutionLogs(network, address)
  const local = useLocalTrades().filter((t) => t.chainId === network.chainId)
  const serverSwaps = useServerSwaps(network.chainId, address)
  const activity = useActivity(network.chainId, address, pageNo)
  const tx = useTx(network)
  const gasless = useGasless(network)
  const [gaslessBusy, setGaslessBusy] = useState(false)
  const qc = useQueryClient()

  const all = useMemo(() => [...(orders.data ?? [])].sort((a, b) => Number(b.id - a.id)), [orders.data])
  const dcaList = useMemo(() => [...(dcas.data ?? [])].sort((a, b) => Number(b.id - a.id)), [dcas.data])
  const logList = logs.data?.logs ?? []

  const act = async (label: string, functionName: string, id: bigint) => {
    if (!network.ordersAddress) return
    try {
      // Cancel, pause and resume can be signed instead of sent: the relayer pays the gas. If it is unavailable, send it normally.
      if (gasless.ready && ['cancelOrder', 'cancelDca', 'pauseDca', 'resumeDca'].includes(functionName)) {
        setGaslessBusy(true)
        try {
          await gasless.run(label, { functionName, args: [id] })
          void qc.invalidateQueries()
          return
        } catch (e) {
          if (!(e instanceof RelayError && e.fallback)) return
        } finally {
          setGaslessBusy(false)
        }
      }
      await tx.write(label, { address: network.ordersAddress, abi: ordersAbi, functionName, args: [id] })
      void qc.invalidateQueries()
    } catch {
      /* surfaced by toast */
    }
  }

  const loading = Boolean(address) && (orders.isLoading || dcas.isLoading)
  const now = useNowSeconds()

  const counts: Partial<Record<TabId, number>> = {
    open: all.filter((o) => o.status === Status.OPEN).length,
    dca: dcaList.filter((d) => d.status <= 1).length,
  }

  let body: React.ReactNode
  if (tab === 'market') body = trade?.market
  else if (!address) body = <Empty title="Connect a wallet">{tab === 'holdings' ? 'Your balances appear here.' : 'Your orders, history and positions are read from the order contract for your address.'}</Empty>
  else if (tab === 'holdings') body = <HoldingsTable network={network} onPick={(a) => trade?.onPickToken(a)} />
  else if (!network.ordersAddress) body = <Empty title="Order contract not configured on this network">Set the contract address in .env to see orders.</Empty>
  else if (loading) body = <div className="space-y-2 p-4"><Skeleton className="h-8" /><Skeleton className="h-8" /><Skeleton className="h-8" /></div>
  else if (orders.isError || dcas.isError) body = <div className="p-4"><Notice tone="error" title="Could not read orders">The RPC request failed. It will retry automatically.</Notice></div>
  else {
    switch (tab) {
      case 'open': {
        // Ready to execute but not yet filled: no keeper has picked them up, or the market is worse than the limit.
        const stuck = all.filter((o) => mine(o.base) && o.status === Status.OPEN && now < o.expiry && o.reasonCode === 0)
        body = (
          <>
            {stuck.length > 0 && (
              <div className="px-3 pt-3">
                <Notice tone="warn" title={`${stuck.length} order(s) ready but not filled yet`}>
                  They wait for a keeper. If the market is worse than your limit or minimum output they stay open until they expire; you can cancel and get the escrow back at any time.
                </Notice>
              </div>
            )}
            <OpenOrdersTable
              network={network}
              orders={all.filter((o) => mine(o.base) && o.status === Status.OPEN)}
              busy={tx.busy || gaslessBusy}
              onCancel={(id) => void act('Cancel order', 'cancelOrder', id)}
              onExpire={(id) => void act('Refund expired order', 'expireOrder', id)}
            />
          </>
        )
        break
      }
      case 'history':
        body = <OrderHistoryTable network={network} orders={all.filter((o) => mine(o.base) && o.status !== Status.OPEN)} logs={logList} />
        break
      case 'trades': {
        // With the backend history running, the server cuts the list into pages. Without it the browser builds the list itself, below.
        if (activity.data && (activity.data.total > 0 || !activity.isError)) {
          const t = activityTable(activity.data.rows, network.bases, network.quote, 'trades')
          body = activity.data.total === 0 ? <Empty title="No trades yet">Filled orders, DCA buys and market swaps appear here.</Empty> : <ServerTable head={t.head} rows={t.rows} hashes={activity.data.rows.map((r) => r.txHash)} chainId={network.chainId} page={activity.data.page} pages={activity.data.pages} total={activity.data.total} busy={activity.isFetching} onPage={setPageNo} />
          break
        }
        const rows: { time: number; cells: React.ReactNode[] }[] = []
        for (const o of all.filter((x) => x.status === Status.EXECUTED)) {
          const t = lookupToken(network, o.base)
          const log = logList.find((l) => l.kind === 'order' && l.id === o.id)
          const buy = o.side === Side.BUY
          const outTok = buy ? t : network.quote
          rows.push({
            time: o.executedAt,
            cells: [
              fmtDateTime(o.executedAt),
              `${t?.symbol}/${network.quote.symbol}`,
              ORDER_TYPE_LABEL[o.orderType],
              <span key="s" className={buy ? 'text-up' : 'text-down'}>{buy ? 'Buy' : 'Sell'}</span>,
              formatPrice18(o.executionPrice),
              outTok ? `${formatToken(o.amountOut, outTok.decimals, 6)} ${outTok.symbol}` : '-',
              log && outTok ? `${formatToken(log.keeperFee, outTok.decimals, 6)} ${outTok.symbol}` : '-',
              <TxLink key="t" chainId={network.chainId} hash={log?.txHash} />,
            ],
          })
        }
        for (const l of logList.filter((x) => x.kind === 'dca')) {
          const d = dcaList.find((x) => x.id === l.id)
          const t = d ? lookupToken(network, d.base) : undefined
          if (!t) continue
          rows.push({
            time: l.time ?? 0,
            cells: [
              l.time ? fmtDateTime(l.time) : '-',
              `${t.symbol}/${network.quote.symbol}`,
              'DCA buy',
              <span key="s" className="text-up">Buy</span>,
              formatPrice18(averagePrice18(l.amountIn, l.net + l.keeperFee, t.decimals, network.quote.decimals)),
              `${formatToken(l.net, t.decimals, 6)} ${t.symbol}`,
              `${formatToken(l.keeperFee, t.decimals, 6)} ${t.symbol}`,
              <TxLink key="t" chainId={network.chainId} hash={l.txHash} />,
            ],
          })
        }
        for (const m of local) {
          rows.push({
            time: m.time,
            cells: [
              fmtDateTime(m.time),
              `${m.baseSymbol}/${network.quote.symbol}`,
              'Market swap',
              <span key="s" className={m.side === Side.BUY ? 'text-up' : 'text-down'}>{m.side === Side.BUY ? 'Buy' : 'Sell'}</span>,
              '-',
              `min ${m.minBuyAmount} ${m.buySymbol}`,
              '-',
              <TxLink key="t" chainId={network.chainId} hash={m.hash} />,
            ],
          })
        }
        // Swaps the backend verified onchain that this browser did not send itself (other device, cleared storage).
        const localHashes = new Set(local.map((m) => m.hash.toLowerCase()))
        for (const s of serverSwaps.data ?? []) {
          if (localHashes.has(s.txHash.toLowerCase())) continue
          const sold = lookupToken(network, s.sellToken)
          const got = lookupToken(network, s.buyToken)
          const buy = s.sellToken.toLowerCase() === network.quote.address.toLowerCase()
          rows.push({
            time: s.blockTime,
            cells: [
              fmtDateTime(s.blockTime),
              `${(buy ? got : sold)?.symbol ?? '?'}/${network.quote.symbol}`,
              'Market swap',
              <span key="s" className={buy ? 'text-up' : 'text-down'}>{buy ? 'Buy' : 'Sell'}</span>,
              '-',
              got ? `${formatToken(BigInt(s.buyAmount), got.decimals, 6)} ${got.symbol}` : s.buyAmount,
              '-',
              <TxLink key="t" chainId={network.chainId} hash={s.txHash} />,
            ],
          })
        }
        rows.sort((a, b) => b.time - a.time)
        body = (
          <>
            <Table
              head={['When', 'Pair', 'Kind', 'Side', 'Price', 'Received', 'Keeper fee', 'Tx']}
              rows={rows.map((r) => r.cells)}
              empty={{ title: 'No trades yet', body: 'Filled orders, DCA buys and market swaps sent from this browser appear here.' }}
            />
            {logs.data?.partial && <div className="px-3 pb-3"><Notice>Execution history may be incomplete because the RPC limited the log range. It will keep filling in on the next refresh.</Notice></div>}
          </>
        )
        break
      }
      case 'fees': {
        if (activity.isError || !activity.data) {
          body = <div className="p-4"><Notice tone="warn" title="The history service is not available">Fees and gas are read from the backend history. It will retry on its own; nothing is estimated in the meantime.</Notice></div>
          break
        }
        const t = activityTable(activity.data.rows, network.bases, network.quote, 'fees')
        body =
          activity.data.total === 0 ? (
            <Empty title="No fees yet">Fees appear after your first filled order, DCA buy or swap.</Empty>
          ) : (
            <>
              <ServerTable head={t.head} rows={t.rows} hashes={activity.data.rows.map((r) => r.txHash)} chainId={network.chainId} page={activity.data.page} pages={activity.data.pages} total={activity.data.total} busy={activity.isFetching} onPage={setPageNo} />
              <div className="px-3 pb-3">
                <Notice>Protocol and flat keeper fees are paid in USDC out of the fill. Gas is the filling transaction's: the keeper pays it and the flat fee covers it. A dash means the chain logs cannot say, and a swap's fee is inside its price.</Notice>
              </div>
            </>
          )
        break
      }
      case 'positions':
        body = <PositionsTable network={network} orders={all} dcas={dcaList} fees={logList} />
        break
      case 'dca':
        body = <DcaTable network={network} dcas={dcaList.filter((d) => mine(d.base))} busy={tx.busy || gaslessBusy} onAction={(fn, id) => void act(fn === 'pauseDca' ? 'Pause plan' : fn === 'resumeDca' ? 'Resume plan' : 'Cancel plan', fn, id)} />
        break
    }
  }

  return (
    <Panel glass className={trade ? 'rounded-[22px] p-2' : 'p-3 sm:p-5'}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <div className="thin-scroll -mx-1 flex min-w-0 max-w-full gap-1 overflow-x-auto px-1 pb-0.5 max-lg:[&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Orders">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              aria-selected={tab === t.id}
              onClick={() => setTab(t.id)}
              className={clsx(
                'flex items-center gap-1.5 whitespace-nowrap rounded-full font-semibold',
                trade ? 'min-h-[32px] px-2.5 text-xs' : 'min-h-[40px] px-4 text-sm',
                tab === t.id ? 'bg-accent text-accent-ink' : 'bg-panel/60 text-mute hover:text-ink',
              )}
            >
              {t.label}
              {counts[t.id] ? <span className={clsx('num rounded-full px-1.5 text-[10px]', tab === t.id ? 'bg-white/20' : 'bg-raised text-ink')}>{counts[t.id]}</span> : null}
            </button>
          ))}
        </div>
        {trade && <TradeExtras network={network} symbol={trade.token.symbol} filterable={['open', 'dca', 'history'].includes(tab)} thisToken={thisToken} onThisToken={setThisToken} />}
      </div>
      <div className={clsx('overflow-hidden rounded-[18px] bg-panel', trade ? 'mt-2' : 'mt-3')}>{body}</div>
    </Panel>
  )
}

/** Beside the Trade page's tabs: narrow orders to the chart's token, free USDC, and the way to the Dashboard. */
function TradeExtras({ network, symbol, filterable, thisToken, onThisToken }: { network: NetworkConfig; symbol: string; filterable: boolean; thisToken: boolean; onThisToken: (v: boolean) => void }) {
  const account = useAccountSummary(network)
  const { setPage } = useSettings()
  const chip = 'min-h-[32px] rounded-full bg-panel/70 px-3 text-xs font-semibold'
  return (
    <div className="ml-auto flex items-center gap-1.5">
      {filterable && (
        <button type="button" onClick={() => onThisToken(!thisToken)} aria-pressed={thisToken} className={clsx(chip, thisToken ? 'bg-panel text-ink shadow-card' : 'text-mute hover:text-ink')}>
          {thisToken ? `Only ${symbol}` : 'All tokens'}
        </button>
      )}
      {account.connected && !account.loading && (
        <span className={clsx(chip, 'hidden items-center gap-1 text-mute 2xl:inline-flex')}>
          USDC <span className="num sensitive text-ink">{formatToken(account.available, network.quote.decimals, 2)}</span>
        </span>
      )}
      <button type="button" onClick={() => setPage('dashboard')} className={clsx(chip, 'hidden text-mute hover:text-ink 2xl:inline-block')}>
        Dashboard
      </button>
    </div>
  )
}

function PositionRow({ network, p, fees }: { network: NetworkConfig; p: Position; fees: bigint }) {
  const token = lookupToken(network, p.base)
  const oracle = useOracle(network, token)
  if (!token) return null
  const price = oracle.data?.status === 'ok' ? oracle.data.price18 : null
  const unreal = price !== null ? unrealizedQuote(p, price, token.decimals, network.quote.decimals) : null
  const q = (v: bigint) => `${v < 0n ? '-' : ''}${formatToken(v < 0n ? -v : v, network.quote.decimals, 2)} ${network.quote.symbol}`
  const tone = (v: bigint | null) => (v === null ? '' : v >= 0n ? 'text-up' : 'text-down')
  return (
    <tr className="border-b border-line/60 last:border-0">
      <td className="px-3 py-2.5">{token.symbol}</td>
      <td className="num px-3 py-2.5">{formatToken(p.quantity, token.decimals, 6)}</td>
      <td className="num px-3 py-2.5">{p.avgEntry18 > 0n ? formatPrice18(p.avgEntry18) : '-'}</td>
      <td className="num px-3 py-2.5">{price !== null ? formatPrice18(price) : 'No oracle'}</td>
      <td className={clsx('num px-3 py-2.5', tone(p.realizedQuote))}>{q(p.realizedQuote)}</td>
      <td className={clsx('num px-3 py-2.5', tone(unreal))}>{unreal !== null ? q(unreal) : '-'}</td>
      <td className="num px-3 py-2.5">{formatToken(fees, token.decimals, 6)} {token.symbol}</td>
    </tr>
  )
}

function PositionsTable({ network, orders, dcas, fees }: { network: NetworkConfig; orders: OrderView[]; dcas: DcaView[]; fees: { kind: string; id: bigint; keeperFee: bigint }[] }) {
  const positions = computePositions(orders, dcas, { base: (a) => lookupToken(network, a)?.decimals, quote: network.quote.decimals })
  if (positions.length === 0) return <Empty title="No positions yet">Positions come from orders and DCA plans filled through the order contract.</Empty>
  const feeFor = (base: string) => {
    let sum = 0n
    for (const l of fees) {
      if (l.kind === 'dca') {
        const d = dcas.find((x) => x.id === l.id)
        if (d?.base.toLowerCase() === base) sum += l.keeperFee
      } else {
        const o = orders.find((x) => x.id === l.id)
        if (o && o.base.toLowerCase() === base && o.side === Side.BUY) sum += l.keeperFee
      }
    }
    return sum
  }
  return (
    <>
      <div className="thin-scroll overflow-x-auto">
        <table className="w-full min-w-[720px] text-left text-xs">
          <thead>
            <tr className="border-b border-line text-mute">
              {['Token', 'Quantity', 'Avg. entry', 'Oracle price', 'Realized PnL', 'Unrealized PnL', 'Keeper fees (base)'].map((h) => (
                <th key={h} className="whitespace-nowrap px-3 py-2 font-medium">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {positions.map((p) => (
              <PositionRow key={p.base} network={network} p={p} fees={feeFor(p.base)} />
            ))}
          </tbody>
        </table>
      </div>
      <div className="px-3 pb-3">
        <Notice>Positions include only fills made through the order contract. Wallet swaps made elsewhere are not counted.</Notice>
      </div>
    </>
  )
}
