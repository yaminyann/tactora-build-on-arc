import { useMemo, useState } from 'react'
import { formatUnits } from 'viem'
import { fmtUsd } from '@/trading/format'
import { useContractState, useProtocolConfig } from '@/trading/admin'
import { afterSpendFees, contractMinimum, feeShareBps, fillGapBps, sellPriceNeeded } from '@/trading/fill'
import { useBalances } from '@/trading/hooks'
import { ordersAbi } from '@/trading/ordersAbi'
import { OrderType, ORDER_TYPE_LABEL, Side } from '@/trading/types'
import {
  baseForQuote,
  formatPrice18,
  formatToken,
  parsePrice18,
  parseTokenAmount,
  quoteForBase,
  toInputString,
} from '@/trading/math'
import { Button, Field, Notice, Row } from './ui'
import { AmountBox, balanceText, ConfirmModal, ConnectFirst, PercentRow, quickAmount, TokenChip, useEscrowFlow, type TradeCtx } from './TradeShared'

export type ConditionalKind = 'limit' | 'stop_loss' | 'take_profit' | 'stop_limit' | 'trailing' | 'oco'

const KIND_TYPE: Record<ConditionalKind, number> = {
  limit: OrderType.LIMIT,
  stop_loss: OrderType.STOP_LOSS,
  take_profit: OrderType.TAKE_PROFIT,
  stop_limit: OrderType.STOP_LIMIT,
  trailing: OrderType.TRAILING_STOP,
  oco: OrderType.OCO,
}

/** An order's expiry as the contract takes it. Read when the order is sent, never while the form is drawn. */
const expiresAt = (days: number) => Math.floor(Date.now() / 1000) + days * 86400

export function ConditionalForm({ ctx, kind }: { ctx: TradeCtx; kind: ConditionalKind }) {
  const { network, base, side, oracle, address, slippageBps, expiryDays, priceUsd, picker } = ctx
  const buy = side === Side.BUY
  const escrowToken = buy ? network.quote : base
  const balances = useBalances(network, address)
  // Fees come from the contract, so the line below stays true if the owner changes them.
  const protocol = useProtocolConfig(network)
  const contractState = useContractState(network)
  const keeperBps = protocol.data?.keeperFeeBps ?? contractState.data?.keeperFeeBps
  const platformBps = protocol.data?.platformFeeBps ?? 0
  const flatFee = protocol.data?.keeperFlatFee ?? 0n
  const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`
  const feeText =
    keeperBps === undefined
      ? 'Keeper pays gas and takes a fee from the output'
      : `Keeper pays gas and takes ${[flatFee > 0n ? `${formatToken(flatFee, network.quote.decimals, 6)} ${network.quote.symbol} flat` : '', keeperBps > 0 ? `${pct(keeperBps)} of output` : ''].filter(Boolean).join(' plus ') || 'no fee'}${platformBps > 0 ? `; protocol fee ${pct(platformBps)} in USDC` : ''}`
  const balance = balances.data?.[escrowToken.address.toLowerCase()]

  const [amount, setAmount] = useState('')
  const [p1, setP1] = useState('')
  const [p2, setP2] = useState('')
  const [trail, setTrail] = useState('5')
  const [confirm, setConfirm] = useState(false)

  const amountIn = parseTokenAmount(amount, escrowToken.decimals)
  const price = oracle?.price18 ?? 0n
  const first = parsePrice18(p1)
  const second = parsePrice18(p2)
  const trailBps = Math.round(Number(trail) * 100)

  const flow = useEscrowFlow(network, escrowToken, address, network.ordersAddress, amountIn)

  const labels = useMemo(() => {
    switch (kind) {
      case 'limit':
        return { a: buy ? 'Buy at or below' : 'Sell at or above', b: null }
      case 'stop_loss':
        return { a: 'Stop price (sell when price falls to)', b: null }
      case 'take_profit':
        return { a: 'Target price (sell when price rises to)', b: null }
      case 'stop_limit':
        return { a: 'Stop price', b: 'Limit price (worst acceptable fill)' }
      case 'oco':
        return { a: 'Stop-loss price', b: 'Take-profit price' }
      default:
        return { a: null, b: null }
    }
  }, [kind, buy])

  // Mirrors the contract's creation checks so the user sees the problem before signing.
  const problems: Record<string, string | null> = { a: null, b: null, trail: null, amount: null }
  if (amount && amountIn === null) problems.amount = 'Enter a valid amount'
  if (amountIn !== null && balance !== undefined && amountIn > balance) problems.amount = `Exceeds your ${escrowToken.symbol} balance`
  if (price > 0n) {
    if (kind === 'stop_loss' || kind === 'stop_limit') {
      if (p1 && first && first >= price) problems.a = 'Must be below the current oracle price'
    }
    if (kind === 'take_profit' && p1 && first && first <= price) problems.a = 'Must be above the current oracle price'
    if (kind === 'oco') {
      if (p1 && first && first >= price) problems.a = 'Stop must be below the current price'
      if (p2 && second && second <= price) problems.b = 'Take-profit must be above the current price'
    }
  }
  if (kind === 'stop_limit' && first && second && second > first) problems.b = 'Limit must not be above the stop price'
  if (kind === 'trailing' && (trailBps < 10 || trailBps > 5000)) problems.trail = 'Between 0.1% and 50%'
  if (p1 && !first) problems.a = 'Enter a valid price'
  if (p2 && !second) problems.b = 'Enter a valid price'

  const needA = kind !== 'trailing'
  const needB = kind === 'stop_limit' || kind === 'oco'
  const ready =
    amountIn !== null &&
    (!needA || first !== null) &&
    (!needB || second !== null) &&
    Object.values(problems).every((p) => p === null) &&
    price > 0n &&
    Boolean(network.ordersAddress)

  // Estimate at the user's execution price (or the oracle price when none applies).
  const execPrice = kind === 'stop_limit' ? (second ?? first) : kind === 'oco' ? first : (first ?? price)
  const estimate =
    amountIn && execPrice
      ? buy
        ? baseForQuote(amountIn, execPrice, base.decimals, network.quote.decimals)
        : quoteForBase(amountIn, execPrice, base.decimals, network.quote.decimals)
      : null
  const outToken = buy ? base : network.quote
  const fees = { platformBps, keeperBps: keeperBps ?? 0, flat: flatFee }
  // What the fees ask of the price on this order, so a small order is warned about before it is placed.
  const orderQuote = buy ? amountIn : estimate
  const gapBps = orderQuote !== null ? fillGapBps(buy, orderQuote, fees) : 0
  // A buy pays its fees out of the spend, so it receives a little less than the whole spend would buy.
  const expected = estimate !== null && buy && amountIn ? afterSpendFees(estimate, amountIn, fees) : estimate
  const floor = estimate !== null && amountIn ? contractMinimum({ orderType: KIND_TYPE[kind], buy, estimate, amountIn, slippageBps, fees }) : null

  // Limit, take-profit, stop-limit and the take-profit leg of an OCO order have a price of their own that the fill must reach.
  const target = kind === 'limit' || kind === 'take_profit' ? first : kind === 'stop_limit' || kind === 'oco' ? second : null
  const hasTarget = kind === 'limit' || kind === 'take_profit' || kind === 'stop_limit' || kind === 'oco'
  const hasFees = keeperBps !== undefined && (flatFee > 0n || platformBps > 0 || keeperBps > 0)
  const targetQuote = buy ? amountIn : amountIn && target ? quoteForBase(amountIn, target, base.decimals, network.quote.decimals) : null
  const targetGap = targetQuote !== null && targetQuote > 0n ? fillGapBps(buy, targetQuote, fees) : null
  const needed = !buy && target && targetGap !== null ? sellPriceNeeded(target, targetGap) : null
  const tooClose = kind === 'stop_limit' && needed !== null && first !== null && needed > first
  const shareOf = (units: string) => pct(feeShareBps(parseTokenAmount(units, network.quote.decimals) ?? 0n, fees))
  const targetName = kind === 'take_profit' || kind === 'oco' ? 'take-profit price' : 'limit price'

  const submit = async () => {
    if (!amountIn || !network.ordersAddress) return
    const expiry = expiresAt(expiryDays)
    const args = [
      {
        base: base.address,
        side,
        orderType: KIND_TYPE[kind],
        amountIn,
        triggerPrice: kind === 'trailing' ? 0n : (first ?? 0n),
        limitPrice: needB ? (second ?? 0n) : 0n,
        trailBps: kind === 'trailing' ? trailBps : 0,
        maxSlippageBps: slippageBps,
        expiry,
      },
    ] as const
    const ok = await flow.run('Create order', () => flow.tx.write('Create order', { address: network.ordersAddress!, abi: ordersAbi, functionName: 'createOrder', args }), { functionName: 'createOrder', args })
    if (ok) {
      setConfirm(false)
      setAmount('')
      setP1('')
      setP2('')
    }
  }

  const rows: [string, React.ReactNode][] = [
    ['Order', `${ORDER_TYPE_LABEL[KIND_TYPE[kind]]} ${buy ? 'buy' : 'sell'} ${base.symbol}`],
    ['Escrowed', `${amount} ${escrowToken.symbol}`],
    ...(kind === 'trailing' ? ([['Trailing distance', `${trail}%`]] as [string, string][]) : []),
    ...(first ? ([[labels.a ?? 'Price', `${p1} ${network.quote.symbol}`]] as [string, string][]) : []),
    ...(needB && second ? ([[labels.b ?? 'Price', `${p2} ${network.quote.symbol}`]] as [string, string][]) : []),
    ['Max slippage', `${(slippageBps / 100).toFixed(2)}%`],
    ['Expires', `${expiryDays} days`],
    ...(floor !== null ? ([['Contract minimum output', `${formatToken(floor, outToken.decimals, 6)} ${outToken.symbol}`]] as [string, string][]) : []),
  ]

  const warnings: string[] = []
  if (hasTarget && !buy && targetGap !== null && targetGap > 0) warnings.push(`This order fills only once the market beats your ${targetName} by the fees (about ${pct(targetGap)}) plus the pool's own fee and price impact.`)
  if (kind === 'stop_limit') warnings.push('A triggered stop-limit order is not guaranteed to fill. If the market is worse than your limit, it stays open until it expires.')
  if (kind === 'trailing') warnings.push('A keeper must record new price highs for the trailing stop to follow the market. Without one running, the stop can sit lower than expected.')
  warnings.push('Funds are escrowed in the order contract until it fills, you cancel, or it expires. You can cancel at any time.')

  const baseToken = picker ?? <TokenChip token={base} />
  const quoteToken = <TokenChip token={network.quote} />
  const inUnits = amountIn !== null ? Number(formatUnits(amountIn, escrowToken.decimals)) : null
  const inUsd = inUnits === null ? 0 : buy ? inUnits : inUnits * (priceUsd ?? 0)

  return (
    <div className="space-y-2">
      <AmountBox
        label={buy ? 'Spend' : 'Sell'}
        value={amount}
        onChange={setAmount}
        token={buy ? quoteToken : baseToken}
        usd={`≈ ${fmtUsd(inUsd)}`}
        balance={`Balance: ${balanceText(balance, escrowToken.decimals)}`}
        error={problems.amount}
      />
      <PercentRow disabled={balance === undefined} onPick={(p) => balance !== undefined && setAmount(toInputString(quickAmount(balance, p, escrowToken, buy), escrowToken.decimals))} />

      {needA && (
        <Field
          compact
          label={labels.a ?? ''}
          placeholder={price > 0n ? formatPrice18(price) : '0.00'}
          value={p1}
          onChange={(e) => setP1(e.target.value)}
          error={problems.a}
          right={network.quote.symbol}
          hint={price > 0n ? `Now ${formatPrice18(price)}` : undefined}
        />
      )}
      {needB && <Field compact label={labels.b ?? ''} placeholder="0.00" value={p2} onChange={(e) => setP2(e.target.value)} error={problems.b} right={network.quote.symbol} />}
      {kind === 'trailing' && <Field compact label="Trailing distance" type="number" step="0.1" value={trail} onChange={(e) => setTrail(e.target.value)} error={problems.trail} right="%" hint={price > 0n ? `Price now ${formatPrice18(price)}` : undefined} />}

      <AmountBox
        label="Receive (estimate)"
        value={expected !== null ? formatToken(expected, outToken.decimals, 6) : ''}
        readOnly
        token={buy ? baseToken : quoteToken}
      />

      <div className="rounded-2xl bg-panel/60 px-3 py-1.5">
        <Row dense label="Contract minimum" value={floor !== null ? `${formatToken(floor, outToken.decimals, 6)} ${outToken.symbol}` : '-'} />
        <Row dense label="Slippage" value={`${(slippageBps / 100).toFixed(2)}%`} />
        <Row dense label="Execution" value={feeText} tone="mute" />
      </div>

      {hasTarget && hasFees && (
        <Notice
          tone={tooClose ? 'warn' : 'info'}
          title={buy ? 'A touch of your limit may not fill' : kind === 'oco' ? 'The take-profit fills only past its price' : `Fills only past your ${targetName}`}
        >
          {buy ? (
            <>Fees come out of what you spend, so you receive a little less. The price still has to fall far enough to cover the pool's fee and price impact.</>
          ) : (
            <>
              Fees come out of your {network.quote.symbol}, so the market must beat your {targetName} by{' '}
              {needed !== null && targetGap !== null ? `about ${pct(targetGap)} (at least ${formatPrice18(needed)} ${network.quote.symbol})` : 'the fees'}, plus the pool's fee and price impact.
              {kind === 'stop_limit' && (tooClose ? ' Your limit is too close to the stop: the price would have to bounce back to fill it.' : ' Leave that much room below your stop.')}
            </>
          )}
          {flatFee > 0n && ` Small orders pay more: ${shareOf('1.2')} at 1.2 ${network.quote.symbol}${buy ? '' : ' (may not fill)'}, ${shareOf('5')} at 5 ${network.quote.symbol}.`}
        </Notice>
      )}
      {keeperBps !== undefined && gapBps > 0 && slippageBps < gapBps + 5 && (
        <Notice tone="warn" title="Slippage is lower than the fees">
          The fees (about {pct(gapBps)} of this order) come out of what you receive, so with a slippage limit of {pct(slippageBps)} this order may never fill. Raise the slippage in Settings, Trading, or use a larger order.
        </Notice>
      )}
      {kind === 'oco' && <Notice>One escrow, two exits: whichever price is hit first executes, and the other can never run.</Notice>}

      {!address ? (
        <ConnectFirst />
      ) : (
        <Button variant={buy ? 'buy' : 'sell'} className="min-h-[46px] w-full" disabled={!ready} onClick={() => setConfirm(true)}>
          {`Review ${ORDER_TYPE_LABEL[KIND_TYPE[kind]]} order`}
        </Button>
      )}

      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title="Confirm order"
        rows={rows}
        warnings={warnings}
        needsApproval={flow.needsApproval}
        tokenSymbol={escrowToken.symbol}
        step={flow.step}
        phase={flow.phase}
        confirmLabel="Create order"
        gasless={flow.gasless}
        onConfirm={() => void submit()}
      />
    </div>
  )
}
