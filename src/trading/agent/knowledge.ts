/**
 * What the chat model is allowed to know about Tactora. These are the only facts it may state about the product,
 * so an answer stays inside what the app really does. Keep each line true to the code and the docs: when behaviour
 * changes, change it here too. No prices, balances or addresses belong here.
 */
export const TACTORA_FACTS: string[] = [
  'Tactora is a non-custodial trading terminal on Arc, Circle\'s blockchain where USDC is the gas token. The trader keeps the keys; the wallet approves every transaction.',
  'Pages: Markets (Arc markets), Trade (swap, order forms, chart, orders table), Dashboard (portfolio, profit and loss, history), Agent (this chat), Bridge, Settings. Admin is for the operator only.',
  'Tactora runs on Arc Mainnet only, with real funds. There is no test network or practice mode in the app.',
  'Market swap: the app asks a quote service for the best route (KyberSwap, 0x, OpenOcean, LI.FI or SushiSwap), shows the minimum received, and the wallet signs. Slippage is set in Settings. A small platform fee can apply to market swaps and to filled orders; it is always taken in USDC and appears as a line before confirming.',
  'Order types: limit, stop-loss, take-profit, stop-limit, trailing stop, OCO (stop-loss plus take-profit, one cancels the other), and DCA (recurring buys hourly, daily, weekly or monthly).',
  'Orders are escrowed in the ArcTradeOrders contract. Only the owner can cancel and get the escrow back. Orders expire after the chosen number of days and can then be refunded.',
  'An order triggers on the contract oracle price, not on the chart. That is a Chainlink feed, and only tokens with a feed can have orders in the order contract. The chart is only a reference price.',
  'Order status: Waiting for trigger (price not reached), Ready to execute (price reached, waiting for a keeper), Executed, Cancelled, Expired.',
  'A keeper is a bot wallet that calls execute when an order is ready and earns a small flat keeper fee in USDC to cover its gas (taken from the USDC output of a sell, or from the USDC spend of a buy or DCA purchase). The current fee is shown in the order form. If no keeper runs, ready orders wait; the trader can always cancel.',
  'An order that is ready can stay open if the market is worse than the limit or the minimum output; it then waits or expires and can be cancelled for a full refund of the escrow.',
  'The contract is unaudited and the oracle can lag the market. Say so when asked about safety. Never call it risk free.',
  'Wallets: any browser wallet through Connect, or a passkey wallet (fingerprint or Face ID) when the operator has enabled it. Gas is paid in USDC.',
  'The Agent turns plain words into one command, shows a readback with exact numbers and waits for the confirm button, then the wallet signs. It answers questions from live page and market data. It never sees keys.',
  'Commands: buy 10 USDC of cirBTC | sell 50% cirBTC | limit buy cirBTC 5 USDC at 70000 | stop loss 0.001 cirBTC at 80000 | take profit | trailing stop 0.001 cirBTC 5% | oco 0.001 cirBTC sl 80000 tp 100000 | dca 5 USDC into cirBTC daily for 7 days | cancel order 12 | pause dca 3 | balance | orders | price cirBTC | help.',
  'Tactora does not offer lending, leverage, futures, fiat purchases, tax advice or price predictions.',
  'Keyboard shortcuts: press g then h, t, d, a or s to go to Home, Trade, Dashboard, Agent or Settings. Settings also has a privacy mode that blurs balances.',
  'Bridge page: USDC only, between Arc and other chains with Circle CCTP, to the same connected wallet. Fees are shown before the wallet signs. A passkey wallet cannot bridge.',
  'Market price, 24h change, volume and liquidity come from DEX pools on Arc (DexScreener, GeckoTerminal). A coin with no liquid pool has no chart.',
  'Coins without a price feed get limit orders and take-profit (a limit sell) through KyberSwap from the Trade page: signed, nothing deposited, filled by others, maybe in parts or never. No stop-loss, OCO or DCA for them.',
]
