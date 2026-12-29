# Safety and limits

## What protects you

- Non-custodial: your wallet signs everything, and Tactora cannot move your funds on its own.
- The browser checks swap transactions against your request before you sign.
- Changes by the contract owner to fees, price feeds and routers wait 48 hours. Switching something off is instant.
- You can always cancel your own order, even while the contract is paused.

## What does not

- **The contracts have had no independent audit.** Funds in escrow can be lost to a bug.
- Stop-loss and trailing orders follow a price oracle that can lag the market, and a triggered order may not fill.
- Orders are filled only while a keeper is running.
- Listed coins are routable, not endorsed. Anyone can create a coin.
- Market swaps use pool liquidity. KyberSwap limit orders sit in KyberSwap's order book, which Tactora does not run, and a small or rarely traded one may never fill.

Trading can lose all of its value. Risk only what you can afford to lose.

## Contracts you may be asked to approve (Arc Mainnet)

| Contract | Address |
| --- | --- |
| Tactora order escrow | `0x30b00a9f79f6ea360763d61564802ea6ce6c612a` |
| Tactora bridge receiver | `0x9e6fe4897bb133b4b1597768586f329f2ba06210` |
| KyberSwap limit orders | `0xcab2FA2eeab7065B45CBcF6E3936dDE2506b4f6C` |

Market swaps approve the router of the winning route. Check the address your wallet shows.
