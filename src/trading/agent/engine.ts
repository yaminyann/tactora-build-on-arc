/**
 * Turns a parsed command into a checked plan and, once confirmed, runs it through the same contract calls
 * the forms use. Nothing here signs anything: every transaction goes to the connected wallet, which asks
 * for its own approval. The plan is built from live data (balances, oracle, quotes) so the confirmation
 * the user reads is the exact thing that will be sent.
 */
import { useCallback, useMemo } from 'react'
import { useAccount, usePublicClient } from 'wagmi'
import { useQueryClient } from '@tanstack/react-query'
import { erc20Abi, formatUnits, type Address, type Hex } from 'viem'
import type { NetworkConfig, TokenInfo } from '../networks'
import { useTokenList } from '../tokens'
import { useMainnetBoard, withMarket } from '../markets'
import { useAccountSummary } from '../account'
import { useTx } from '../tx'
import { RelayError, useGasless } from '../gasless'
import { rememberExit } from './pendingExits'
import { breakevenPrice18 } from './strategies'
import { matchesWhere, planBracket, planLadder, planReduce, planTwap, type StrategyDeps } from './strategyPlans'
import { useSettings } from '../settings'
import { useProtocolConfig } from '../admin'
import { activityTable, fetchActivity, type ActivityTable } from '../activity'
import { buildAllocationReport, buildFeeReport, buildPnlReport, buildVolumeReport, fetchPnl, type ReportContext, type ReportData } from '../report'
import { feeBreakdown, type PlanFees } from './fees'
import { contractMinimum } from '../fill'
import { tr, type Lang } from './lang'
import { AggregatorError, firmQuote, getAggregator, routeName } from '../aggregator'
import { readOracle, useBackendHealth } from '../hooks'
import { ordersAbi } from '../ordersAbi'
import { reportSwap } from '../history'
import { addLocalTrade } from '../localTrades'
import { applySlippage, baseForQuote, buysForDuration, formatPrice18, formatToken, parsePrice18, parseTokenAmount, quoteForBase } from '../math'
import { DCA_REASON, DCA_STATUS_LABEL, DcaStatus, FREQUENCIES, ORDER_REASON, ORDER_TYPE_LABEL, OrderType, Side, STATUS_LABEL, Status } from '../types'
import type { AgentScope } from '../agent-permission'
import type { Amount, Intent } from './parser'
import { HELP_LINES } from './parser'
import { findMarket, highLow, loadMarketBook } from './marketData'
import { compareAnswer, marketAnswer, marketsAnswer } from './marketAnswers'

export interface RunResult {
  summary: string
  hashes: Hex[]
}

export interface Plan {
  scope: AgentScope
  title: string
  /** The exact terms, shown for the user to check. */
  lines: [string, string][]
  warnings: string[]
  /** Size in USDC for the permission limits, or null when it cannot be priced. */
  valueUsdc: number | null
  /** Risk-reducing sell order (stop, take-profit, trailing, OCO): exempt from the spending limits, always asks for a yes. */
  protective?: boolean
  /** Protocol, flat keeper and keeper fees for the confirmation card, and whether they are large next to the slippage limit. */
  fees?: PlanFees
  builtAt: number
  run: (progress: (message: string) => void) => Promise<RunResult>
}

export type PlanResult = { ok: true; plan: Plan } | { ok: false; error: string }
export interface AnswerTable extends ActivityTable {
  page: number
  pages: number
  total: number
  kind: 'history' | 'fees' | 'data'
}
export type Answer = { lines: [string, string][]; text?: string; table?: AnswerTable; note?: string; report?: ReportData; /** The sentence the voice reads instead of the table or charts. */ spoken?: string }

const ADDRESS = /^0x[0-9a-fA-F]{40}$/
const usdcNumber = (raw: bigint, decimals: number) => Number(formatUnits(raw, decimals))
const fail = (error: string): PlanResult => ({ ok: false, error })

/** How many coins the answer to "what can I trade" lists. */
const TOKENS_SHOWN = 12

export function useAgentEngine(network: NetworkConfig) {
  const { address } = useAccount()
  const client = usePublicClient({ chainId: network.chainId })
  const tx = useTx(network)
  const { slippageBps, expiryDays } = useSettings()
  const tokens = useTokenList(network).tokens
  const board = useMainnetBoard()
  const qc = useQueryClient()
  const account = useAccountSummary(network)
  const protocol = useProtocolConfig(network)
  const health = useBackendHealth()
  const gasless = useGasless(network)
  const { data: protocolData, refetch: refetchProtocol } = protocol
  /**
   * The contract's fee settings, read now if they have not arrived yet. null means this contract cannot say (an older version
   * without protocolConfig), and then the card shows no fee breakdown at all: a zero must never stand in for "unknown".
   */
  const protocolNow = useCallback(async () => (protocolData !== undefined ? protocolData : ((await refetchProtocol()).data ?? null)), [protocolData, refetchProtocol])
  const q = network.quote

  const resolveToken = useCallback(
    (name: string): { token: TokenInfo } | { error: string } => {
      // The token list already holds exactly what can be traded.
      const all = tokens
      if (ADDRESS.test(name)) {
        const hit = all.find((t) => t.address.toLowerCase() === name.toLowerCase())
        return hit ? { token: hit } : { error: `That address is not in the ${network.label} token list.` }
      }
      if (name.toLowerCase() === q.symbol.toLowerCase()) return { error: `${q.symbol} is the currency you trade against. Pick another token.` }
      const hits = all.filter((t) => t.symbol.toLowerCase() === name.toLowerCase())
      if (hits.length === 1) return { token: hits[0] }
      if (hits.length > 1) return { error: `More than one token is called ${name}. Use its contract address:\n${hits.map((t) => `${t.symbol} ${t.address}`).join('\n')}` }
      const sample = all.slice(0, 5).map((t) => t.symbol).join(', ')
      return { error: `I do not know a token called "${name}" on ${network.label}. Tradable here: ${sample}${all.length > 5 ? ', ...' : ''}.` }
    },
    [network.label, tokens, q.symbol],
  )

  const balanceOf = useCallback(
    async (token: Address): Promise<bigint> => {
      if (!client || !address) return 0n
      return client.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [address] })
    },
    [client, address],
  )

  const resolveAmount = useCallback(
    async (amount: Amount, token: TokenInfo): Promise<{ value: bigint } | { error: string }> => {
      const balance = await balanceOf(token.address)
      let value: bigint | null
      if (amount.kind === 'all') value = balance
      else if (amount.kind === 'percent') value = (balance * BigInt(Math.round(amount.value * 100))) / 10_000n
      else value = parseTokenAmount(amount.value, token.decimals)
      if (value === null) return { error: `"${amount.kind === 'usdc' || amount.kind === 'token' ? amount.value : ''}" is not a valid ${token.symbol} amount (up to ${token.decimals} decimals).` }
      if (value <= 0n) return { error: `You have no ${token.symbol} to use.` }
      if (value > balance) return { error: `You only have ${formatToken(balance, token.decimals, 6)} ${token.symbol}.` }
      return { value }
    },
    [balanceOf],
  )

  /** Exact-amount approval, only when the allowance is short. */
  /** Whether a gasless run covers this escrow: the allowance is already enough, or the token takes a permit. */
  const gaslessCovers = useCallback(
    async (token: TokenInfo, orders: Address, amount: bigint): Promise<boolean> => {
      if (!gasless.ready || !client || !address) return false
      const have = await client.readContract({ address: token.address, abi: erc20Abi, functionName: 'allowance', args: [address, orders] }).catch(() => 0n)
      return have >= amount || (await gasless.supportsPermit(token.address))
    },
    [gasless, client, address],
  )

  const ensureAllowance = useCallback(
    async (token: TokenInfo, spender: Address, amount: bigint, progress: (m: string) => void, hashes: Hex[]) => {
      if (!client || !address) throw new Error('Connect a wallet first.')
      const have = await client.readContract({ address: token.address, abi: erc20Abi, functionName: 'allowance', args: [address, spender] })
      if (have >= amount) return
      progress(`Approve ${token.symbol} in your wallet…`)
      const r = await tx.write(`Approve ${token.symbol}`, { address: token.address, abi: erc20Abi, functionName: 'approve', args: [spender, amount] })
      hashes.push(r.transactionHash)
    },
    [client, address, tx],
  )

  /**
   * One call to the order contract. Signed and relayed when the gasless route covers it (no approval transaction, no network fee for the
   * trader), otherwise the approval and the wallet transaction as before. A relayer that is unavailable falls back to the normal route.
   */
  const callOrders = useCallback(
    async (
      label: string,
      orders: Address,
      call: { functionName: string; args: readonly unknown[] },
      escrow: { token: TokenInfo; amount: bigint } | null,
      progress: (message: string) => void,
      hashes: Hex[],
    ): Promise<void> => {
      if (gasless.ready && (escrow === null || (await gaslessCovers(escrow.token, orders, escrow.amount)))) {
        try {
          progress('Sign in your wallet. This one is gasless: Tactora sends it and pays the network fee.')
          const allowance = escrow && client && address ? await client.readContract({ address: escrow.token.address, abi: erc20Abi, functionName: 'allowance', args: [address, orders] }).catch(() => 0n) : 0n
          const receipt = await gasless.run(label, call, escrow ? { token: escrow.token.address, amount: escrow.amount, allowance } : null)
          hashes.push(receipt.transactionHash)
          return
        } catch (e) {
          if (!(e instanceof RelayError && e.fallback)) throw e
          progress('The gasless service is not available, so this goes through your wallet.')
        }
      }
      if (escrow) await ensureAllowance(escrow.token, orders, escrow.amount, progress, hashes)
      progress('Confirm in your wallet…')
      const receipt = await tx.write(label, { address: orders, abi: ordersAbi, ...call })
      hashes.push(receipt.transactionHash)
    },
    [gasless, gaslessCovers, client, address, ensureAllowance, tx],
  )

  // ---------- market swaps ----------
  const planSwap = useCallback(
    async (side: 'buy' | 'sell', tokenName: string, amount: Amount): Promise<PlanResult> => {
      if (!address) return fail('Connect your wallet first.')
      const r = resolveToken(tokenName)
      if ('error' in r) return fail(r.error)
      const base = r.token
      const agg = getAggregator(network)
      const unavailable = agg.unavailableReason()
      if (unavailable) return fail(`Market swaps are not available here. ${unavailable}`)

      const sellToken = side === 'buy' ? q : base
      const buyToken = side === 'buy' ? base : q
      const a = await resolveAmount(amount, sellToken)
      if ('error' in a) return fail(a.error)
      const sellAmount = a.value
      const req = { chainId: network.chainId, sellToken: sellToken.address, buyToken: buyToken.address, sellAmount, taker: address, slippageBps }

      let quote
      try {
        quote = await agg.price(req)
      } catch (e) {
        return fail(e instanceof Error ? e.message : 'The quote service did not answer.')
      }
      if (!quote) return fail(`No route has liquidity for ${formatToken(sellAmount, sellToken.decimals, 6)} ${sellToken.symbol}. Try a smaller amount.`)

      const lines: [string, string][] = [
        ['Action', `Market ${side} ${base.symbol}`],
        [side === 'buy' ? 'You spend' : 'You sell', `${formatToken(sellAmount, sellToken.decimals, 6)} ${sellToken.symbol}`],
        ['You receive (est.)', `${formatToken(quote.buyAmount, buyToken.decimals, 6)} ${buyToken.symbol}`],
        ['Minimum received', `${formatToken(quote.minBuyAmount, buyToken.decimals, 6)} ${buyToken.symbol}`],
        ['Max slippage', `${(slippageBps / 100).toFixed(2)}%`],
        ['Route', quote.provider ? routeName(quote.provider) : 'aggregator'],
      ]
      if (quote.platformFee) lines.push([`Platform fee (${(quote.platformFee.bps / 100).toFixed(2)}%)`, `${formatToken(quote.platformFee.amount, q.decimals, 6)} ${q.symbol}`])
      const valueUsdc = side === 'buy' ? usdcNumber(sellAmount, q.decimals) : usdcNumber(quote.buyAmount, q.decimals)
      const swapFee = quote.platformFee ? `${formatToken(quote.platformFee.amount, q.decimals, 6)} ${q.symbol}` : `0 ${q.symbol}`
      const swapFees: PlanFees = { protocol: swapFee, flat: `0 ${q.symbol}`, total: swapFee, keeperBps: 0, totalBps: quote.platformFee?.bps ?? 0, slippageBps, small: false }

      return {
        ok: true,
        plan: {
          scope: 'swap',
          title: `Market ${side} ${base.symbol}`,
          lines,
          warnings: [],
          valueUsdc,
          fees: swapFees,
          builtAt: Date.now(),
          run: async (progress) => {
            const hashes: Hex[] = []
            if (quote.allowanceSpender) await ensureAllowance(sellToken, quote.allowanceSpender, sellAmount, progress, hashes)
            progress('Getting a firm quote…')
            let firm
            try {
              firm = await firmQuote(agg, req, quote.provider, async (spender) => (client ? client.readContract({ address: sellToken.address, abi: erc20Abi, functionName: 'allowance', args: [address, spender] }) : 0n))
            } catch (e) {
              throw new Error(e instanceof AggregatorError ? e.message : 'Could not get a firm quote.')
            }
            if (!firm?.transaction) throw new Error('No executable route right now.')
            // The user confirmed a specific price. Do not send something clearly worse.
            if (firm.buyAmount < (quote.buyAmount * 995n) / 1000n) throw new Error('The price moved against you after the confirmation. Nothing was sent; ask again to get a fresh quote.')
            progress('Confirm the swap in your wallet…')
            const receipt = await tx.send('Swap', { to: firm.transaction.to, data: firm.transaction.data, value: firm.transaction.value })
            hashes.push(receipt.transactionHash)
            void reportSwap(network.chainId, receipt.transactionHash)
            addLocalTrade({
              hash: receipt.transactionHash,
              chainId: network.chainId,
              time: Math.floor(Date.now() / 1000),
              side: side === 'buy' ? Side.BUY : Side.SELL,
              baseSymbol: base.symbol,
              sellAmount: formatToken(sellAmount, sellToken.decimals, 6),
              sellSymbol: sellToken.symbol,
              minBuyAmount: formatToken(firm.minBuyAmount, buyToken.decimals, 6),
              buySymbol: buyToken.symbol,
            })
            return { summary: `${side === 'buy' ? 'Bought' : 'Sold'} ${base.symbol}. Minimum received ${formatToken(firm.minBuyAmount, buyToken.decimals, 6)} ${buyToken.symbol}.`, hashes }
          },
        },
      }
    },
    [address, resolveToken, network, q, slippageBps, resolveAmount, ensureAllowance, tx, client],
  )

  // ---------- conditional orders ----------
  const ordersReady = useCallback(
    async (base: TokenInfo): Promise<{ orders: Address; price18: bigint } | { error: string; noFeed?: boolean }> => {
      if (!network.ordersAddress) return { error: `Orders are not available on ${network.label}: the order contract is not set up. Market buys and sells still work.` }
      if (!client) return { error: 'No connection to the network.' }
      const o = await readOracle(client, network.ordersAddress, base.address)
      if (o.status === 'no-feed') return { error: `${base.symbol} has no price feed on the order contract, so it cannot be used for orders or DCA. A market swap still works.`, noFeed: true }
      if (o.status === 'unavailable') return { error: `The ${base.symbol} price is unavailable right now: ${o.message}` }
      if (o.status !== 'ok') return { error: 'The order contract is not set up.' }
      return { orders: network.ordersAddress, price18: o.price18 }
    },
    [network.ordersAddress, network.label, client],
  )

  const planOrder = useCallback(
    async (intent: Extract<Intent, { kind: 'limit' | 'stop_loss' | 'take_profit' | 'stop_limit' | 'trailing' | 'oco' }>): Promise<PlanResult> => {
      if (!address) return fail('Connect your wallet first.')
      const r = resolveToken(intent.token)
      if ('error' in r) return fail(r.error)
      const base = r.token
      const ready = await ordersReady(base)
      // Coins without a feed have their limit orders in KyberSwap's order book, placed from the Trade page.
      if ('noFeed' in ready && ready.noFeed && (intent.kind === 'limit' || intent.kind === 'take_profit'))
        return fail(`${base.symbol} has no price feed, so its ${intent.kind === 'limit' ? 'limit order' : 'take-profit'} goes through KyberSwap: open Trade, choose ${base.symbol}, and use ${intent.kind === 'limit' ? 'the Limit tab' : 'Take profit'}.`)
      if ('error' in ready) return fail(ready.error)
      const { orders, price18: now } = ready

      const buy = intent.kind === 'limit' && intent.side === 'buy'
      const escrow = buy ? q : base
      const a = await resolveAmount(intent.amount, escrow)
      if ('error' in a) return fail(a.error)
      const amountIn = a.value

      const p = (s: string) => parsePrice18(s)
      let first = 0n
      let second = 0n
      let trailBps = 0
      let orderType: number = OrderType.LIMIT
      const priceLines: [string, string][] = []
      const warnings: string[] = []
      const px = (v: bigint) => `${formatPrice18(v)} ${q.symbol}`

      switch (intent.kind) {
        case 'limit': {
          const v = p(intent.price)
          if (!v) return fail('That price is not valid.')
          first = v
          orderType = OrderType.LIMIT
          priceLines.push([buy ? 'Buy at or below' : 'Sell at or above', px(v)])
          if (buy ? v >= now : v <= now) warnings.push(`The price is already ${buy ? 'at or above' : 'at or below'} the current ${px(now)}, so this can fill as soon as a keeper picks it up.`)
          break
        }
        case 'stop_loss': {
          const v = p(intent.price)
          if (!v) return fail('That price is not valid.')
          if (v >= now) return fail(`A stop-loss must be below the current price (${px(now)}).`)
          first = v
          orderType = OrderType.STOP_LOSS
          priceLines.push(['Sells when price falls to', px(v)])
          break
        }
        case 'take_profit': {
          const v = p(intent.price)
          if (!v) return fail('That price is not valid.')
          if (v <= now) return fail(`A take-profit must be above the current price (${px(now)}).`)
          first = v
          orderType = OrderType.TAKE_PROFIT
          priceLines.push(['Sells when price rises to', px(v)])
          break
        }
        case 'stop_limit': {
          const s = p(intent.stop)
          const l = p(intent.limit)
          if (!s || !l) return fail('Those prices are not valid.')
          if (s >= now) return fail(`The stop price must be below the current price (${px(now)}).`)
          if (l > s) return fail('The limit price must not be above the stop price.')
          first = s
          second = l
          orderType = OrderType.STOP_LIMIT
          priceLines.push(['Activates at', px(s)], ['Worst acceptable price', px(l)])
          warnings.push('A triggered stop-limit is not guaranteed to fill. If the market is worse than your limit it stays open until it expires.')
          break
        }
        case 'trailing': {
          trailBps = Math.round(Number(intent.trailPct) * 100)
          if (trailBps < 10 || trailBps > 5000) return fail('The trailing distance must be between 0.1% and 50%.')
          orderType = OrderType.TRAILING_STOP
          priceLines.push(['Trails the peak by', `${intent.trailPct}%`])
          warnings.push('A keeper must record new highs for the trailing stop to follow the market.')
          break
        }
        case 'oco': {
          const s = p(intent.stop)
          const t = p(intent.take)
          if (!s || !t) return fail('Those prices are not valid.')
          if (s >= now) return fail(`The stop-loss must be below the current price (${px(now)}).`)
          if (t <= now) return fail(`The take-profit must be above the current price (${px(now)}).`)
          first = s
          second = t
          orderType = OrderType.OCO
          priceLines.push(['Stop-loss at', px(s)], ['Take-profit at', px(t)])
          break
        }
      }

      // The contract rejects dust. Say so before the wallet does.
      const valueQuote = buy ? amountIn : quoteForBase(amountIn, now, base.decimals, q.decimals)
      if (client) {
        const min = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'minOrderQuote' }).catch(() => 0n)
        if (min > 0n && valueQuote < min) return fail(`That is below the minimum order size of ${formatToken(min, q.decimals, 6)} ${q.symbol}.`)
      }

      const free = await gaslessCovers(escrow, orders, amountIn)
      const cfg = await protocolNow()
      const orderFees = cfg ? feeBreakdown({ value: valueQuote, platformBps: cfg.platformFeeBps, keeperBps: cfg.keeperFeeBps, flat: cfg.keeperFlatFee, slippageBps, decimals: q.decimals, symbol: q.symbol, buy }) : undefined
      const execPrice = intent.kind === 'stop_limit' ? second : intent.kind === 'oco' ? first : first || now
      const estimate = buy ? baseForQuote(amountIn, execPrice, base.decimals, q.decimals) : quoteForBase(amountIn, execPrice, base.decimals, q.decimals)
      const out = buy ? base : q
      const floor = contractMinimum({ orderType, buy, estimate, amountIn, slippageBps, fees: { platformBps: cfg?.platformFeeBps ?? 0, keeperBps: cfg?.keeperFeeBps ?? 0, flat: cfg?.keeperFlatFee ?? 0n } })
      const label = ORDER_TYPE_LABEL[orderType]
      const expiry = Math.floor(Date.now() / 1000) + expiryDays * 86400

      return {
        ok: true,
        plan: {
          scope: 'orders',
          title: `${label} ${buy ? 'buy' : 'sell'} ${base.symbol}`,
          lines: [
            ['Action', `${label} ${buy ? 'buy' : 'sell'} ${base.symbol}`],
            ['Escrowed now', `${formatToken(amountIn, escrow.decimals, 8)} ${escrow.symbol}`],
            ...priceLines,
            ['Current price', px(now)],
            ['Contract minimum output', `${formatToken(floor, out.decimals, 6)} ${out.symbol}`],
            ['Max slippage', `${(slippageBps / 100).toFixed(2)}%`],
            ['Expires', `${expiryDays} days`],
            ...(free ? ([['Network fee', 'Paid by Tactora (gasless: you sign, nothing is sent from your wallet)']] as [string, string][]) : []),
          ],
          warnings: [...warnings, 'Your funds are escrowed in the order contract until it fills, you cancel, or it expires. You can cancel at any time.'],
          valueUsdc: usdcNumber(valueQuote, q.decimals),
          fees: orderFees,
          protective: intent.kind !== 'limit',
          builtAt: Date.now(),
          run: async (progress) => {
            const hashes: Hex[] = []
            await callOrders('Create order', orders, { functionName: 'createOrder', args: [{ base: base.address, side: buy ? Side.BUY : Side.SELL, orderType, amountIn, triggerPrice: intent.kind === 'trailing' ? 0n : first, limitPrice: second, trailBps, maxSlippageBps: slippageBps, expiry }] }, { token: escrow, amount: amountIn }, progress, hashes)
            return { summary: `${label} order created. It runs when a keeper submits it, even with this tab closed.`, hashes }
          },
        },
      }
    },
    [address, resolveToken, ordersReady, q, resolveAmount, client, slippageBps, expiryDays, callOrders, gaslessCovers, protocolNow],
  )

  // ---------- DCA ----------
  const planDca = useCallback(
    async (intent: Extract<Intent, { kind: 'dca' }>): Promise<PlanResult> => {
      if (!address) return fail('Connect your wallet first.')
      const r = resolveToken(intent.token)
      if ('error' in r) return fail(r.error)
      const base = r.token
      const ready = await ordersReady(base)
      if ('error' in ready) return fail(ready.error)
      const perBuy = parseTokenAmount(intent.perBuy, q.decimals)
      if (!perBuy) return fail(`"${intent.perBuy}" is not a valid ${q.symbol} amount.`)
      const interval: number = FREQUENCIES.find((f) => f.id === intent.frequency)!.seconds
      const buys = buysForDuration(intent.days, interval)
      if (buys > 520) return fail(`That would be ${buys} buys. The most is 520; use a lower frequency or a shorter time.`)
      const total = perBuy * BigInt(buys)
      const balance = await balanceOf(q.address)
      if (total > balance) return fail(`The whole budget (${formatToken(total, q.decimals, 2)} ${q.symbol}) is escrowed now, but you have ${formatToken(balance, q.decimals, 2)}.`)
      const cap = intent.cap ? parsePrice18(intent.cap) : 0n
      if (intent.cap && !cap) return fail('The price cap is not valid.')

      const free = await gaslessCovers(q, ready.orders, total)
      const cfg = await protocolNow()
      const dcaFees = cfg ? feeBreakdown({ value: perBuy, platformBps: cfg.platformFeeBps, keeperBps: cfg.keeperFeeBps, flat: cfg.keeperFlatFee, slippageBps, decimals: q.decimals, symbol: q.symbol, buy: true }) : undefined
      return {
        ok: true,
        plan: {
          scope: 'dca',
          title: `DCA into ${base.symbol}`,
          lines: [
            ['Action', `Recurring buy of ${base.symbol}`],
            ['Per buy', `${formatToken(perBuy, q.decimals, 6)} ${q.symbol}`],
            ['Every', intent.frequency === 'hourly' ? 'hour' : intent.frequency === 'daily' ? 'day' : intent.frequency === 'weekly' ? 'week' : 'month (30 days)'],
            ['Number of buys', String(buys)],
            ['Budget escrowed now', `${formatToken(total, q.decimals, 6)} ${q.symbol}`],
            ['Price cap', cap ? `${formatPrice18(cap)} ${q.symbol}` : 'None'],
            ['Max slippage per buy', `${(slippageBps / 100).toFixed(2)}%`],
            ...(free ? ([['Network fee', 'Paid by Tactora (gasless: you sign, nothing is sent from your wallet)']] as [string, string][]) : []),
          ],
          warnings: ['The whole budget is escrowed in the order contract now. Each buy runs when a keeper submits it. You can pause, resume or cancel and withdraw the rest at any time.'],
          valueUsdc: usdcNumber(total, q.decimals),
          fees: dcaFees,
          builtAt: Date.now(),
          run: async (progress) => {
            const hashes: Hex[] = []
            await callOrders('Create DCA plan', ready.orders, { functionName: 'createDca', args: [base.address, perBuy, buys, interval, 0, slippageBps, cap ?? 0n] }, { token: q, amount: total }, progress, hashes)
            return { summary: `DCA plan created: ${buys} buys of ${formatToken(perBuy, q.decimals, 6)} ${q.symbol}.`, hashes }
          },
        },
      }
    },
    [address, resolveToken, ordersReady, q, balanceOf, slippageBps, callOrders, gaslessCovers, protocolNow],
  )

  // ---------- manage ----------
  const planManage = useCallback(
    (intent: Extract<Intent, { kind: 'cancel_order' | 'manage_dca' }>): PlanResult => {
      if (!address) return fail('Connect your wallet first.')
      if (!network.ordersAddress) return fail(`There is no order contract on ${network.label}.`)
      const orders = network.ordersAddress
      if (intent.kind === 'cancel_order') {
        const o = account.orders.find((x) => x.id === BigInt(intent.id))
        if (!o) return fail(`You have no order #${intent.id}. Type "orders" to list yours.`)
        if (o.status !== Status.OPEN) return fail(`Order #${intent.id} is not open any more.`)
        const t = tokens.find((x) => x.address.toLowerCase() === o.base.toLowerCase())
        return {
          ok: true,
          plan: {
            scope: 'manage',
            title: `Cancel order #${intent.id}`,
            lines: [
              ['Action', `Cancel ${ORDER_TYPE_LABEL[o.orderType]} ${o.side === Side.BUY ? 'buy' : 'sell'} ${t?.symbol ?? 'token'} #${intent.id}`],
              ['Refund', 'The escrowed amount returns to your wallet'],
            ],
            warnings: [],
            valueUsdc: 0,
            builtAt: Date.now(),
            run: async (progress) => {
              const hashes: Hex[] = []
              await callOrders('Cancel order', orders, { functionName: 'cancelOrder', args: [BigInt(intent.id)] }, null, progress, hashes)
              return { summary: `Order #${intent.id} cancelled and refunded.`, hashes }
            },
          },
        }
      }
      const d = account.dcas.find((x) => x.id === BigInt(intent.id))
      if (!d) return fail(`You have no DCA plan #${intent.id}. Type "orders" to list yours.`)
      const live = d.status === DcaStatus.ACTIVE || d.status === DcaStatus.PAUSED
      if (!live) return fail(`DCA plan #${intent.id} has ended.`)
      if (intent.action === 'pause' && d.status !== DcaStatus.ACTIVE) return fail(`DCA plan #${intent.id} is not active.`)
      if (intent.action === 'resume' && d.status !== DcaStatus.PAUSED) return fail(`DCA plan #${intent.id} is not paused.`)
      const fn = intent.action === 'pause' ? 'pauseDca' : intent.action === 'resume' ? 'resumeDca' : 'cancelDca'
      return {
        ok: true,
        plan: {
          scope: 'manage',
          title: `${intent.action[0].toUpperCase()}${intent.action.slice(1)} DCA #${intent.id}`,
          lines: [
            ['Action', `${intent.action[0].toUpperCase()}${intent.action.slice(1)} DCA plan #${intent.id}`],
            ...(intent.action === 'cancel' ? ([['Refund', `${formatToken(d.budgetRemaining, q.decimals, 6)} ${q.symbol} returns to your wallet`]] as [string, string][]) : []),
          ],
          warnings: [],
          valueUsdc: 0,
          builtAt: Date.now(),
          run: async (progress) => {
            const hashes: Hex[] = []
            await callOrders(`${intent.action} DCA`, orders, { functionName: fn, args: [BigInt(intent.id)] }, null, progress, hashes)
            return { summary: `DCA plan #${intent.id} ${intent.action === 'cancel' ? 'cancelled' : intent.action === 'pause' ? 'paused' : 'resumed'}.`, hashes }
          },
        },
      }
    },
    [address, network.ordersAddress, network.label, tokens, account.orders, account.dcas, q, callOrders],
  )

  /** Cancels every open order and/or live DCA plan, one wallet confirmation per item. The escrow of each returns to the wallet. */
  const planCancelAll = useCallback(
    (intent: Extract<Intent, { kind: 'cancel_all' }>): PlanResult => {
      if (!address) return fail('Connect your wallet first.')
      if (!network.ordersAddress) return fail(`There is no order contract on ${network.label}.`)
      const orders = network.ordersAddress
      const w = intent.where
      const wantedPrice = w?.price ? parsePrice18(w.price) : null
      const symbolFor = (a: string) => tokens.find((x) => x.address.toLowerCase() === a.toLowerCase())?.symbol
      const refFor = (a: string): bigint | null => {
        if (wantedPrice) return wantedPrice
        const o = account.prices[a.toLowerCase()]
        return o?.status === 'ok' ? o.price18 : null
      }
      const openOrders = intent.scope === 'dca' ? [] : account.orders.filter((o) => o.status === Status.OPEN && (!w || matchesWhere(o, w, refFor(o.base), symbolFor(o.base))))
      const livePlans = intent.scope === 'orders' ? [] : account.dcas.filter((d) => d.status === DcaStatus.ACTIVE || d.status === DcaStatus.PAUSED)
      const count = openOrders.length + livePlans.length
      if (count === 0) return fail(w ? `No open ${w.type === 'limit' ? 'limit ' : ''}orders are priced ${w.relation} ${w.price ? w.price : 'the current price'}${w.token ? ` for ${w.token}` : ''}.` : 'You have nothing open to cancel.')
      if (count > 25) return fail(`That is ${count} items, and each needs its own wallet confirmation. Cancel them in smaller groups, for example "cancel order 12".`)
      const refund = livePlans.reduce((a, d) => a + d.budgetRemaining, 0n)
      const symbolOf = (a: string) => tokens.find((x) => x.address.toLowerCase() === a.toLowerCase())?.symbol ?? 'token'
      return {
        ok: true,
        plan: {
          scope: 'manage',
          title: w ? `Cancel ${w.type === 'limit' ? 'limit ' : ''}orders ${w.relation} ${w.price ?? 'market'}` : 'Cancel everything open',
          lines: [
            ['Action', `Cancel ${openOrders.length} order${openOrders.length === 1 ? '' : 's'} and ${livePlans.length} DCA plan${livePlans.length === 1 ? '' : 's'}`],
            ...openOrders.slice(0, 8).map((o): [string, string] => [`Order #${o.id}`, `${ORDER_TYPE_LABEL[o.orderType]} ${o.side === Side.BUY ? 'buy' : 'sell'} ${symbolOf(o.base)}`]),
            ...livePlans.slice(0, 8).map((d): [string, string] => [`DCA #${d.id}`, `${symbolOf(d.base)}, ${formatToken(d.budgetRemaining, q.decimals, 4)} ${q.symbol} left`]),
            ...(refund > 0n ? ([['DCA budget returned', `${formatToken(refund, q.decimals, 6)} ${q.symbol}`]] as [string, string][]) : []),
          ],
          warnings: [`Your wallet will ask you to confirm ${count} separate transaction${count === 1 ? '' : 's'}. If you reject one, the rest stop and what was already cancelled stays cancelled.`],
          valueUsdc: 0,
          builtAt: Date.now(),
          run: async (progress) => {
            const hashes: Hex[] = []
            let n = 0
            for (const o of openOrders) {
              progress(`Cancel ${++n} of ${count}…`)
              await callOrders('Cancel order', orders, { functionName: 'cancelOrder', args: [o.id] }, null, progress, hashes)
            }
            for (const d of livePlans) {
              progress(`Cancel ${++n} of ${count}…`)
              await callOrders('Cancel DCA', orders, { functionName: 'cancelDca', args: [d.id] }, null, progress, hashes)
            }
            return { summary: `Cancelled ${count} item${count === 1 ? '' : 's'} and refunded the escrow.`, hashes }
          },
        },
      }
    },
    [address, network.ordersAddress, network.label, account.orders, account.dcas, account.prices, tokens, q, callOrders],
  )

  // ---------- strategies: bracket, TWAP, ladder, close part and move the stop ----------
  const strategyDeps = useMemo<StrategyDeps>(
    () => ({
      quote: q,
      address,
      slippageBps,
      expiryDays,
      resolveToken,
      resolveAmount,
      balanceOf,
      ordersReady,
      gaslessCovers,
      callOrders,
      limits: async () => {
        const cfg = await protocolNow()
        let minOrder = cfg?.minOrderQuote ?? 0n
        if (!cfg && client && network.ordersAddress) minOrder = await client.readContract({ address: network.ordersAddress, abi: ordersAbi, functionName: 'minOrderQuote' }).catch(() => 0n)
        return { minInterval: cfg?.minDcaInterval ?? 3600, maxBuys: cfg?.maxDcaBuys ?? 520, minOrder }
      },
      planSwap,
      openOrders: () => account.orders,
      breakeven: async (base) => {
        if (!address) return null
        try {
          const pnl = await fetchPnl(network.chainId, address)
          const pos = pnl.positions.find((p) => p.base.toLowerCase() === base.address.toLowerCase())
          return pos ? breakevenPrice18(BigInt(pos.qty), BigInt(pos.cost), base.decimals, q.decimals) : null
        } catch {
          return null
        }
      },
      lastOrderId: async (orders) => {
        if (!client || !address) return null
        const ids = await client.readContract({ address: orders, abi: ordersAbi, functionName: 'getOrderIds', args: [address] }).catch(() => [] as readonly bigint[])
        return ids.length > 0 ? ids[ids.length - 1] : null
      },
      rememberExit,
    }),
    [q, address, slippageBps, expiryDays, resolveToken, resolveAmount, balanceOf, ordersReady, gaslessCovers, callOrders, protocolNow, client, network.ordersAddress, network.chainId, planSwap, account.orders],
  )

  const planFor = useCallback(
    async (intent: Intent): Promise<PlanResult> => {
      // These pick from your orders and plans: before they are read, "not found" or "nothing to cancel" would be a guess.
      const picksFromAccount = intent.kind === 'cancel_order' || intent.kind === 'manage_dca' || intent.kind === 'cancel_all' || intent.kind === 'reduce'
      if (picksFromAccount && address && account.loading) return fail(tr('en', 'stillReading'))
      switch (intent.kind) {
        case 'swap':
          return planSwap(intent.side, intent.token, intent.amount)
        case 'limit':
        case 'stop_loss':
        case 'take_profit':
        case 'stop_limit':
        case 'trailing':
        case 'oco':
          return planOrder(intent)
        case 'dca':
          return planDca(intent)
        case 'cancel_order':
        case 'manage_dca':
          return planManage(intent)
        case 'cancel_all':
          return planCancelAll(intent)
        case 'bracket':
          return planBracket(intent, strategyDeps)
        case 'twap':
          return planTwap(intent, strategyDeps)
        case 'ladder':
          return planLadder(intent, strategyDeps)
        case 'reduce':
          return planReduce(intent, strategyDeps)
        default:
          return fail('That is not an action.')
      }
    },
    [planSwap, planOrder, planDca, planManage, planCancelAll, strategyDeps, address, account.loading],
  )

  /** A read that throws (a rate-limited RPC, an unreachable price service) must end in a reply, never in silence. */
  const buildPlan = useCallback(
    async (intent: Intent): Promise<PlanResult> => {
      try {
        return await planFor(intent)
      } catch (e) {
        console.error(e)
        return fail(tr('en', 'readFailed'))
      }
    },
    [planFor],
  )

  /** Read-only commands: answered at once, nothing to confirm. */
  const answerFor = useCallback(
    async (intent: Intent, lang: Lang = 'en'): Promise<Answer> => {
      if (intent.kind === 'help') return { lines: HELP_LINES, text: 'Here is what I understand. I always read an action back and wait for your yes before anything is sent.' }
      // Everything below that reads your account must not answer "0" or "none" for something not read yet.
      const readsAccount = ['balance', 'orders', 'order_info', 'why', 'holding', 'dcas', 'allocation'].includes(intent.kind)
      if (readsAccount && address && account.loading) return { lines: [], text: tr(lang, 'stillReading') }
      if (intent.kind === 'balance') {
        if (!address) return { lines: [], text: tr(lang, 'connectBalance') }
        const lines: [string, string][] = [[tr(lang, 'accountValue'), `${formatToken(account.total, q.decimals, 2)} ${q.symbol}`], [tr(lang, 'available'), `${formatToken(account.available, q.decimals, 2)} ${q.symbol}`], [tr(lang, 'inOrders'), `${formatToken(account.locked, q.decimals, 2)} ${q.symbol}`]]
        for (const r of account.rows) if (r.token.address !== q.address && r.available + r.locked > 0n) lines.push([r.token.symbol, formatToken(r.available + r.locked, r.token.decimals, 8)])
        return { lines }
      }
      if (intent.kind === 'orders') {
        if (!address) return { lines: [], text: tr(lang, 'connectOrders') }
        const sym = (a: string) => tokens.find((t) => t.address.toLowerCase() === a.toLowerCase())
        const open = account.orders.filter((o) => o.status === Status.OPEN)
        const plans = account.dcas.filter((d) => d.status === DcaStatus.ACTIVE || d.status === DcaStatus.PAUSED)
        const lines: [string, string][] = []
        for (const o of open) {
          const t = sym(o.base)
          const when = o.orderType === OrderType.OCO ? `stop ${formatPrice18(o.triggerPrice)} / take ${formatPrice18(o.limitPrice)}` : o.orderType === OrderType.TRAILING_STOP ? `trail ${o.trailBps / 100}%` : `trigger ${formatPrice18(o.triggerPrice)}`
          lines.push([`Order #${o.id}`, `${ORDER_TYPE_LABEL[o.orderType]} ${o.side === Side.BUY ? 'buy' : 'sell'} ${t?.symbol ?? '?'}, ${when}`])
        }
        for (const d of plans) lines.push([`DCA #${d.id}`, `${sym(d.base)?.symbol ?? '?'}, ${formatToken(d.amountPerBuy, q.decimals, 4)} ${q.symbol} each, ${d.status === DcaStatus.PAUSED ? 'paused' : 'active'}, ${formatToken(d.budgetRemaining, q.decimals, 4)} left`])
        return lines.length ? { lines } : { lines: [], text: tr(lang, 'noOrders') }
      }
      if (intent.kind === 'price') {
        const r = resolveToken(intent.token)
        if ('error' in r) {
          // Not tradable here, but it may be a market on Arc: answer with its real market data instead of a dead end.
          const book = await loadMarketBook(qc)
          const row = findMarket(book.rows, intent.token)
          return row ? marketAnswer(row, await highLow(row), network) : { lines: [], text: r.error }
        }
        const lines: [string, string][] = []
        if (client && network.ordersAddress) {
          const o = await readOracle(client, network.ordersAddress, r.token.address)
          if (o.status === 'ok') lines.push(['Oracle price', `${formatPrice18(o.price18)} ${q.symbol}`])
        }
        const agg = getAggregator(network)
        if (!agg.unavailableReason() && address) {
          try {
            const sellAmount = 10n * 10n ** BigInt(q.decimals)
            const quote = await agg.price({ chainId: network.chainId, sellToken: q.address, buyToken: r.token.address, sellAmount, taker: address, slippageBps })
            if (quote && quote.buyAmount > 0n) lines.push([`Swap price (10 ${q.symbol})`, `${formatPrice18((quote.sellAmount * 10n ** 18n * 10n ** BigInt(r.token.decimals)) / (quote.buyAmount * 10n ** BigInt(q.decimals)))} ${q.symbol}`])
          } catch {
            /* the quote service is optional here */
          }
        }
        return lines.length ? { lines, text: `${r.token.symbol} / ${q.symbol}` } : { lines: [], text: tr(lang, 'noPrice', { symbol: r.token.symbol }) }
      }
      const sym = (a: string) => tokens.find((t) => t.address.toLowerCase() === a.toLowerCase())?.symbol ?? '?'
      const when = (unix: number) => (unix > 0 ? new Date(unix * 1000).toLocaleString() : 'none')
      if (intent.kind === 'order_info') {
        if (!address) return { lines: [], text: tr(lang, 'connectOrders') }
        const o = account.orders.find((x) => x.id === BigInt(intent.id))
        if (!o) return { lines: [], text: tr(lang, 'orderNotFound', { id: intent.id }) }
        const t = tokens.find((x) => x.address.toLowerCase() === o.base.toLowerCase())
        const spendDecimals = o.side === Side.BUY ? q.decimals : (t?.decimals ?? 18)
        const trigger = o.orderType === OrderType.OCO ? `stop ${formatPrice18(o.triggerPrice)} / take ${formatPrice18(o.limitPrice)}` : o.orderType === OrderType.TRAILING_STOP ? `trail ${o.trailBps / 100}%` : `${formatPrice18(o.triggerPrice)} ${q.symbol}`
        const lines: [string, string][] = [
          ['Type', `${ORDER_TYPE_LABEL[o.orderType]} ${o.side === Side.BUY ? 'buy' : 'sell'} ${t?.symbol ?? '?'}`],
          ['Status', STATUS_LABEL[o.status] ?? String(o.status)],
          ['Escrowed', `${formatToken(o.amountIn, spendDecimals, 8)} ${o.side === Side.BUY ? q.symbol : (t?.symbol ?? '')}`],
          ['Trigger', trigger],
        ]
        if (o.orderType === OrderType.STOP_LIMIT) lines.push(['Limit price', `${formatPrice18(o.limitPrice)} ${q.symbol}`])
        if (o.livePrice && o.livePrice > 0n) lines.push(['Oracle price now', `${formatPrice18(o.livePrice)} ${q.symbol}`])
        if (o.status === Status.OPEN && o.reasonCode !== undefined) lines.push(['Right now', ORDER_REASON[o.reasonCode] ?? 'Unknown'])
        lines.push(['Max slippage', `${(o.maxSlippageBps / 100).toFixed(2)}%`], ['Created', when(o.createdAt)], ['Expires', when(o.expiry)])
        if (o.status === Status.EXECUTED) lines.push(['Filled at', `${formatPrice18(o.executionPrice)} ${q.symbol}`], ['Filled on', when(o.executedAt)])
        return { lines, text: `Order #${o.id}`, spoken: `Order ${o.id} is ${(STATUS_LABEL[o.status] ?? '').toLowerCase()}.` }
      }
      if (intent.kind === 'why') {
        if (!address) return { lines: [], text: tr(lang, 'connectOrders') }
        const open = account.orders.filter((o) => o.status === Status.OPEN && (intent.id === undefined || o.id === BigInt(intent.id)))
        const plans = account.dcas.filter((d) => d.status === DcaStatus.ACTIVE && (intent.id === undefined || (!open.length && d.id === BigInt(intent.id))))
        if (intent.id !== undefined && !open.length && !plans.length) return { lines: [], text: tr(lang, 'orderNotFound', { id: intent.id }) }
        if (!open.length && !plans.length) return { lines: [], text: tr(lang, 'noOrders') }
        const lines: [string, string][] = [
          ...open.map((o): [string, string] => [`Order #${o.id} ${sym(o.base)}`, o.reasonCode === undefined ? 'Reading its state…' : `${ORDER_REASON[o.reasonCode] ?? 'Unknown'}${o.livePrice && o.livePrice > 0n ? `, oracle ${formatPrice18(o.livePrice)} vs trigger ${formatPrice18(o.triggerPrice)}` : ''}`]),
          ...plans.map((d): [string, string] => [`DCA #${d.id} ${sym(d.base)}`, d.reasonCode === undefined ? `Next buy ${when(d.nextExecution)}` : (DCA_REASON[d.reasonCode] ?? 'Unknown')]),
        ]
        return { lines, text: tr(lang, 'whyTitle'), note: tr(lang, 'whyNote') }
      }
      if (intent.kind === 'tokens') {
        // The same coins as the Trade page lists (those with a market), the busiest first; the rest stay in the token picker there.
        const volume = new Map((board.data?.markets ?? []).map((m) => [m.token.toLowerCase(), m.volume24hUsd]))
        const rank = (t: (typeof tokens)[number]) => (t.referenceProduct ? Number.MAX_VALUE : (volume.get(t.address.toLowerCase()) ?? 0))
        const listed = withMarket(tokens, board.data).sort((a, b) => rank(b) - rank(a))
        const lines: [string, string][] = listed.slice(0, TOKENS_SHOWN).map((t): [string, string] => {
          const o = account.prices[t.address.toLowerCase()]
          return [t.symbol, o?.status === 'ok' ? `${t.name}, oracle ${formatPrice18(o.price18)} ${q.symbol}` : t.name]
        })
        return lines.length ? { lines, text: tr(lang, 'tokensTitle', { n: listed.length, network: network.label }), note: listed.length > TOKENS_SHOWN ? tr(lang, 'tokensMore', { n: listed.length - TOKENS_SHOWN }) : undefined } : { lines: [], text: tr(lang, 'tokensNone') }
      }
      if (intent.kind === 'status') {
        const h = health.data
        if (!h) return { lines: [], text: tr(lang, 'statusDown') }
        const ago = (ms: number | null) => (ms ? `${Math.max(0, Math.round((Date.now() - ms) / 1000))} s ago` : 'not yet')
        const lines: [string, string][] = [
          ['Network', network.label],
          ['Backend', h.ok ? 'Running' : 'Problem'],
          ['Keeper', h.keeper.enabled ? (h.keeper.running ? `Running, last check ${ago(h.keeper.lastTick)}` : 'Not running') : 'Off'],
          ['Quotes', (h.gateway ? h.gateway.configured : h.zeroEx.configured) ? 'Available' : 'Not available'],
        ]
        if (h.indexer) lines.push(['History', h.indexer.enabled ? (h.indexer.running ? (h.indexer.lagBlocks === null ? 'Running' : `Running, ${h.indexer.lagBlocks} blocks behind`) : 'Not running') : 'Off'])
        lines.push(['Order contract', network.ordersAddress ? 'Deployed' : 'None on this network'])
        if (h.keeper.lastError) lines.push(['Last keeper error', h.keeper.lastError.slice(0, 120)])
        return { lines, text: tr(lang, 'statusTitle'), spoken: tr(lang, h.ok ? 'statusSpokenOk' : 'statusSpokenBad') }
      }
      if (intent.kind === 'holding') {
        if (!address) return { lines: [], text: tr(lang, 'connectBalance') }
        const r = resolveToken(intent.token)
        if ('error' in r) return { lines: [], text: r.error }
        const row = account.rows.find((x) => x.token.address.toLowerCase() === r.token.address.toLowerCase())
        const total = (row?.available ?? 0n) + (row?.locked ?? 0n)
        if (!row || total === 0n) return { lines: [], text: tr(lang, 'holdingNone', { symbol: r.token.symbol }) }
        const lines: [string, string][] = [[tr(lang, 'available'), `${formatToken(row.available, r.token.decimals, 8)} ${r.token.symbol}`], [tr(lang, 'inOrders'), `${formatToken(row.locked, r.token.decimals, 8)} ${r.token.symbol}`]]
        const o = account.prices[r.token.address.toLowerCase()]
        if (o?.status === 'ok') lines.push(['Value at oracle price', `${formatToken(quoteForBase(total, o.price18, r.token.decimals, q.decimals), q.decimals, 2)} ${q.symbol}`])
        return { lines, text: r.token.symbol }
      }
      if (intent.kind === 'dcas') {
        if (!address) return { lines: [], text: tr(lang, 'connectOrders') }
        const plans = account.dcas.filter((d) => d.status === DcaStatus.ACTIVE || d.status === DcaStatus.PAUSED)
        if (!plans.length) return { lines: [], text: tr(lang, 'dcasNone') }
        const lines: [string, string][] = plans.map((d): [string, string] => [`DCA #${d.id} ${sym(d.base)}`, `${DCA_STATUS_LABEL[d.status]}, ${formatToken(d.amountPerBuy, q.decimals, 4)} ${q.symbol} each, ${d.executions} done, ${formatToken(d.budgetRemaining, q.decimals, 4)} left, next ${d.status === DcaStatus.PAUSED ? 'paused' : when(d.nextExecution)}`])
        return { lines }
      }
      if (intent.kind === 'estimate') {
        if (!address) return { lines: [], text: tr(lang, 'connectBalance') }
        const r = resolveToken(intent.token)
        if ('error' in r) return { lines: [], text: r.error }
        const agg = getAggregator(network)
        if (agg.unavailableReason()) return { lines: [], text: tr(lang, 'estimateDown') }
        let spend: bigint
        if (intent.side === 'buy') {
          const v = parseTokenAmount(intent.amount.kind === 'usdc' ? intent.amount.value : '0', q.decimals)
          if (!v) return { lines: [], text: tr(lang, 'estimateBad') }
          spend = v
        } else {
          const a = await resolveAmount(intent.amount, r.token)
          if ('error' in a) return { lines: [], text: a.error }
          spend = a.value
        }
        try {
          const spendT = intent.side === 'buy' ? q : r.token
          const getT = intent.side === 'buy' ? r.token : q
          const quote = await agg.price({ chainId: network.chainId, sellToken: spendT.address, buyToken: getT.address, sellAmount: spend, taker: address, slippageBps })
          if (!quote || quote.buyAmount <= 0n) return { lines: [], text: tr(lang, 'estimateDown') }
          const min = applySlippage(quote.buyAmount, slippageBps)
          const lines: [string, string][] = [
            ['You spend', `${formatToken(quote.sellAmount, spendT.decimals, 8)} ${spendT.symbol}`],
            ['You get about', `${formatToken(quote.buyAmount, getT.decimals, 8)} ${getT.symbol}`],
            [`At least (slippage ${(slippageBps / 100).toFixed(2)}%)`, `${formatToken(min, getT.decimals, 8)} ${getT.symbol}`],
          ]
          return { lines, text: `${intent.side === 'buy' ? 'Buy' : 'Sell'} ${r.token.symbol}`, note: tr(lang, 'estimateNote') }
        } catch {
          return { lines: [], text: tr(lang, 'estimateDown') }
        }
      }
      if (intent.kind === 'markets' || intent.kind === 'market' || intent.kind === 'compare') {
        const book = await loadMarketBook(qc)
        if (book.rows.length === 0) return { lines: [], text: 'I cannot read Arc market data right now. I will not guess prices, so please try again in a moment.' }
        if (intent.kind === 'markets') return marketsAnswer(book.rows, intent.view)
        const miss = (w: string) => ({ lines: [] as [string, string][], text: `I do not see a market called "${w}" on Arc. Say "markets" to list the ones with a pool.` })
        const a = findMarket(book.rows, intent.kind === 'market' ? intent.token : intent.a)
        if (!a) return miss(intent.kind === 'market' ? intent.token : intent.a)
        if (intent.kind === 'market') return marketAnswer(a, await highLow(a), network)
        const b = findMarket(book.rows, intent.b)
        if (!b) return miss(intent.b)
        if (a.key === b.key) return { lines: [], text: 'That is the same market twice. Name two different tokens to compare.' }
        const [hlA, hlB] = await Promise.all([highLow(a), highLow(b)])
        return compareAnswer(a, b, hlA, hlB)
      }
      if (intent.kind === 'pnl' || intent.kind === 'volume' || intent.kind === 'allocation') {
        if (!address) return { lines: [], text: tr(lang, 'connectHistory') }
        const ctx: ReportContext = { lang, tokens, quote: q, prices: Object.fromEntries(Object.entries(account.prices).map(([k, v]) => [k, v?.status === 'ok' ? v.price18 : undefined])) }
        if (intent.kind === 'allocation') {
          const holdings = account.rows
            .filter((r) => r.available + r.locked > 0n)
            .map((r) => {
              const raw = r.available + r.locked
              if (r.token.address === q.address) return { name: r.token.symbol, value: Number(formatUnits(raw, q.decimals)) }
              const o = account.prices[r.token.address.toLowerCase()]
              return { name: r.token.symbol, value: o?.status === 'ok' ? Number(formatUnits(quoteForBase(raw, o.price18, r.token.decimals, q.decimals), q.decimals)) : null }
            })
          const report = buildAllocationReport(holdings, ctx)
          return report ? { lines: [], text: report.title, report, spoken: report.spoken } : { lines: [], text: tr(lang, 'reportEmpty') }
        }
        let pnl
        try {
          pnl = await fetchPnl(network.chainId, address)
        } catch {
          return { lines: [], text: tr(lang, 'reportDown') }
        }
        const report = intent.kind === 'pnl' ? buildPnlReport(pnl, ctx) : buildVolumeReport(pnl, ctx)
        return report ? { lines: [], text: report.title, report, spoken: report.spoken } : { lines: [], text: tr(lang, 'reportEmpty') }
      }
      if (intent.kind === 'history' || intent.kind === 'fees') {
        if (!address) return { lines: [], text: tr(lang, 'connectHistory') }
        // The list comes from the indexer only. If it cannot be read, say so: no figure is ever filled in from memory.
        let page
        try {
          page = await fetchActivity(network.chainId, address, intent.page)
        } catch {
          return { lines: [], text: tr(lang, 'historyDown') }
        }
        if (page.total === 0) return { lines: [], text: tr(lang, 'noTrades') }
        const mode = intent.kind === 'history' ? 'trades' : 'fees'
        const table = activityTable(page.rows, tokens, q, mode)
        // The fee chart is the whole log's totals, not just this page: read separately, and left out (never faked) if it cannot be read.
        let report: ReportData | null = null
        if (intent.kind === 'fees') {
          try {
            report = buildFeeReport(await fetchPnl(network.chainId, address), { lang, tokens, quote: q, prices: {} })
          } catch {
            report = null
          }
        }
        return { lines: [], text: tr(lang, intent.kind === 'history' ? 'historyTitle' : 'feesTitle'), table: { ...table, page: page.page, pages: page.pages, total: page.total, kind: intent.kind }, note: intent.kind === 'fees' ? tr(lang, 'gasNote') : undefined, report: report ?? undefined, spoken: report?.spoken }
      }
      return { lines: [] }
    },
    [address, account, q, network, tokens, board.data, client, resolveToken, resolveAmount, slippageBps, health.data, qc],
  )

  const answer = useCallback(
    async (intent: Intent, lang: Lang = 'en'): Promise<Answer> => {
      try {
        return await answerFor(intent, lang)
      } catch (e) {
        console.error(e)
        return { lines: [], text: tr(lang, 'readFailed') }
      }
    },
    [answerFor],
  )

  /** The contract's oracle price of a token in quote units, read now, or null when it has no feed or cannot be read. Used to fix a strategy's levels. */
  const oraclePrice = useCallback(
    async (symbol: string): Promise<number | null> => {
      const r = resolveToken(symbol)
      if ('error' in r) return null
      const ready = await ordersReady(r.token).catch(() => null)
      return !ready || 'error' in ready ? null : Number(formatUnits(ready.price18, 18))
    },
    [resolveToken, ordersReady],
  )

  return { buildPlan, answer, oraclePrice, connected: Boolean(address), busy: tx.busy }
}
