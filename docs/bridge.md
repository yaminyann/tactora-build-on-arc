# Depositing USDC with Circle CCTP

Tactora is a trading terminal first. The deposit has two small entry points and no more: the **Bridge** page (`#/bridge`, one link in the header after Agent) and a **quick-deposit drawer** that opens from the Account box on the Trade page ("Deposit via CCTP" when free USDC is low, "Deposit USDC" otherwise), so a trader never leaves the chart. The Agent can open the same drawer ("bridge 1000 USDC from arbitrum").

## What happens

CCTP V2 burns native USDC on the source chain and mints native USDC on Arc. There is no pool, no wrapped token and no price.

1. **Burn.** The trader approves exactly the amount for `TokenMessengerV2` (only if the allowance is short) and calls `depositForBurn(amount, 26, mintRecipient = their own address, USDC, destinationCaller = 0, maxFee, minFinalityThreshold)` on the source chain. They pay that chain's network fee in its own coin.
2. **Attestation.** Circle's Iris service signs the burn: about 8 to 20 seconds for Fast (`minFinalityThreshold` 1000) on the chains that support it, about 15 to 20 minutes for Standard (2000). Polygon PoS has no Fast Transfer; its Standard is the quick one.
3. **Mint.** `MessageTransmitterV2.receiveMessage(message, attestation)` on Arc mints the USDC. The burn leaves `destinationCaller` empty on purpose, so anyone can submit this step. Tactora's relayer does (`POST /api/relay/mint`), which means **a trader who arrives with no USDC on Arc needs none for gas**. If the relayer is off or out of gas money, the panel offers "Mint on Arc from my wallet" (needs a little USDC on Arc).

## What the trader is told

The panel shows, before anything is signed: the amount sent, Circle's Fast fee (read live from Circle, as a percentage and in USDC, never hard-coded) or "None" for Standard, **the exact amount that arrives**, the expected wait, and who pays each network fee. Standard is free and arrives 1:1. Fast costs a small fee set by Circle (0.325 basis points on the routes checked on 2026-12-04). There is no quote without Circle's number, and no Fast quote for a chain without Fast.

The burn is saved in this browser the moment it confirms. Closing the page does not lose a transfer: it resumes from the saved list, polls Circle and mints.

## Chains

Ethereum Sepolia, Base Sepolia, Arbitrum Sepolia and OP Sepolia for Arc Testnet; Ethereum, Base, Arbitrum, OP Mainnet and Polygon for Arc mainnet. Every address in `src/trading/cctp.ts` is checked against the chains by `scripts/verify-cctp-addresses.ts` (USDC symbol and decimals, local CCTP domain, and that the token messenger points at the message transmitter). Arc is CCTP domain 26 on both networks.

Not supported: Solana and other non-EVM chains (they need a different wallet), tokens other than USDC. Circle's documentation describes moving other supported assets with CCTP hooks and a cross-chain token service; the Arc community page named for that did not describe a flow that could be built from it, so it is not implemented.

## Server

- `GET /api/cctp/fees?env&domain` and `GET /api/cctp/attestation?env&domain&tx`: a narrow window onto Circle (only these two routes, only the offered chains, a few seconds of cache). Not an open proxy.
- `POST /api/relay/mint?network`: accepts only a version 1 CCTP message for Arc, for this network's token messenger, with no destination caller and a USDC amount; the chain checks Circle's signature. Rate limited per recipient. See `server/relay.ts` and `docs/gasless.md` for the relayer wallet and limits.

## Testing

`tests/cctp.test.ts` (fees, byte layouts, message header, saved transfers, Circle's answer), `tests/relay.test.ts` (the mint refusals), `scripts/verify-bridge.ts` (the screens in a real browser against live Circle fee data). The test wallet holds nothing on the source chains, so no burn is sent by the scripts: a funded wallet should do one small Standard transfer on testnet before this is announced.
