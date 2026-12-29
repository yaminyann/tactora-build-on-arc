import type { ReactNode } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { useQuery } from '@tanstack/react-query'
import { erc20Abi, type Address } from 'viem'
import { KYBER_CHAIN_ID, KYBER_LIMIT_ORDER, limitOrderAbi, orderPrice18, type KyberOrder } from '@/trading/kyberLimit'
import { useCancelKyberOrders, useKyberOrders } from '@/trading/useKyberLimit'
import { useNowSeconds } from '@/trading/hooks'
import { formatPrice18, formatToken } from '@/trading/math'
import { fmtDateTime } from '@/trading/format'
import type { NetworkConfig, TokenInfo } from '@/trading/networks'
import { lookupToken, Table, TxLink } from './OrderTables'
import { Badge, Button, Notice } from './ui'

/** The order's coin as the app knows it, else as KyberSwap describes it. */
function coin(network: NetworkConfig, address: Address, symbol: string, decimals: number): Pick<TokenInfo, 'symbol' | 'decimals'> {
  return lookupToken(network, address) ?? { symbol: symbol || `${address.slice(0, 6)}...`, decimals: decimals || 18 }
}

/** Both coins, and whether it buys or sells against USDC (an order made elsewhere can be coin for coin). */
function view(network: NetworkConfig, o: KyberOrder) {
  const quote = network.quote.address.toLowerCase()
  const pay = coin(network, o.makerAsset, o.makerSymbol, o.makerDecimals)
  const get = coin(network, o.takerAsset, o.takerSymbol, o.takerDecimals)
  const buy = o.makerAsset.toLowerCase() === quote ? true : o.takerAsset.toLowerCase() === quote ? false : null
  const base = buy === null ? null : buy ? get : pay
  const price = buy === null || !base ? null : orderPrice18(buy, o.makingAmount, o.takingAmount, base.decimals, network.quote.decimals)
  return {
    pay,
    get,
    pair: base ? `${base.symbol}/${network.quote.symbol}` : `${pay.symbol}/${get.symbol}`,
    type: buy === null ? 'Limit swap' : <span className={buy ? 'text-up' : 'text-down'}>{buy ? 'Limit buy' : 'Limit sell'}</span>,
    price: price === null ? '-' : formatPrice18(price),
  }
}

const amount = (v: bigint, t: Pick<TokenInfo, 'symbol' | 'decimals'>) => `${formatToken(v, t.decimals, 6)} ${t.symbol}`
const involves = (o: KyberOrder, token: string) => o.makerAsset.toLowerCase() === token.toLowerCase() || o.takerAsset.toLowerCase() === token.toLowerCase()

/**
 * What the wallet and the contract currently allow: an order stops filling when the balance or the approval runs short, or once
 * "cancel all" has raised the nonce, even while KyberSwap still lists it as open.
 */
function useFillability(network: NetworkConfig, owner: Address | undefined, orders: KyberOrder[]) {
  const client = usePublicClient({ chainId: network.chainId })
  const tokens = [...new Set(orders.map((o) => o.makerAsset.toLowerCase()))].sort() as Address[]
  return useQuery({
    queryKey: ['kyber-limit', 'fillable', owner, tokens.join(',')],
    enabled: Boolean(client && owner && tokens.length > 0 && network.chainId === KYBER_CHAIN_ID),
    refetchInterval: 30_000,
    queryFn: async () => {
      const [nonce, funds] = await Promise.all([
        client!.readContract({ address: KYBER_LIMIT_ORDER, abi: limitOrderAbi, functionName: 'nonce', args: [owner!] }),
        client!.multicall({
          contracts: tokens.flatMap((token) => [
            { address: token, abi: erc20Abi, functionName: 'balanceOf' as const, args: [owner!] as const },
            { address: token, abi: erc20Abi, functionName: 'allowance' as const, args: [owner!, KYBER_LIMIT_ORDER] as const },
          ]),
          allowFailure: false,
        }),
      ])
      return { nonce, funds: Object.fromEntries(tokens.map((t, i) => [t, { balance: funds[2 * i], allowance: funds[2 * i + 1] }])) }
    },
  })
}

export function KyberOpenOrders({ network, only }: { network: NetworkConfig; only?: string }) {
  const { address } = useAccount()
  const orders = useKyberOrders(network, address, 'open')
  const { cancel, cancelAll, busy } = useCancelKyberOrders(network, address)
  const now = useNowSeconds()
  const all = orders.data ?? []
  const checks = useFillability(network, address, all)
  const list = only ? all.filter((o) => involves(o, only)) : all

  if (orders.isError && !orders.data) return <div className="p-3"><Notice tone="warn" title="KyberSwap orders could not be read">The app will try again on its own.</Notice></div>
  if (list.length === 0) return null

  const state = (o: KyberOrder): ReactNode => {
    if (o.status === 'cancelling') return <Badge tone="warn">Cancelling</Badge>
    if (checks.data && o.nonce < checks.data.nonce) return <Badge tone="mute">Cancelled on chain</Badge>
    if (o.expiredAt && now >= o.expiredAt) return <Badge tone="mute">Expired</Badge>
    const funds = checks.data?.funds[o.makerAsset.toLowerCase()]
    const left = o.makingAmount - o.filledMakingAmount
    if (funds && funds.balance < left) return <Badge tone="warn">Balance too low</Badge>
    if (funds && funds.allowance < left) return <Badge tone="warn">Approval too low</Badge>
    return <Badge tone="up">{o.status === 'partially_filled' ? 'Partly filled' : 'Open'}</Badge>
  }

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-3">
        <h3 className="text-xs font-semibold">KyberSwap limit orders</h3>
        <Button variant="ghost" className="min-h-[30px] px-2 text-xs" disabled={busy !== null} loading={busy === 'all'} onClick={() => void cancelAll()} title="One transaction that stops every KyberSwap order of this wallet at once">
          Cancel all on chain
        </Button>
      </div>
      <Table
        head={['Pair', 'Type', 'Price', 'You pay', 'You receive', 'Filled', 'Status', 'Expires', '']}
        empty={{ title: 'No open orders', body: '' }}
        rows={list.map((o) => {
          const v = view(network, o)
          return [
            v.pair,
            v.type,
            v.price,
            amount(o.makingAmount, v.pay),
            amount(o.takingAmount, v.get),
            `${Number((o.filledMakingAmount * 100n) / o.makingAmount)}%`,
            state(o),
            o.expiredAt ? fmtDateTime(o.expiredAt) : '-',
            o.status === 'cancelling' ? (
              ''
            ) : (
              <Button key="c" variant="danger" className="min-h-[30px] px-2 text-xs" disabled={busy !== null} loading={busy === o.id} onClick={() => void cancel(o.id)}>
                Cancel
              </Button>
            ),
          ]
        })}
      />
    </div>
  )
}

export function KyberOrderHistory({ network, only }: { network: NetworkConfig; only?: string }) {
  const { address } = useAccount()
  const orders = useKyberOrders(network, address, 'closed')
  const list = (orders.data ?? []).filter((o) => !only || involves(o, only))
  if (orders.isError && !orders.data) return <div className="p-3"><Notice tone="warn" title="KyberSwap order history could not be read">The app will try again on its own.</Notice></div>
  if (list.length === 0) return null
  return (
    <div>
      <h3 className="px-3 pt-3 text-xs font-semibold">KyberSwap limit orders</h3>
      <Table
        head={['Pair', 'Type', 'Price', 'Paid', 'Received', 'Status', 'Created', 'Tx']}
        empty={{ title: 'No order history', body: '' }}
        rows={list.map((o) => {
          const v = view(network, o)
          return [
            v.pair,
            v.type,
            v.price,
            amount(o.filledMakingAmount, v.pay),
            amount(o.filledTakingAmount, v.get),
            <Badge key="s" tone={o.status === 'filled' ? 'up' : o.status === 'expired' ? 'warn' : 'mute'}>{o.status === 'filled' ? 'Filled' : o.status === 'expired' ? 'Expired' : 'Cancelled'}</Badge>,
            o.createdAt ? fmtDateTime(o.createdAt) : '-',
            <TxLink key="t" chainId={network.chainId} hash={o.txHashes[o.txHashes.length - 1]} />,
          ]
        })}
      />
    </div>
  )
}
