# Trading

## Market swaps

A market swap trades right away at the best quote. Tactora asks several routes at once (KyberSwap, OpenOcean, LI.FI, SushiSwap and, when available, 0x) and picks the one that guarantees you the most after network fees. The form names the winning route and can show the others.

Before your wallet asks you to sign, the browser reads the transaction and refuses it unless it matches your request: the tokens, the receiver, the amount and the minimum you receive. Only known router contracts are accepted.

The minimum you receive is shown before you confirm. If no route has liquidity, the form says so.

A coin being listed means a route exists, not that the coin is safe. Some coins have no liquid pool: they show a quote and no chart.

## Orders that wait for a price

These orders are held in an escrow contract. When the price condition is met, a keeper sends the swap, so you do not need to be online. They work for coins that have a price feed set on the contract (today cirBTC and EURC).

| Type | What it does |
| --- | --- |
| Limit | Buys or sells when the price reaches your level |
| Stop-loss | Sells when the price falls to your level |
| Take-profit | Sells when the price rises to your level |
| Stop-limit | Becomes a limit order once the stop price is touched |
| Trailing stop | A stop that follows the price up by a set distance |
| OCO | Two orders; when one fills, the other is cancelled |

Rules:

- Stop-style orders are sell orders only.
- An order fills in one swap or not at all. There are no partial fills.
- You can cancel your own order at any time and get your funds back.
- An expired order can be refunded to its owner by anyone.
- A triggered order is not guaranteed to fill. If the best price is worse than the order allows, it stays open until it expires.
- Trailing stops and stop-limits need a running keeper to record the peak or the trigger.

## DCA (buy on a schedule)

DCA buys a fixed amount at a fixed interval, with an optional price above which a buy is skipped. You can pause, resume or cancel a plan. Cancelling returns what is left. It needs a price feed for the coin.

## Limit orders for coins without a price feed

For every other coin, limit buy, limit sell and take-profit go to KyberSwap's limit order book. Stop-loss, OCO, trailing stops and DCA are not possible without a feed, because nothing on chain can say when to act.

- Nothing is deposited. You approve KyberSwap's limit order contract for the amount and sign the order; your coins stay in your wallet.
- An order fills when someone takes it at your price. It can fill in parts, or not at all.
- You receive your price. KyberSwap's fee comes out of the taker's side.
- It fills only while your balance and approval cover it.
- Cancel one order with a free signature, or all of them with one transaction.
- The order, your address, the amounts and the price are public on KyberSwap.

## Gasless create and cancel

Where the operator has switched the relayer on, you sign a request and the relayer pays the gas. Otherwise the app uses your wallet as usual.

See [Fees](fees.md) for what each action costs.
