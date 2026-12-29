import { useState, type ReactNode } from 'react'
import { formatUnits } from 'viem'
import { approvalFor, KYBER_LIMIT_ORDER, pastMarket, takingFor } from '@/trading/kyberLimit'
import { useOpenMaking, usePlaceKyberOrder } from '@/trading/useKyberLimit'
import { useAllowance, useBalances } from '@/trading/hooks'
import { fmtUsd } from '@/trading/format'
import { formatPrice18, formatToken, parsePrice18, parseTokenAmount, toInputString } from '@/trading/math'
import { Side } from '@/trading/types'
import { Button, Field, Notice, Row } from './ui'
import { AmountBox, balanceText, ConfirmModal, ConnectFirst, PercentRow, quickAmount, TokenChip, type TradeCtx } from './TradeShared'

/** Orders under this are often left unfilled: whoever fills one pays its network fee. */
const SMALL_ORDER_USD = 10

/**
 * A limit order for a coin without an on-chain price feed, placed in KyberSwap's order book: signed, not deposited.
 * A take-profit is the same order, sold above the market.
 */
export function KyberLimitForm({ ctx, takeProfit = false }: { ctx: TradeCtx; takeProfit?: boolean }) {
  const { network, base, side, address, expiryDays, priceUsd, picker } = ctx
  const buy = side === Side.BUY
  const pay = buy ? network.quote : base
  const get = buy ? base : network.quote
  const balances = useBalances(network, address)
  const balance = balances.data?.[pay.address.toLowerCase()]
  const allowance = useAllowance(network, pay.address, address, KYBER_LIMIT_ORDER)
  const openMaking = useOpenMaking(network, address, pay.address)
  const { place, step, phase } = usePlaceKyberOrder(network, address)

  const [amount, setAmount] = useState('')
  const [price, setPrice] = useState('')
  const [confirm, setConfirm] = useState(false)

  const makingAmount = parseTokenAmount(amount, pay.decimals)
  const price18 = parsePrice18(price)
  const market18 = priceUsd && priceUsd > 0 ? parsePrice18(priceUsd.toFixed(18)) : null
  const taking = makingAmount !== null && price18 !== null ? takingFor(buy, makingAmount, price18, base.decimals, network.quote.decimals) : null
  const past = price18 !== null && market18 !== null ? pastMarket(buy, price18, market18) : null
  const pct = (f: number) => `${(Math.abs(f) * 100).toFixed(1)}%`

  const problems: { amount: string | null; price: string | null } = { amount: null, price: null }
  if (amount && makingAmount === null) problems.amount = 'Enter a valid amount'
  if (makingAmount !== null && balance !== undefined && makingAmount > balance) problems.amount = `Exceeds your ${pay.symbol} balance`
  if (price && price18 === null) problems.price = 'Enter a valid price'
  // Past the market it would fill at once, at this price, and the trader would give the difference away.
  else if (past !== null && past > 0.01) problems.price = buy ? `${pct(past)} above the market: a market swap gets you more` : `${pct(past)} below the market: a market swap gets you more`
  else if (takeProfit && past !== null && past >= 0) problems.price = 'A take-profit sits above the market price'
  else if (taking === 0n) problems.price = 'This price gives nothing for this amount'

  const notionalUnits = makingAmount !== null && taking !== null ? (buy ? makingAmount : taking) : null
  const notional = notionalUnits === null ? null : Number(formatUnits(notionalUnits, network.quote.decimals))
  const short = makingAmount !== null && balance !== undefined && openMaking > 0n && makingAmount + openMaking > balance
  const needed = makingAmount !== null && balance !== undefined ? approvalFor(makingAmount, openMaking, balance) : null
  const needsApproval = needed !== null && (allowance.data ?? 0n) < needed
  const ready = Boolean(makingAmount && price18 && taking && taking > 0n && balance !== undefined && !problems.amount && !problems.price)

  const submit = async () => {
    if (!makingAmount || !taking || balance === undefined) return
    if (await place({ pay, get, makingAmount, takingAmount: taking, expiryDays, balance })) {
      setConfirm(false)
      setAmount('')
      setPrice('')
    }
  }

  const receive = taking !== null && taking > 0n ? `${formatToken(taking, get.decimals, 6)} ${get.symbol}` : '-'
  const rows: [string, ReactNode][] = [
    ['Order', `${takeProfit ? 'Take-profit' : 'Limit'} ${buy ? 'buy' : 'sell'} ${base.symbol}`],
    ['You pay', `${amount} ${pay.symbol}`],
    ['You receive', receive],
    ['Price', `${price} ${network.quote.symbol}`],
    ['Expires', `${expiryDays} days`],
    ['Where', 'KyberSwap order book'],
    ...(needsApproval && needed !== null ? ([['Approval', `${formatToken(needed, pay.decimals, 6)} ${pay.symbol}${openMaking > 0n ? ' (covers your open orders)' : ''}`]] as [string, string][]) : []),
  ]
  const warnings = [
    'Nothing is deposited: your coins stay in your wallet, and the order fills only while your balance and approval cover it.',
    'It fills when someone takes it at your price. It may fill in parts, or not at all.',
    'KyberSwap shows the order, your wallet address, the amounts and the price publicly.',
  ]

  const baseToken = picker ?? <TokenChip token={base} />
  const quoteToken = <TokenChip token={network.quote} />
  const inUnits = makingAmount !== null ? Number(formatUnits(makingAmount, pay.decimals)) : null
  const inUsd = inUnits === null ? 0 : buy ? inUnits : inUnits * (priceUsd ?? 0)

  return (
    <div className="space-y-2">
      <AmountBox
        label={buy ? 'Spend' : 'Sell'}
        value={amount}
        onChange={setAmount}
        token={buy ? quoteToken : baseToken}
        usd={`≈ ${fmtUsd(inUsd)}`}
        balance={`Balance: ${balanceText(balance, pay.decimals)}`}
        error={problems.amount}
      />
      <PercentRow disabled={balance === undefined} onPick={(p) => balance !== undefined && setAmount(toInputString(quickAmount(balance, p, pay, buy), pay.decimals))} />

      <Field
        compact
        label={buy ? 'Buy at or below' : 'Sell at or above'}
        placeholder={market18 ? formatPrice18(market18) : '0.00'}
        value={price}
        onChange={(e) => setPrice(e.target.value)}
        error={problems.price}
        right={network.quote.symbol}
        hint={market18 ? `Market ${formatPrice18(market18)}` : undefined}
      />

      <AmountBox label="Receive (at your price)" value={taking !== null && taking > 0n ? formatToken(taking, get.decimals, 6) : ''} readOnly token={buy ? baseToken : quoteToken} />

      <div className="rounded-2xl bg-panel/60 px-3 py-1.5">
        <Row dense label="Order book" value="KyberSwap" />
        <Row dense label="Your coins" value="Stay in your wallet" tone="mute" />
        <Row dense label="Expires" value={`${expiryDays} days`} />
      </div>

      {past !== null && past <= 0.01 && past > -0.002 && !problems.price && <Notice tone="warn">At the market price: this may fill right away.</Notice>}
      {!market18 && price && <Notice tone="warn">There is no market price to compare with. Check your price carefully.</Notice>}
      {notional !== null && notional > 0 && notional < SMALL_ORDER_USD && <Notice tone="warn">Small orders often stay unfilled: whoever fills one pays its network fee.</Notice>}
      {short && <Notice tone="warn">Your open KyberSwap orders already sell {pay.symbol}. Orders fill only while your balance covers them.</Notice>}
      {buy || takeProfit ? null : <Notice>A limit sell fills only at your price or better. It is not a stop-loss.</Notice>}

      {!address ? (
        <ConnectFirst />
      ) : (
        <Button variant={buy ? 'buy' : 'sell'} className="min-h-[46px] w-full" disabled={!ready} onClick={() => setConfirm(true)}>
          {`Review ${takeProfit ? 'take-profit' : buy ? 'limit buy' : 'limit sell'}`}
        </Button>
      )}

      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Confirm order"
        rows={rows}
        warnings={warnings}
        needsApproval={needsApproval}
        tokenSymbol={pay.symbol}
        approveLabel={openMaking > 0n ? `Approve ${pay.symbol}` : undefined}
        step={step}
        phase={phase}
        confirmLabel="Sign and place order"
        onConfirm={() => void submit()}
      />
    </div>
  )
}
