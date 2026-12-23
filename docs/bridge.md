# Depositing USDC with Circle CCTP

Tactora is a trading terminal first. The deposit has two small entry points and no more: the **Bridge** page (`/bridge`, one link in the header after Agent) and a **quick-deposit drawer** that opens from the Account box on the Trade page ("Deposit via CCTP" when free USDC is low, "Deposit USDC" otherwise), so a trader never leaves the chart. The Agent can open the same drawer ("bridge 1000 USDC from arbitrum").

## Arc to another chain: the receiver is always the connected wallet

There is no address field. A transfer out of Arc always mints to the connected wallet's own address on the other chain (the screen
shows it: "Arrives at your connected wallet, 0x1234...abcd, on Base"), so a mistyped address cannot send USDC where nobody holds the key.
The passkey wallet is a smart account that exists on Arc only, so it can neither start a deposit nor receive a transfer out: the panel
asks for an Ethereum wallet (MetaMask, Rabby, WalletConnect) in both directions.

## Free bridge (2026-12-08)

The platform charges **0%** on bridging: the Arc Testnet receiver was set to 0 with `scripts/set-bridge-fee.ts 0`, the mainnet config defaults to `bridgeFeeBps: 0`, and the Bridge page shows a "0.00 Protocol Fee · Free Bridge" badge whenever the receiver reports 0. Circle's own Fast Transfer fee still applies and is shown. The fee setting stays in the contract (ceiling 1%), so it can be turned on again without a redeploy.

A deposit is also followed **on the server** (`server/bridge-watch.ts`, `POST /api/relay/watch`): the browser hands over the burn and the relayer mints on Arc even if the tab is closed. A hash is only followed once the **source chain** shows it as a burn (`server/bridge-source.ts`, M3-5): the receipt must have succeeded and carry a log from that route's TokenMessenger. A hash the chain does not know yet is asked again every 10 s and dropped after 10 minutes; a plain transfer or a failed burn is dropped at once and Circle is never asked about it; hashes not yet confirmed share their own 200 slots, so made-up hashes cannot take the places of real deposits. The source RPC is the chain's public one unless `CCTP_RPC_URL_<ROUTE>` (for example `CCTP_RPC_URL_BASE`) names another. The list is in memory (per replica); the Bridge page hands waiting burns over again after a restart. A burn is submitted once even when the browser and the watcher, or two replicas, both ask: a claim in Redis (`server/relay-state.ts`) makes the second wait and see that it is already minted. A passkey wallet works on Arc only, so it cannot be the source of a deposit.

## What happens

CCTP V2 burns native USDC on the source chain and mints native USDC on Arc. There is no pool, no wrapped token and no price.

1. **Burn.** The trader approves exactly the amount for `TokenMessengerV2` (only if the allowance is short) and calls `depositForBurn(amount, 26, mintRecipient = their own address, USDC, destinationCaller = 0, maxFee, minFinalityThreshold)` on the source chain. They pay that chain's network fee in its own coin.
2. **Attestation.** Circle's Iris service signs the burn: about 8 to 20 seconds for Fast (`minFinalityThreshold` 1000) on the chains that support it, about 15 to 20 minutes for Standard (2000). Polygon PoS has no Fast Transfer; its Standard is the quick one.
3. **Mint.** `MessageTransmitterV2.receiveMessage(message, attestation)` on Arc mints the USDC. The burn leaves `destinationCaller` empty on purpose, so anyone can submit this step. Tactora's relayer does (`POST /api/relay/mint`), which means **a trader who arrives with no USDC on Arc needs none for gas**. If the relayer is off or out of gas money, the panel offers "Mint on Arc from my wallet" (needs a little USDC on Arc).

## The platform fee and the bridge receiver

A platform fee needs a contract, because CCTP itself only burns and mints. `contracts/ArcBridgeReceiver.sol` is that contract, deployed on Arc only (nothing is deployed on the source chains). With it set, a deposit is made with `depositForBurnWithHook`: the receiver is both the mint recipient and the **only** destination caller, and the hook data is `abi.encode(trader, maxFeeBps)`. Anyone (Tactora's relayer, or the trader) then calls `finish(message, attestation)`: the receiver has Circle mint to itself, takes the fee in USDC, pays the trader the rest and sends the fee to the treasury, all in one transaction. It holds nothing between transactions. If USDC is ever left in it (a burn finished without `finish`, or a mistaken transfer), the receiver's owner can return it with `rescue(token, to, amount)`.

- **Admin can change the fee without a redeploy.** `feeBps` is a setting of the receiver's owner (`setFeeBps`, two-step ownership, no renounce). It takes effect at once and the app reads it from the chain, so there is no new build either. The ceiling, `MAX_FEE_BPS` = 100 (1%), is fixed in the code. The treasury is `setTreasury`. In the app: Admin > Contract > "Bridge fee" (the receiver's owner wallet signs); on testnet the deployer key can also call it directly (`scripts/verify-bridge-receiver.ts` does so and puts it back).
- **A deposit is never charged more than the fee its sender was shown.** The percentage shown at deposit time is the `maxFeeBps` in the hook data, and the charge is the smaller of that and the current setting. Raising the fee later cannot reach a deposit already on its way; lowering it does.
- **The fee is taken from what Circle minted**, after Circle's own Fast fee, rounded down. The panel shows Circle's fee, the Tactora fee (with its percentage) and the exact amount that arrives.
- **No receiver, no fee.** If `VITE_BRIDGE_RECEIVER_ADDRESS_ARC_TESTNET` / `_ARC_MAINNET` is not set for a network, deposits go straight to the trader as before and the panel says "Tactora fee: None". The browser gets the address from `/api/relay/status` (`bridgeReceiver`), then reads the fee from the contract.
- **Deploy.** Testnet: `bun --env-file=.env.stack run server/testnet/deploy-bridge-receiver.ts` (fee from `TESTNET_BRIDGE_FEE_BPS`, default 0: a free bridge; `scripts/set-bridge-fee.ts` changes it later), then set the env variable. Mainnet is deployed by the operator: constructor `(owner, USDC, MessageTransmitterV2, treasury, feeBps)`. Arc Testnet: `0x300bc22132797aadafd1d3f80605ff3d916e962a` (redeployed 2026-12-04 at block 75,559,740; it replaced `0xcedb5f28ceeebab2adc7144803fcbf6af519bfa3`, which had no deposits; owner the harness deployer key, unaudited). Mainnet: `scripts/mainnet/deploy.ts` (see the runbook). The admin **Bridge** tab is its ledger. 19 Foundry tests, including a fuzz test that the split always adds up and never exceeds either fee.
- **Audit notes on the earlier direct flow.** (1) The burn was only saved after it confirmed, so closing the tab between signing and confirmation lost track of it: it is now saved the moment the wallet returns a hash and resumed. (2) With `destinationCaller` empty anyone can mint to the trader's address; that is safe (the recipient is fixed in the burn) and is kept for the no-receiver case. (3) There was no way to take a fee at all.

## The Bridge page

Two cards on one screen with no scrollbar: the bridge on the left, a "How it works" guide on the right (two tabs on a phone). The source chain is one tap per chain. The guide follows the chosen chain and speed and lights up the stage of the transfer under way. Pressing Deposit opens a confirmation with every figure; the transfers open in a window; burns, arrivals and errors are toasts. The reverse direction (Arc to another chain) is not built.

## What the trader is told

The panel shows, before anything is signed: the amount sent, Circle's Fast fee (read live from Circle, as a percentage and in USDC, never hard-coded) or "None" for Standard, **the exact amount that arrives**, the expected wait, and who pays each network fee. Standard is free and arrives 1:1. Fast costs a small fee set by Circle (0.325 basis points on the routes checked on 2026-12-04). There is no quote without Circle's number, and no Fast quote for a chain without Fast.

The burn is saved in this browser the moment it confirms. Closing the page does not lose a transfer: it resumes from the saved list, polls Circle and mints.

## Chains

Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia and OP Sepolia for Arc Testnet; Ethereum, Base, Arbitrum, OP Mainnet and Polygon for Arc mainnet. Every address in `src/trading/cctp.ts` is checked against the chains by `scripts/verify-cctp-addresses.ts` (USDC symbol and decimals, local CCTP domain, and that the token messenger points at the message transmitter). Arc is CCTP domain 26 on both networks.

Not supported: Solana and other non-EVM chains (they need a different wallet), tokens other than USDC. Circle's documentation describes moving other supported assets with CCTP hooks and a cross-chain token service; the Arc community page named for that did not describe a flow that could be built from it, so it is not implemented.

## Server

- `GET /api/cctp/fees?env&domain` and `GET /api/cctp/attestation?env&domain&tx`: a narrow window onto Circle (only these two routes, only the offered chains, a few seconds of cache). Not an open proxy.
- `POST /api/relay/mint?network`: accepts only a version 1 CCTP message for Arc, for this network's token messenger and a USDC amount, and either with no destination caller (a direct deposit, sent to Circle's transmitter) or naming the configured bridge receiver as mint recipient and sole caller, with hook data (sent to `receiver.finish`); the chain checks Circle's signature. Rate limited per recipient. See `server/relay.ts` and `docs/gasless.md` for the relayer wallet and limits.

## Testing

`tests/cctp.test.ts` (fees, byte layouts, message header, saved transfers, Circle's answer), `tests/relay.test.ts` (the mint refusals, and the receiver route), `contracts/test/ArcBridgeReceiver.t.sol` (the fee, the cap, the settings), `scripts/verify-bridge-receiver.ts` (the live contract: the owner changes the fee, the ceiling holds, Circle's transmitter refuses a made-up message), `scripts/verify-bridge.ts` (the screens in a real browser against live Circle fee data). The test wallet holds nothing on the source chains, so no burn is sent by the scripts: a funded wallet should do one small Standard transfer on testnet before this is announced.

## Both directions (2026-12-08)

The Bridge page works both ways. A round loop button between the two chain panels swaps the direction (saved in `tactora-bridge-direction`); the chain menu sits on whichever side is not Arc.

- **Other chain to Arc** (deposit): as above. The platform fee path (`ArcBridgeReceiver`) and the server watcher apply.
- **Arc to another chain** (transfer out): `depositForBurn` on Arc (domain 26) naming the other chain's domain and the receiving address typed on the page (the connected wallet unless changed; a passkey wallet has no address elsewhere, so it must be typed). Circle's fee is read with `GET /api/cctp/fees?env&domain=26&dst=<domain>`. There is no platform fee. Circle signs the burn (`GET /api/cctp/attestation?domain=26&tx`), then the **trader's own wallet mints on the other chain** (`receiveMessage`, paying that chain's coin for gas): Tactora's relayer mints on Arc only, so a transfer out is never handed to the server watcher and ends "Ready to mint" in the Transfers window until the trader mints it. The passkey wallet works on Arc only, so it can start a transfer out but not finish it.
- Saved transfers carry `dir` (`out` for a transfer out; absent means a deposit) and `sender`; `sourceId` always names the chain that is not Arc. `arcRoute(env)` and `endsOf(env, other, dir)` in `src/trading/cctp.ts` give the two ends.
- Fixed on the way: the browser read Circle's attestation twice (the backend already reads it, then the browser parsed the result again as if it were raw), so a finished burn could look pending for ever. `parseIris` now reads both shapes.
- Checks: `scripts/verify-bridge.ts` (the screen, both directions) and `scripts/verify-bridge-out.ts` (sends 0.5 test USDC from Arc Testnet to Base Sepolia through the screen and waits for Circle's attestation; the final mint on Base Sepolia needs ETH there and was not run).

## Wallet name

A passkey wallet is shown by the name given when it was created (header button and wallet window), kept on this device by credential id (`rememberPasskeyName`, `currentPasskeyName` in `src/wallet/circle.ts`; hook `useWalletName`). A passkey made on another device shows its address until it is created or named here. The connect window is wide (wallets on the left, passkey on the right, two tabs on a phone) so nothing scrolls.
