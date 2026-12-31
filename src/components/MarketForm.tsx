import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { usePublicClient } from 'wagmi'
import { ArrowUpDown, ChevronDown } from 'lucide-react'
import { erc20Abi, formatUnits, type Address } from 'viem'
import { Amount, gasTokenToUsdc } from '@/onchain-money'
import { AggregatorError, assertNotWorseThanShown, firmQuote, getAggregator, routeName } from '@/trading/aggregator'
import { useBackendHealth, useBalances } from '@/trading/hooks'
import { addLocalTrade } from '@/trading/localTrades'
import { reportSwap } from '@/trading/history'
import { formatPrice18, formatToken, pctDiff, parseTokenAmount, toInputString, WAD } from '@/trading/math'
import { Side } from '@/trading/types'
import { clearTradePrefill, useTradePrefill } from '@/trading/tradePrefill'
import { fmtUsd, priceFmt } from '@/trading/format'
import { useDebounced } from '@/lib/useDebounced'
import { Button, Notice, Row } from './ui'
import { AmountBox, balanceText, ConfirmModal, ConnectFirst, PercentRow, quickAmount, TokenChip, useEscrowFlow, type TradeCtx } from './TradeShared'

export function MarketForm({ ctx }: { ctx: TradeCtx }) {
  const { network, base, side, address, slippageBps, oracle, priceUsd, picker } = ctx
  const buy = side === Side.BUY
  const sellToken = buy ? network.quote : base
  const buyToken = buy ? base : network.quote
  const balances = useBalances(network, address)
  const balance = balances.data?.[sellToken.address.toLowerCase()]
  const health = useBackendHealth()
  const client = usePublicClient({ chainId: network.chainId })

  const [amount, setAmount] = useState('')
  // The amount an assistant's suggestion filled in, said once under the box until it is changed (or the coin or side is).
  const suggested = useTradePrefill(base.address)
  const [taken, setTaken] = useState(0)
  const [assisted, setAssisted] = useState('')
  const form = `${base.address}:${side}`
  if (suggested && suggested.nonce !== taken && (suggested.side === 'buy') === buy) {
    setTaken(suggested.nonce)
    if (suggested.amount !== undefined) {
      setAmount(suggested.amount)
      setAssisted(form)
    }
  }
  useEffect(() => {
    if (taken) clearTradePrefill(taken)
  }, [taken])
  const [confirm, setConfirm] = useState(false)
  // Which way round the price line reads: one base in USDC, or one USDC in base.
  const [flipped, setFlipped] = useState(false)
  const sellAmount = parseTokenAmount(amount, sellToken.decimals)
  // A quote is asked for once the box has been quiet for a moment, not for every key: each one asks several routers.
  const quoteAmount = parseTokenAmount(useDebounced(amount, 350), sellToken.decimals)
  const settled = quoteAmount === sellAmount
  const aggregator = getAggregator(network)
  const unavailable = aggregator.unavailableReason()
  const providersReady = health.data ? (health.data.gateway ? health.data.gateway.configured : health.data.zeroEx.configured) : true
  const keyMissing = aggregator.id === '0x' && !unavailable && !providersReady
  const backendDown = !unavailable && health.isError

  const price = useQuery({
    queryKey: ['swap-price', network.key, sellToken.address, buyToken.address, quoteAmount?.toString(), address, slippageBps],
    enabled: Boolean(quoteAmount && address && !unavailable && !keyMissing && !backendDown),
    staleTime: 8_000,
    refetchInterval: 12_000,
    retry: false,
    queryFn: () =>
      aggregator.price({ chainId: network.chainId, sellToken: sellToken.address, buyToken: buyToken.address, sellAmount: quoteAmount!, taker: address as Address, slippageBps }),
  })
  // Never a quote for a different amount than the one in the box: while it is still being typed there is none to act on.
  const q = settled ? price.data : undefined
  const waiting = !settled && Boolean(sellAmount && address && !keyMissing && !backendDown)
  const fee = q?.networkFeeNative ? gasTokenToUsdc(network.chainId, Amount.fromRaw(q.networkFeeNative, 18)).raw : null

  // Implied execution price (quote per whole base) vs the contract oracle, as a sanity check.
  let impliedVsOracle: number | null = null
  if (q && oracle) {
    const quoteAmt = buy ? q.sellAmount : q.buyAmount
    const baseAmt = buy ? q.buyAmount : q.sellAmount
    if (baseAmt > 0n) {
      const implied = (quoteAmt * WAD * 10n ** BigInt(base.decimals)) / (baseAmt * 10n ** BigInt(network.quote.decimals))
      impliedVsOracle = pctDiff(implied, oracle.price18)
    }
  }
  // Without an oracle, compare with the market price: how much less this swap gets (thin liquidity shows up here).
  let worseThanMarket: number | null = null
  if (q && !oracle && priceUsd) {
    const paid = Number(formatUnits(buy ? q.sellAmount : q.buyAmount, network.quote.decimals))
    const tokens = Number(formatUnits(buy ? q.buyAmount : q.sellAmount, base.decimals))
    if (paid > 0 && tokens > 0) worseThanMarket = buy ? paid / tokens / priceUsd - 1 : 1 - paid / tokens / priceUsd
  }
  const warning =
    impliedVsOracle !== null && Math.abs(impliedVsOracle) > 0.02
      ? 'This quote is more than 2% away from the oracle price.'
      : worseThanMarket !== null && worseThanMarket > 0.05
        ? `This swap gets about ${(worseThanMarket * 100).toFixed(0)}% less than the market price (thin liquidity). A smaller amount usually does better.`
        : null

  const flow = useEscrowFlow(network, sellToken, address, q?.allowanceSpender ?? undefined, sellAmount)

  const execute = async () => {
    if (!sellAmount || !address || !q) return
    const shown = q
    const ok = await flow.run('Swap', async () => {
      const req = { chainId: network.chainId, sellToken: sellToken.address, buyToken: buyToken.address, sellAmount, taker: address, slippageBps }
      // The best route now, unless it needs an approval other than the one just given for the route on screen.
      const firm = await firmQuote(aggregator, req, shown.provider, async (spender) => (client ? client.readContract({ address: sellToken.address, abi: erc20Abi, functionName: 'allowance', args: [address, spender] }) : 0n))
      if (!firm?.transaction) throw new AggregatorError('NO_ROUTE', 'No executable route right now.')
      assertNotWorseThanShown(shown, firm)
      const receipt = await flow.tx.send('Swap', { to: firm.transaction.to, data: firm.transaction.data, value: firm.transaction.value })
      void reportSwap(network.chainId, receipt.transactionHash)
      addLocalTrade({
        hash: receipt.transactionHash,
        chainId: network.chainId,
        time: Math.floor(Date.now() / 1000),
        side,
        baseSymbol: base.symbol,
        sellAmount: formatToken(sellAmount, sellToken.decimals, 6),
        sellSymbol: sellToken.symbol,
        minBuyAmount: formatToken(firm.minBuyAmount, buyToken.decimals, 6),
        buySymbol: buyToken.symbol,
      })
    })
    // The quote on screen is stale after a refusal or a failure: get the next one straight away.
    if (!ok) void price.refetch()
    if (ok) {
      setConfirm(false)
      setAmount('')
    }
  }

  if (unavailable) {
    return (
      <Notice tone="warn" title="Market swaps are unavailable here">
        {unavailable} Switch to Arc mainnet in the header to use swaps. No quote is shown because none exists.
      </Notice>
    )
  }

  const errMsg = settled && price.error instanceof Error ? price.error.message : null
  const overBalance = sellAmount !== null && balance !== undefined && sellAmount > balance
  const share = (percent: number) => {
    if (balance === undefined) return
    setAssisted('')
    setAmount(toInputString(quickAmount(balance, percent, sellToken, buy), sellToken.decimals))
  }

  // Dollar values beside the two amounts: USDC is taken at one dollar, the token at the market's price.
  const usdOf = (units: number | null, isQuote: boolean) => (units === null ? null : isQuote ? units : priceUsd ? units * priceUsd : null)
  const approx = (v: number | null) => `≈ ${fmtUsd(v ?? 0)}`
  const sellUnits = sellAmount !== null ? Number(formatUnits(sellAmount, sellToken.decimals)) : null
  const buyUnits = q ? Number(formatUnits(q.buyAmount, buyToken.decimals)) : null
  const quoteUnits = buy ? sellUnits : buyUnits
  const baseUnits = buy ? buyUnits : sellUnits
  const rate = q && quoteUnits && baseUnits ? quoteUnits / baseUnits : (priceUsd ?? null)

  const baseToken = picker ?? <TokenChip token={base} />
  const quoteToken = <TokenChip token={network.quote} />

  const label = !sellAmount ? 'Enter an amount' : overBalance ? `Not enough ${sellToken.symbol}` : (price.isFetching || waiting) && !q ? 'Getting a quote...' : `${buy ? 'Buy' : 'Sell'} ${base.symbol}`

  return (
    <div className="space-y-2">
      {keyMissing && (
        <Notice tone="warn" title="Quotes are unavailable">
          No swap route is set up on the server yet, so no price can be shown.
          {import.meta.env.DEV && ' Add ZEROEX_API_KEY to .env and restart the backend (`bun run server`).'}
        </Notice>
      )}
      {backendDown && (
        <Notice tone="warn" title="Quote service offline">
          Swaps are paused because the quote service is not answering. Try again in a moment.
          {import.meta.env.DEV && ' Start the backend with `bun run server`.'}
        </Notice>
      )}

      <AmountBox
        label="Pay with"
        value={amount}
        onChange={(v) => {
          setAmount(v)
          setAssisted('')
        }}
        token={buy ? quoteToken : baseToken}
        usd={approx(usdOf(sellUnits, buy))}
        balance={`Balance: ${balanceText(balance, sellToken.decimals)}`}
        error={amount && sellAmount === null ? 'Enter a valid amount' : overBalance ? 'Exceeds your balance' : null}
      />
      {assisted === form && amount !== '' && (
        <p className="px-1 text-xs text-brand" role="status">
          Filled by the assistant. Check the amount before you confirm.
        </p>
      )}
      <PercentRow disabled={balance === undefined} onPick={share} />
      <AmountBox
        label="Receive (estimate)"
        value={q ? formatToken(q.buyAmount, buyToken.decimals, 6) : price.isFetching || waiting ? '...' : ''}
        readOnly
        token={buy ? baseToken : quoteToken}
        usd={approx(usdOf(buyUnits, !buy))}
      />

      <button type="button" onClick={() => setFlipped((v) => !v)} className="num flex min-h-[24px] items-center gap-1.5 px-1 text-xs text-mute hover:text-ink">
        {rate ? (flipped ? `1 ${network.quote.symbol} ≈ ${priceFmt(1 / rate)} ${base.symbol}` : `1 ${base.symbol} ≈ ${priceFmt(rate)} ${network.quote.symbol}`) : `1 ${base.symbol} ≈ ... ${network.quote.symbol}`}
        <ArrowUpDown className="h-3 w-3" aria-hidden="true" />
        <span className="sr-only">Swap the price direction</span>
      </button>

      {errMsg ? (
        <p className="px-1 text-xs text-down">{errMsg}</p>
      ) : settled && price.isSuccess && !q ? (
        <p className="px-1 text-xs text-mute">No route has liquidity for this size. Try a smaller amount.</p>
      ) : null}

      {!address ? (
        <ConnectFirst />
      ) : (
        <Button variant={buy ? 'buy' : 'sell'} className="min-h-[46px] w-full" disabled={!q || overBalance} onClick={() => setConfirm(true)}>
          {label}
        </Button>
      )}

      {/* The quote's details, once there is an amount to describe. */}
      {sellAmount !== null && sellAmount > 0n && (
      <div className="rounded-2xl bg-panel/60 px-3 py-1.5">
        <Row dense label="Minimum received" value={q ? `${formatToken(q.minBuyAmount, buyToken.decimals, 6)} ${buyToken.symbol}` : '-'} />
        <Row dense label="Slippage" value={`${(slippageBps / 100).toFixed(2)}%`} />
        {oracle ? (
          <Row
            dense
            label="Vs oracle price"
            value={impliedVsOracle === null ? '-' : `${impliedVsOracle > 0 ? '+' : ''}${(impliedVsOracle * 100).toFixed(2)}%`}
            tone={impliedVsOracle !== null && Math.abs(impliedVsOracle) > 0.01 ? 'down' : undefined}
          />
        ) : (
          <Row
            dense
            label="Vs market price"
            value={worseThanMarket === null ? '-' : worseThanMarket <= 0 ? 'At or better' : `-${(worseThanMarket * 100).toFixed(2)}%`}
            tone={worseThanMarket !== null && worseThanMarket > 0.02 ? 'down' : undefined}
          />
        )}
        {q?.platformFee && (
          <Row dense label={`Platform fee (${(q.platformFee.bps / 100).toFixed(2)}%)`} value={`${formatToken(q.platformFee.amount, network.quote.decimals, 6)} ${network.quote.symbol}`} />
        )}
        <Row dense label="Network fee" value={fee === null ? '-' : fee === 0n ? '< 0.000001 USDC' : `${formatToken(fee, 6, 6)} USDC`} />
        {q?.provider && <Row dense label="Best route via" value={q.alternatives && q.alternatives.length > 1 ? `${routeName(q.provider)} (best of ${q.alternatives.length})` : routeName(q.provider)} />}
        <Row dense label="Route" value={q?.route.length ? q.route.map((r) => `${r.source} ${Number(r.proportionBps) / 100}%`).join(', ') : '-'} />
        {oracle && <Row dense label="Oracle price" value={formatPrice18(oracle.price18)} tone="mute" />}
        {q?.alternatives && q.alternatives.length > 1 && (
          <details className="group">
            <summary className="flex min-h-[28px] cursor-pointer list-none items-center justify-between text-xs text-mute hover:text-ink [&::-webkit-details-marker]:hidden">
              Compare {q.alternatives.length} routes
              <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" aria-hidden="true" />
            </summary>
            <ul className="pb-1">
              {q.alternatives.map((a) => (
                <li key={a.provider} className="flex min-h-[24px] items-center justify-between gap-3 text-xs">
                  <span className={a.provider === q.provider ? 'font-medium text-ink' : 'text-mute'}>
                    {routeName(a.provider)}
                    {a.provider === q.provider ? ' (used)' : ''}
                  </span>
                  <span className={a.provider === q.provider ? 'num font-medium text-ink' : 'num text-mute'}>
                    at least {formatToken(a.minBuyAmount, buyToken.decimals, 6)} {buyToken.symbol}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      )}

      <ConfirmModal
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`${buy ? 'Buy' : 'Sell'} ${base.symbol}`}
        rows={[
          ['Sell', `${amount} ${sellToken.symbol}`],
          ['Receive at least', q ? `${formatToken(q.minBuyAmount, buyToken.decimals, 6)} ${buyToken.symbol}` : '-'],
          ['Slippage', `${(slippageBps / 100).toFixed(2)}%`],
        ]}
        warnings={warning ? [warning] : undefined}
        needsApproval={flow.needsApproval}
        tokenSymbol={sellToken.symbol}
        step={flow.step}
        phase={flow.phase}
        confirmLabel="Swap"
        blocked={q ? undefined : 'The quote is no longer available, so nothing can be sent. Wait for a new quote, or close this.'}
        onConfirm={() => void execute()}
      />
    </div>
  )
}
