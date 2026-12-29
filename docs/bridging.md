# Bridge

The Bridge moves USDC between Arc and Ethereum, Base, Arbitrum, OP Mainnet or Polygon with Circle's CCTP, in both directions. Only USDC is supported.

## To Arc

1. Choose the source chain and the amount, and check the confirmation window.
2. Approve and send on the source chain with your wallet.
3. Wait for Circle's confirmation. Standard transfers take longer than Fast ones. Fast fees are read live from Circle.
4. The USDC is minted on Arc for you, so you do not need gas on Arc to receive it.

## From Arc

The same steps in reverse. You sign on Arc, then your wallet mints on the other chain, so you need gas there. The receiver is your connected wallet.

The passkey wallet cannot bridge, because it has no address on other chains.

See [Fees](fees.md) for the bridge fee.
