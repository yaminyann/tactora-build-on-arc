# Fees

Fees are paid in USDC, which is also Arc's gas token. The app shows each fee before your wallet asks you to sign.

| Fee | Applies to | Today |
| --- | --- | --- |
| Protocol fee | Order and DCA fills | 0.10% |
| Keeper fee | Order and DCA fills | 0.02 USDC, never more than a tenth of the swap |
| Minimum order size | Orders and DCA buys | 5 USDC |
| Platform swap fee | Market swaps with USDC on one side | Set by the operator, shown before you confirm (at most 1%) |
| KyberSwap limit orders | Coins without a price feed | No platform fee; KyberSwap's fee comes from the taker's side |
| Route fees | Swaps through LI.FI | LI.FI's own fee is already inside its quote |
| Bridge fee | Deposits to Arc | 0% |
| Circle Fast transfer | Bridge, Fast mode | Set by Circle, read live |
| Gas | Every transaction | Set by Arc |

"Today" values for orders and the bridge were read from the contracts on 2026-12-29. The owner can change them within limits built into the contracts; raising a fee waits 48 hours first. The order form always shows the values in force.
