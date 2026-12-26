# Mainnet runbook

Order of work from "contract is audited" to "live on Arc Mainnet". You run every mainnet step from your own wallets. Nothing in this repository deploys to mainnet or moves funds for you.

Read first: [DEPLOYMENT_READINESS_REPORT.md](../DEPLOYMENT_READINESS_REPORT.md) (open gates), [mainnet-handover.bn.md](mainnet-handover.bn.md) (one-page hand-over in Bengali), [audit-2026-12-mainnet-readiness.md](audit-2026-12-mainnet-readiness.md), [operations.md](operations.md) (the stack, configuration, scaling) and [go-live-checklist.md](go-live-checklist.md).

## Quick path (the kit)

Everything below is also done by a small kit, so that going live is "fill in values, run, paste":

1. `cp deploy/mainnet-config.example.json deploy/mainnet-config.json` (git-ignored) and fill every `FILL_IN` value: owner (a Safe on chain 5042), treasury, the Chainlink feeds (USDC and each coin; verify them against Chainlink's directory first), the USDC escrow cap, and cirBTC (its own feed and cap, or delete the entry and do not list it: it has no feed of its own). The dry run names every value still missing and stops. Check the fees (defaults: protocol 0.10%, flat keeper fee 0.02 USDC, smallest order 5 USDC, bridge 0% (a free bridge; the owner can raise it later with one transaction, ceiling 1%), 48 h delay) and the routers. Each feed has a maximum price age (default 90,000 s, 25 h) and an optional escrow cap ("0": none). At the gas price of 2026-12-24 an execution costs about 0.011 to 0.018 USDC, which the 0.02 flat fee covers: see "Keeper fee against gas" in the report.
2. `bun run scripts/mainnet/deploy.ts` is a **dry run**: it checks the RPC is Arc mainnet, USDC and Circle's CCTP contracts are there, every feed answers with a fresh price, each constructor would succeed (an eth_call of the deployment) and the order contract fits the size limit. It prints a code fingerprint per contract (compare it with the report) and an estimate of the gas in USDC with how much to fund the deployer with. It sends nothing and needs no key. It exits 1 until everything is right.
3. `MAINNET_DEPLOYER_PRIVATE_KEY=0x... MAINNET_CONFIRM=DEPLOY_TO_MAINNET bun run scripts/mainnet/deploy.ts --broadcast` deploys ArcForwarder, ArcTradeOrders and ArcBridgeReceiver, queues the timelocked settings when the deployer is the owner (otherwise prints each owner transaction as calldata for the multisig) and prints the five environment lines to paste. Do not type the key inside the command: shells save command lines to a history file. On Windows use the `Read-Host` form in section 10 of the readiness report.
4. `bun run scripts/coolify/gen-env.ts --mainnet --new-keeper-key` writes the production environment with the secrets and the four hot wallets (keeper and relayer, testnet and mainnet) generated; `deploy/coolify/production.env.example` is the same file with no secrets, to read or copy. Paste the five lines from step 3 and fill `PLATFORM_ADMIN_ADDRESSES` and `ALLOWED_ORIGINS`.
5. Fund the keeper and the relayer with a few USDC each, then `bun run scripts/coolify/preflight.ts deploy/coolify/production.env`. It checks the order contract, that it trusts the forwarder, the bridge receiver (owner, fee, treasury, that it points at Circle's transmitter) and both wallets' gas.
6. After the config delay, `bun run scripts/mainnet/apply-config.ts` lists what is queued and applies what is ready (`--broadcast` with the owner key, or calldata for the multisig). A queued change lapses 14 days after it is ready. Then `bun run scripts/mainnet/verify.ts` checks code, ownership, fees, feeds, routers and caps against the chain (read-only).
7. Deploy the stack, then the checks in section 6. In the admin, **Bridge** shows every deposit and the fee it took; **Contract** changes the bridge fee, with no redeploy.

The mainnet deploy was never run from this repository. On 2026-12-23 the dry run passed against the real mainnet RPC (read-only, with a throwaway owner and the Arc feed addresses for USDC, BTC and EURC), and deploy, apply and verify were rehearsed on a local fork. About 0.24 USDC of gas at 25 gwei; fund the deployer with 2 USDC.

## 0. Wallets, and who may do what

| Wallet | Used for | Where the key lives |
| --- | --- | --- |
| Contract owner | Owner functions on the order contract (timelocked config, pause, fees, keeper list) | A multisig (Safe), or a hardware wallet. Never on the server |
| Platform admin(s) | Sign in to `/admin` (monitoring, restart or pause the workers, API keys, chat model) | Hardware or personal wallet. Listed in `PLATFORM_ADMIN_ADDRESSES`. Put the owner here too if it is a single-key wallet (a multisig cannot sign in) |
| Keeper (one per network) | Pays gas and earns the keeper fee | A hot key in that network's keeper container only (`KEEPER_PRIVATE_KEY_ARC` for mainnet, `KEEPER_PRIVATE_KEY_ARC_TESTNET` for testnet). A few USDC. Never the owner key, never shared between networks |
| Relayer (one per network) | Pays the gas of gasless orders and of the free mint for bridge deposits | A hot key in the api container only (`RELAYER_PRIVATE_KEY_ARC`). A few USDC. Never the keeper, never the owner |
| Treasury | Receives the protocol fee from the contract and the bridge fee from the receiver | Any address you control. Defaults to the owner at deploy |
| Fee recipient | Receives the aggregator swap fee | Set in `PLATFORM_FEE_RECIPIENT` |

A platform admin can restart and pause the off-chain workers. A platform admin **cannot** change the contract: every contract change is a transaction signed by the owner wallet. That split is on purpose.

## 1. Before the deploy

The servers run images that `.github/workflows/images.yml` builds from `main` only. Merge the code you are launching, wait for that workflow, and pin `TACTORA_TAG` to the merge commit before you deploy the stack.

1. External audit of `contracts/ArcTradeOrders.sol` at the exact commit and compiler settings (`foundry.toml`, `via_ir = true`, optimizer runs as set there). Fix, re-run `forge test`, re-audit changes.
2. `forge build --sizes` shows the runtime size under 24,576 bytes (24,240 on 2026-12-23).
3. Decide: owner (multisig), `configDelay` (use 172,800 s or more), the first set of feeds and tokens (verify each Chainlink feed address and its `decimals()` against Chainlink's directory), the routers to allowlist.
4. Rehearse every step below on Arc Testnet with your own owner. Use the v4 testnet stack (`docs/gasless.md`) and run the admin tab against it.

## 2. Deploy the contract

Use the kit (Quick path, step 3). By hand, deploy `ArcForwarder` first: the order contract takes its address and can never change it. Owner settings must then be queued by hand, including `setKeeperFeeBps(0)` (a new contract starts at 0.10%).

```bash
export ARC_RPC_URL=https://rpc.mainnet.arc.io
cast wallet import deployer --interactive
forge create contracts/ArcTradeOrders.sol:ArcTradeOrders \
  --rpc-url "$ARC_RPC_URL" --account deployer --broadcast \
  --constructor-args <OWNER> 0x3600000000000000000000000000000000000000 172800 <FORWARDER>
```

Constructor: owner, quote token (USDC at its fixed Arc address), `configDelay` in seconds, trusted forwarder. The treasury starts as the owner. Arc has a 20 gwei base fee floor; a transaction priced below it is dropped silently.

Record the address and the deployment transaction hash. Verify the source on the explorer.

## Charging 0.10% on every trade

Platform income has two separate paths, and both need to be set:

| Trade | Who takes the fee | Setting |
|---|---|---|
| Market swap (browser) | KyberSwap or 0x, inside the swap, paid to the fee wallet in USDC (a swap with no USDC side pays no fee) | `PLATFORM_FEE_BPS=10` and `PLATFORM_FEE_RECIPIENT` on the api |
| Limit, stop, take-profit, trailing, OCO, DCA | The order contract (v3), when the order fills, paid to the `treasury` | Admin, Contract: treasury = your fee wallet, protocol fee = 10 |

The contract's protocol fee starts at 0. Raising it is queued behind the config delay, so queue it right after deploying and apply it when the countdown ends. It is always paid in USDC: a sell pays it from the USDC output, a buy or DCA purchase pays it from the USDC spend before the swap (the router is paid the amount minus the fee, and the keeper quotes that amount). The keeper fee (a separate 0.10% for whoever runs the keeper) is on top: a filled order costs the trader protocol fee plus keeper fee. The keeper is paid by a **flat fee in USDC per execution** (Admin, Contract, "Flat keeper fee", ceiling 1 USDC; raising it waits out the config delay, lowering is instant), taken from the USDC output of a sell and from the USDC spend of a buy or DCA purchase and never more than a tenth of the swap. Set it to about what an execution costs in gas (0.011 to 0.018 USDC on mainnet at 25 to 29 gwei, see the report) and set the percentage keeper fee to 0. The mainnet minimum order size is **5 USDC** (`setMinOrderQuote`). With the 0.02 USDC flat fee and the 0.10% protocol fee, a stop or take-profit at the default 0.5% slippage needs at least 5 USDC even when the swap itself costs nothing; with a pool fee of 0.05% to 0.10% it needs about 5.7 to 6.7 USDC. The order form warns when the slippage limit is below the fees. A larger minimum makes the flat fee a smaller share (20 USDC would make it 0.1%).

## 3. Configure the contract (the owner)

The owner signs every change. Where it signs depends on what the owner is:

- **A single-key wallet** (hardware wallet), listed in `PLATFORM_ADMIN_ADDRESSES`: connect it and use `/admin` > Contract. Each queued change shows a countdown; you apply it after `configDelay`.
- **A multisig (Safe)**: `/admin` cannot be used. Admin sign-in accepts only single-key wallet signatures (`server/admin-auth.ts`) and the Contract tab is behind it. Send each call from the Safe itself (Transaction Builder: to = the contract, value 0, data = the calldata). `deploy.ts --broadcast` prints the setup transactions when the owner is not the deployer, and `apply-config.ts` prints the `applyConfig` calls once the delay has passed. Wherever this page says "Admin, Contract", a multisig owner sends the same call this way, including the bridge fee (`setFeeBps(uint16)` on the bridge receiver).

**Before the deploy.** Safe's canonical contracts are on Arc Mainnet (checked on chain 5042 on 2026-12-24: v1.3.0 and v1.4.1). Safe's hosted web app (app.safe.global) serves Arc: its chain list has Arc (5042) and Arc Testnet (5042002) with a transaction service, and Transaction Builder lists Arc (checked 2026-12-24; no Safe was created or signed with from here). Create the Safe there and send one harmless transaction from it first. The constructor sets the owner: a wrong address cannot be corrected. `deploy.ts --broadcast` refuses an owner that is not a Safe unless `MAINNET_ALLOW_NON_SAFE_OWNER=yes`. Ownership can also move later (`transferOwnership`, then `acceptOwnership` from the new owner), on both contracts.

**Using the Safe web app on Arc.** Connect each signer with a browser extension wallet (MetaMask, Rabby), which can hold a hardware wallet: for Arc the app has its direct WalletConnect and Trezor options switched off. Create the Safe with the network set to Arc, 2 of 3 or better. For each call: open the Safe, Apps, Transaction Builder; enter the contract address, value 0, switch on "Custom data" and paste the calldata; add it, create the batch and send it. The other signers confirm it under Transactions, and the last one executes it. The app offers no transaction simulation on Arc, so compare the data with the script's output before signing. Rehearse once on Arc Testnet.

**Raw call fallback, if the web app will not do it.** The same call, sent to the Safe itself with Foundry. Each signer except the sender approves the hash on chain, then the sender executes it, after an `eth_call` that stands in for the simulation the web app lacks. Tested on 2026-12-24 on a local fork of Arc Mainnet with a 2-of-3 Safe 1.4.1 (every setup call, pause and unpause), with test keys in place of `--ledger`; it was not run with a hardware wallet. Do one call at a time, because the hash includes the Safe's nonce.

```powershell
$cast = "$HOME\.foundry-v1.7.1\cast.exe"; $rpc = "https://rpc.mainnet.arc.io"
$safe = "<SAFE>"; $to = "<CONTRACT>"; $data = "<CALLDATA>"
$a = "<SIGNER_A>"; $b = "<SIGNER_B, the sender>"; $zero = "0x0000000000000000000000000000000000000000"
$nonce = & $cast call $safe "nonce()(uint256)" --rpc-url $rpc
$hash = & $cast call $safe "getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256)(bytes32)" $to 0 $data 0 0 0 0 $zero $zero $nonce --rpc-url $rpc
$hash
```

Signer A, after checking that the hash is the same on their own machine (with more than two signatures needed, every approver but the sender does this):

```powershell
& $cast send $safe "approveHash(bytes32)" $hash --rpc-url $rpc --ledger
```

Signer B. The signature list must be sorted by address and hold every approver; the first command must print `true` before you run the second:

```powershell
$sigs = "0x" + (($a, $b | Sort-Object { $_.ToLower() } | ForEach-Object { "000000000000000000000000" + $_.Substring(2).ToLower() + ("0" * 64) + "01" }) -join "")
& $cast call $safe "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)(bool)" $to 0 $data 0 0 0 0 $zero $zero $sigs --from $b --rpc-url $rpc
```

```powershell
& $cast send $safe "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)" $to 0 $data 0 0 0 0 $zero $zero $sigs --rpc-url $rpc --ledger
```

**Emergency calls, keep them with the signers** (to = the order contract, value 0; `cast calldata` is part of Foundry):

| Action | Data |
| --- | --- |
| Pause: new orders and executions stop; cancel, refund and withdraw keep working | `0x8456cb59` |
| Unpause | `0x3f4ba83a` |
| Disable a router, at once | `cast calldata "disableSwapTarget(address)" <ROUTER>` |
| Disable a token, at once | `cast calldata "disableToken(address)" <TOKEN>` |
| Drop a queued change | `cast calldata "cancelConfig(bytes32)" <CHANGE_ID>` |

**Changing the flat keeper fee** (USDC units, 6 decimals; 20000 = 0.02 USDC; no redeploy):

1. Raise: `cast calldata "queueParam(uint8,uint256)" 4 20000`, wait `configDelay`, then apply the call `apply-config.ts` prints (it lapses 14 days after it is ready). A raise also applies to orders that are already open, because the fee is read when an order executes.
2. Lower, at once: `cast calldata "setKeeperFlatFee(uint256)" <UNITS>`.
3. Then put the same number in `deploy/mainnet-config.json` (`keeperFlatFeeUnits`), or `verify.ts` reports a FAIL. The keeper reads the fee from the chain every 30 s and the app reads it live, so nothing is rebuilt or restarted.

**The settings**, in the order to make them:

1. Treasury: `setTreasury` (instant).
2. Protocol fee: start at 0. Raising it is queued behind the timelock (ceiling 3%). Lowering is instant.
3. Keeper fee (ceiling 1%): lowering is instant, raising is queued behind the timelock, like the protocol fee. Raising the delay is instant; lowering it is queued.
4. Feeds for each supported token (queued, then applied).
5. Swap routers (queued, then applied). Allow only reviewed routers: KyberSwap `0x6131B5fae19EA4f9D964eAc0408E4408b66337b5`, and 0x AllowanceHolder from 0x's own documentation. Never allowlist a token contract or anything that holds privileges over the orders contract.
6. Limits (`setLimits`): max slippage, minimum DCA interval, max DCA buys. Minimum order size (`setMinOrderQuote`): 5 USDC on mainnet.
7. Keeper allowlist: leave it off at first (anyone may execute and earn the fee). Turn it on only if you want your keeper to be the only executor; then add the keeper address first.

Anything the brief calls "dynamic" is a setter with a ceiling. The ceilings (3% protocol fee, 1% keeper fee, 50% slippage cap, 14 day delay cap) are compiled in. Raising one needs a new contract.

## 4. Environment

```bash
bun run scripts/coolify/gen-env.ts --mainnet --new-keeper-key --out deploy/coolify/production.env
```

This writes secrets (admin token, encryption key, database and Redis passwords, keeper key) into a git-ignored file. Open it yourself, never paste it into a chat or a ticket.

**On a stack that already runs, do not replace its environment with this file.** The database keeps its old password, so the new one locks the services out, and API keys saved with the old `SECRETS_ENCRYPTION_KEY` can no longer be read. Write to another git-ignored file (`--out deploy/coolify/production.new.env`), copy only `KEEPER_PRIVATE_KEY_ARC` and `RELAYER_PRIVATE_KEY_ARC` from it, delete it, and add `KEEPER_REQUIRE_PROFIT=false` (left empty it means `true` on mainnet, and a gas spike would stall fills).

Fill in by hand:

- `VITE_ORDERS_ADDRESS_ARC_MAINNET`, `VITE_ORDERS_DEPLOY_TX_ARC_MAINNET`
- `PLATFORM_ADMIN_ADDRESSES` (admins, plus the owner when it is a single-key wallet)
- `ALLOWED_ORIGINS` (your public origin, scheme and host only, for example `https://tactora.xyz`; the preflight fails on it once mainnet is configured if it is empty, has a path or a default port, or is plain http)
- `RPC_PRIMARY_URL_Arc` (optional, your own provider; server side, so a key is safe there), with the public list left in `RPC_URL_Arc` and `VITE_RPC_URL_ARC` as the fallback. It can be added after the deploy: [rpc-scaling.md](rpc-scaling.md#adding-alchemy-or-another-paid-endpoint-after-deployment)
- `KEEPER_WS_URL_ARC` (WebSocket RPC) if your provider offers one
- `PLATFORM_FEE_BPS` and `PLATFORM_FEE_RECIPIENT` if you want a swap fee (together; max 100)
- `ZEROEX_API_KEY` if you want 0x as a second quote source
- `VITE_CIRCLE_CLIENT_KEY` only after setting the Passkey Domain in the Circle Console (and a Gas Station policy for sponsored mainnet gas)

Fund the keeper wallet with a few USDC. Then:

```bash
bun run scripts/coolify/preflight.ts deploy/coolify/production.env
```

Preflight reads the chain: the RPC is the right network, the contract exists, who owns it, whether the keeper has gas and is not the owner key, whether the keeper is allowed to execute, whether the protocol fee has a treasury.

## 5. Deploy the stack

Coolify: new Docker Compose resource from the repository, compose file `/docker-compose.yml`, paste the environment file (the images are prebuilt, so every variable is read at container start and `web` writes the `VITE_*` values into `/env.js`), give the `web` service your domain on port 80. Details in [operations.md](operations.md#docker-and-coolify).

Services: `web`, `api`, `keeper-testnet`, `keeper-mainnet`, `indexer-testnet`, `indexer-mainnet`, `postgres`, `redis`. Each has a health check and `restart: unless-stopped`.

**Testnet stays up.** The testnet services keep running with their own contract, wallet and workers while mainnet goes live, so you can keep testing. Until you set `VITE_ORDERS_ADDRESS_ARC_MAINNET` the mainnet keeper and indexer idle (the System tab says "contract address is not configured"). Setting or changing mainnet values touches mainnet only. A new mainnet contract: set the new addresses and deploy tx, then recreate `api`, `keeper-mainnet`, `indexer-mainnet` and `web` (Redeploy in Coolify; `docker compose restart` keeps the old values; nothing is rebuilt). The indexer's cursor is kept per chain and contract, so the new contract is indexed from its own deploy block.

## 6. Verify (all of these)

1. `https://<domain>/api/health`: `"ok": true`; keeper `running: true, leader: true, worker: true`; indexer `lagBlocks` near 0, `chainId` 5042, `contract` your address.
2. Visit `https://<domain>/admin` with no wallet: you land on the home page. With a wallet that is not an admin: you land on Trade. Neither sees an admin screen.
3. Connect an admin wallet, open Admin, sign once. System tab: Redis Connected, Database postgres, keeper Running, indexer Running, keeper gas balance above the warning line.
4. Restart the keeper from the System tab. It returns to Running within a few seconds.
5. Place a tiny order with a real small amount, wait for the keeper to fill it, check the explorer, check History. Cancel another to confirm the refund path.

## 7. Day-two operations

| Task | How |
| --- | --- |
| Top up keeper gas | Send USDC to the keeper address shown in System. The page warns under 1 USDC; `ALERT_WEBHOOK_URL` also alerts |
| Hot standby keeper | `KEEPER_REPLICAS=2`. One leads through a Redis lock, the other takes over when the lock expires (within 30 s). A per-order claim prevents both sending the same fill |
| Stop all execution quickly | System tab > Keeper > Pause (workers stop within a few seconds). This does not stop third-party keepers |
| Stop everything on-chain | The owner calls `pause` (single-key: Contract tab > Pause; multisig: the calldata in section 3). New orders and executions stop; cancel, refund and withdraw keep working |
| Rotate the mainnet keeper key | Fund the new wallet, change `KEEPER_PRIVATE_KEY_ARC`, redeploy `keeper-mainnet` only (testnet is unaffected). If the allowlist is on, add the new address first |
| Rotate the admin token | Change `ADMIN_TOKEN`, redeploy `api` |
| Add an admin | Add the address to `PLATFORM_ADMIN_ADDRESSES`, recreate `api` (a plain restart keeps the old value) |
| Replace the contract | There is no upgrade path. Pause the old one, announce, let users cancel, deploy the new one, repeat steps 2 to 6 |
| Backups | `pg-data` (history is rebuildable from the chain), `api-data` (`secrets.json`, `agent-llm.json`; keep a copy of `SECRETS_ENCRYPTION_KEY`) |

### Cutting over to Alchemy Pay As You Go (after the deploy)

A settings change only: no contract is redeployed and no image rebuilt. The public endpoints stay as fallbacks.

1. In your Alchemy account, create an app for Arc Mainnet on Pay As You Go and copy its HTTPS URL (it looks like `https://arc-mainnet.g.alchemy.com/v2/<KEY>`). The free tier serves log searches over 10 blocks only, so it would not help history. Keep the key out of chats, tickets and every `VITE_` setting.
2. Add `RPC_PRIMARY_URL_Arc=<that URL>` to the server environment. Leave `RPC_URL_Arc` and `VITE_RPC_URL_ARC` as they are. Optional: `KEEPER_WS_URL_ARC=wss://...` to wake the keeper on new orders.
3. Recreate `api`, `keeper-mainnet` and `indexer-mainnet`. In Coolify: save the variable and Redeploy. With plain Compose (a `docker compose restart` keeps the old values, so do not use it):

   ```bash
   docker compose --env-file deploy/coolify/production.env up -d --no-deps api keeper-mainnet indexer-mainnet
   ```

4. Check: `bun run scripts/coolify/preflight.ts deploy/coolify/production.env` prints the primary's host (never the key) and warns if it refuses a 1,000 block log search; `https://<domain>/api/health` is `"ok": true`; Admin, System shows the keeper and indexer Running with little lag and no new errors.
5. To go back: remove the variable and recreate the same three services.


## 8. If something looks wrong

| Symptom | Check |
| --- | --- |
| System tab says "No worker reporting" | Is the container running? Are `REDIS_URL` and `DATABASE_URL` (built from the passwords) valid? Look at the worker's logs |
| Keeper shows Standby on every replica | Redis lock held by a dead process: it expires on its own. If Redis restarted without persistence, it clears |
| Orders do not fill | Keeper gas, the profit gate, missing feed for the token, allowlist on and keeper not listed, or the aggregator has no route |
| Indexer lag grows | RPC rate limit (add a second RPC URL), or a worker restart loop (logs) |
| 429 for everyone | `TRUSTED_PROXY_HOPS` too low behind the proxy |
| Admin sign-in fails | The wallet is not in `PLATFORM_ADMIN_ADDRESSES` (recreate `api` after changing it), or Redis is configured but down |
