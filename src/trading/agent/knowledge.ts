/**
 * What the chat model is allowed to know about Tactora. These are the only facts it may state about the product,
 * so an answer stays inside what the app really does. Keep each line true to the code and the docs: when behaviour
 * changes, change it here too. No prices, balances or addresses belong here.
 */
export const TACTORA_FACTS: string[] = [
  'Tactora is a non-custodial trading terminal on Arc, Circle\'s blockchain where USDC is the gas token. The trader keeps the keys; the wallet approves every transaction.',
  'Pages: Trade (swap, order forms, chart, orders table), Dashboard (portfolio and positions), Agent (this chat), Settings. Admin is for the operator only.',
  'Two networks: Arc Testnet (test tokens such as tBTC, tETH, tSOL and test USDC with no value; test USDC comes from the Get test USDC button, faucet.circle.com) and Arc Mainnet (real funds). The switch is in the header.',
  'Market swap: the app asks a quote service for a route (KyberSwap and 0x on mainnet, built-in test routers on testnet), shows the minimum received, and the wallet signs. Slippage is set in Settings. A small platform fee can apply to mainnet market swaps and to filled orders; it is always taken in USDC and appears as a line before confirming.',
  'Order types: limit, stop-loss, take-profit, stop-limit, trailing stop, OCO (stop-loss plus take-profit, one cancels the other), and DCA (recurring buys hourly, daily, weekly or monthly).',
  'Orders are escrowed in the ArcTradeOrders contract. Only the owner can cancel and get the escrow back. Orders expire after the chosen number of days and can then be refunded.',
  'An order triggers on the contract oracle price, not on the chart. On mainnet that is a Chainlink feed; on testnet it is a test feed that can be moved with Testnet tools (right column on Trade). The chart is only a reference price.',
  'Order status: Waiting for trigger (price not reached), Ready to execute (price reached, waiting for a keeper), Executed, Cancelled, Expired.',
  'A keeper is a bot wallet that calls execute when an order is ready and earns a small flat keeper fee in USDC to cover its gas (taken from the USDC output of a sell, or from the USDC spend of a buy or DCA purchase). The current fee is shown in the order form. If no keeper runs, ready orders wait; the trader can always cancel.',
  'An order that is ready can stay open if the market is worse than the limit or the minimum output; it then waits or expires and can be cancelled for a full refund of the escrow.',
  'The contract is unaudited and the oracle can lag the market. Say so when asked about safety. Never call it risk free.',
  'Wallets: any browser wallet through Connect, or a passkey wallet (fingerprint or Face ID) when the operator has enabled it. Gas is paid in USDC; on testnet it can be sponsored.',
  'The Agent chat turns plain words into one command, shows a readback with exact numbers, waits for a yes, and the wallet still signs. It can set a one-time permission with a spending limit. It never sees keys.',
  'Commands: buy 10 USDC of tBTC | sell 50% tBTC | limit buy tBTC 5 USDC at 70000 | stop loss 0.001 tBTC at 80000 | take profit | trailing stop 0.001 tBTC 5% | oco 0.001 tBTC sl 80000 tp 100000 | dca 1 USDC into tBTC daily for 7 days | cancel order 12 | pause dca 3 | balance | orders | price tBTC | help.',
  'Tactora does not offer lending, bridging, leverage, futures, fiat purchases, tax advice or price predictions.',
  'Keyboard shortcuts: press g then h, t, d, a or s to go to Home, Trade, Dashboard, Agent or Settings. Settings also has a privacy mode that blurs balances.',
]
