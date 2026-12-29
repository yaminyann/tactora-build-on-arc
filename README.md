# Tactora

[tactora.xyz](https://tactora.xyz) is a non-custodial trading terminal on Arc, Circle's chain where USDC is the gas token. You trade from your own wallet, and your wallet signs every transaction.

- **Swap** at the best price across KyberSwap, OpenOcean, LI.FI, SushiSwap and 0x.
- **Orders**: limit, stop-loss, take-profit, stop-limit, trailing stop, OCO and DCA for coins with a price feed, held in an escrow contract. Limit and take-profit through KyberSwap for the other coins.
- **Agent**: describe a trade or a strategy in plain words, check the plan, then sign.
- **Bridge** USDC between Arc and other chains with Circle's CCTP.
- **Markets** and a wallet **Dashboard**.

It runs on Arc Mainnet with real funds. The contracts have had no independent audit.

## Documentation

| Read | About |
| --- | --- |
| [Getting started](docs/getting-started.md) | Wallets, first trade, shortcuts |
| [Trading](docs/trading.md) | Swaps, orders, DCA, limit orders |
| [Agent](docs/agent.md) | Plain-language trading and strategies |
| [Bridge](docs/bridging.md) | Moving USDC in and out of Arc |
| [Fees](docs/fees.md) | Every fee |
| [Safety and limits](docs/safety.md) | What protects you, and what does not |
| [Development](docs/development.md) | Run and build it locally |
