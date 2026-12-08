# Gasless orders

A trader can create, cancel, pause and resume orders and DCA plans **without sending a transaction**. They sign, and Tactora's relayer sends it and pays the network fee. Their funds still move only as they signed.

## What was checked on Arc first

- Gas on Arc is USDC itself (the native view has 18 decimals, the ERC-20 view 6). A new trader therefore always needs some USDC to move, which is the friction this removes.
- Arc's USDC is a Circle USDC v2 proxy. On Arc Testnet it answers `name()` = USDC, `version()` = 2, `DOMAIN_SEPARATOR()`, `nonces()` and `authorizationState()`, so **EIP-2612 permit works** (checked with `eth_call`, and the permit is signed against exactly that domain). It is also an EIP-3009 token.
- Arc's documentation names no ERC-4337 bundler or paymaster and no EIP-7702 support, so this does not depend on them. Passkey (Circle) wallets already have sponsored fees on testnet, so they keep their own route.
- Other tokens (a coin you sell) usually have no permit. A sell needs an approval you already gave, or one normal approval transaction; the form says which.

## How it works

```
trader  --signs-->  permit (approve exactly the escrow)   [only if the allowance is short]
trader  --signs-->  ForwardRequest { from, to, nonce, deadline, data }
relayer --sends-->  ArcForwarder.execute(request, signature, permit)
ArcForwarder        checks the signature, spends the nonce, runs the permit, calls ArcTradeOrders with the trader's address appended
ArcTradeOrders      reads the trader from the end of the calldata (only when the caller is its one trusted forwarder)
```

- `contracts/ArcForwarder.sol`: EIP-712 domain (chain and contract bound). Nonces are free numbers, so several signed requests (the rungs of a ladder) can be sent in any order. A bad request reverts as a whole, so no nonce is lost. Contract wallets sign through ERC-1271. Only six calls can be forwarded: create order, create DCA, cancel order, cancel DCA, pause DCA, resume DCA.
- `contracts/ArcTradeOrders.sol` (v4): one new constructor argument, `trustedForwarder`, an immutable. Six user functions read the user from `_user()`. Keeper and owner functions still read `msg.sender`, so the forwarder can never act as the owner or as a keeper. The runtime grew by about 200 bytes (23,956 of 24,576; run `forge build --sizes` before adding code).
- 17 Foundry tests in `contracts/test/ArcTradeOrders.Forwarder.t.sol`, including: the signer owns the order, funds come from the signer and refunds go back to the signer, a forged or altered request is refused, a replayed one is refused, a front-run permit does not break the request, nobody but the forwarder can speak for a user, and a fuzz that the relayer never ends up with the trader's money.

## What the relayer will and will not do (`server/relay.ts`)

- Forwards only to the configured order contract and only the six calls. Simulates every request first; one that would revert is refused with the reason and costs nothing.
- Holds no tokens and approves nothing. Its wallet is separate from the keeper's (so nonces never collide) and holds only gas money.
- Limits: per trader per hour (`RELAY_PER_WALLET_HOURLY`, 30) and per network per day (`RELAY_DAILY_TX`, 500). When it is out of gas money or over its limit, `/api/relay/status` says so and the app quietly uses the normal route.
- The app shows a **Gasless** notice and a **Sign (gasless)** button on the confirmation; the Agent's card has a "Network fee: paid by Tactora" line. A setting (Settings, Trading... "Gasless orders") turns it off.

## Settings

| Setting | Where | Meaning |
| --- | --- | --- |
| `VITE_FORWARDER_ADDRESS_ARC_TESTNET`, `VITE_FORWARDER_ADDRESS_ARC_MAINNET` | server | The ArcForwarder the order contract trusts |
| `RELAYER_PRIVATE_KEY_ARC_TESTNET`, `RELAYER_PRIVATE_KEY_ARC` (or `..._FILE_<suffix>`) | server only | The relayer wallet. Never the keeper key, never the owner key |
| `RELAY_ENABLED=false` | server | Switch it off everywhere |
| `RELAY_DAILY_TX`, `RELAY_PER_WALLET_HOURLY`, `RELAY_MIN_GAS_PRICE_GWEI` | server | Limits and the Arc fee floor (20 gwei) |

## Putting v4 on a network

1. `forge build`, then `bun run scripts/gen-abi.ts`.
2. `bun --env-file=.env.stack run server/testnet/deploy-orders-v4.ts` deploys the forwarder and the order contract and queues the same feeds, routers and fees as the live one behind the 1 hour timelock. **Nothing else switches**: the live contract keeps working until you change `VITE_ORDERS_ADDRESS_ARC_TESTNET` yourself.
3. After the delay: `bun --env-file=.env.stack run server/testnet/apply-config.ts`.
4. Set `VITE_ORDERS_ADDRESS_ARC_TESTNET`, `VITE_ORDERS_DEPLOY_TX_ARC_TESTNET`, `VITE_FORWARDER_ADDRESS_ARC_TESTNET` and the relayer key, fund the relayer wallet with a little USDC, restart.
5. `scripts/verify-gasless.ts` proves it on the chain: the transaction is sent by the relayer, and the trader's balance falls by the escrow and nothing else.

Orders on the old contract are not moved (an order contract is immutable): their owners cancel them there (`cancelOrder`), or let them run. Mainnet is deployed by the operator; v4 needs the same steps and an outside audit like v3.

## Honest limits

- Gasless cancel needs the relayer. The direct `cancelOrder` always works without it, and always will: cancelling never depends on anyone else.
- The relayer is a cost centre: every gasless action costs it a small amount of USDC. The daily cap bounds that.
- A contract wallet cannot sign a permit, so it gets gasless actions only when the allowance already exists.
