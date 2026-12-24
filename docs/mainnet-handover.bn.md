# Tactora mainnet: আর্কিটেকচার ও হ্যান্ড-ওভার

তারিখ: 2026-12-24। Branch: `audit/mainnet-readiness`।

**অবস্থা: mainnet broadcast No-Go।** নিচের ধাপ 2-এর কাজগুলো বাকি। mainnet-এ কিছুই পাঠানো হয়নি, contract-এর কোনো কোড বদলায়নি।

পূর্ণ বিবরণ (ইংরেজি): [readiness report](../DEPLOYMENT_READINESS_REPORT.md), [runbook](mainnet-runbook.md)।

## 1. আর্কিটেকচার

```text
Browser (wallet সই করে)
   |
  web (nginx) ----/api----> api ------> Postgres, Redis <------ indexer-mainnet
                             |               ^                        |
                             |          keeper-mainnet                |
                             v               v                        v
                           Arc mainnet (chain 5042), RPC দিয়ে
                             |
      ArcForwarder ---> ArcTradeOrders                 ArcBridgeReceiver <--- Circle CCTP
      (owner নেই)       (owner = Safe)                 (owner = Safe)
```

### On-chain

| Contract | কাজ | নিয়ন্ত্রণ |
| --- | --- | --- |
| `ArcTradeOrders` | limit, stop-loss, take-profit, stop-limit, trailing, OCO ও DCA-র টাকা ধরে রাখে; Chainlink দাম যাচাই করে; অনুমোদিত router দিয়ে swap করে | owner = Safe। fee বাড়ানো, feed বা router যোগ 48 ঘণ্টা পরে কার্যকর। user-এর জমা টাকা তুলে নেওয়ার কোনো function নেই |
| `ArcForwarder` | gasless: user-এর সই করা request পৌঁছায় | owner নেই |
| `ArcBridgeReceiver` | CCTP deposit শেষ করে; bridge fee এখন 0 | owner = Safe |

কোনোটা proxy নয়, তাই upgrade নেই। বিপদে পথ: pause, user-দের cancel, তারপর নতুন contract।

বাইরের নির্ভরতা: Arc RPC, KyberSwap (key লাগে না), 0x (key থাকলে), Chainlink, Circle CCTP, Circle passkey (Client Key থাকলে), DexScreener, GeckoTerminal, Coinbase।

### টাকা কোথায় যায়

| লেনদেন | fee |
| --- | --- |
| Order ও DCA fill | protocol 0.10% যায় treasury-তে; flat 0.02 USDC পায় যে execute করে (সাধারণত আপনার keeper) |
| Market swap | contract-এর বাইরে, KyberSwap বা 0x দিয়ে। fee চাইলে `PLATFORM_FEE_BPS` ও `PLATFORM_FEE_RECIPIENT` (default 0) |
| Bridge | 0 |

### Wallet ও দায়িত্ব

| Wallet | কাজ | কত টাকা | key কোথায় |
| --- | --- | --- | --- |
| Deployer | একবার deploy করে | 2 USDC | আপনার terminal-এ, কোনো file-এ নয় |
| Safe (owner) | contract নিয়ন্ত্রণ | যে signer execute করে তার wallet-এ gas-এর USDC | signer-দের কাছে |
| Treasury | fee পায় | লাগে না | আপনার |
| Keeper | execution transaction পাঠায় | কয়েক USDC | `KEEPER_PRIVATE_KEY_ARC`, শুধু `keeper-mainnet` |
| Relayer | gasless ও bridge mint-এর gas দেয় | কয়েক USDC | `RELAYER_PRIVATE_KEY_ARC`, শুধু `api` |
| Platform admin | `/admin`-এ ঢোকে | লাগে না | `PLATFORM_ADMIN_ADDRESSES` (সাধারণ wallet; Safe পারে না) |

## 2. Broadcast-এর আগে: শুধু আপনার কাজ

### 2.0 নতুন কোড server-এ পৌঁছানো (আপনার তালিকার বাইরের, কিন্তু জরুরি)

Server-এর image শুধু `main` থেকে build হয় (`.github/workflows/images.yml`)। এই branch-এর কোনো commit GitHub-এ নেই। এখন redeploy করলে audit-এর fix ছাড়া পুরোনো কোডই চলবে (0x calldata যাচাই, relayer-এর সীমা, paid RPC, passkey indexing, fee notice কিছুই থাকবে না)।

1. Branch push করুন, PR খুলুন, `main`-এ merge করুন।
2. "Images" workflow সবুজ হওয়া পর্যন্ত অপেক্ষা করুন।
3. Server env-এ `TACTORA_TAG=<merge commit-এর পুরো sha>` দিন।

Merge করলে `latest` image-ও বদলে যায়। নতুন কোড প্রথমবার চালু হলে database-এর দুটি schema ধাপ নিজে থেকে চলে। তার আগে Postgres-এর backup নিন: trade history chain থেকে আবার বানানো যায়, কিন্তু chat আর strategy যায় না।

### 2.1 External audit

- Auditor-কে দিন: `contracts/`, `foundry.toml` (`via_ir = true`), branch-এর HEAD (contract সর্বশেষ বদলেছে `d7d9080`-এ), ধাপ 2.5-এর তিন fingerprint।
- কোনো fix এলে bytecode বদলাবে, তাই fingerprint, test ও report আবার করতে হবে।

### 2.2 Safe (chain 5042) ও test transaction

- app.safe.global-এ network **Arc** বেছে 2-of-3 বা তার বেশি Safe বানান। signer-রা browser extension wallet দিয়ে সই করবেন (hardware wallet তার ভেতরে রাখা যায়)।
- একটি নিরীহ transaction পাঠিয়ে execute করুন, যেমন 0 value নিজের ঠিকানায়।
- Arc-এ Safe web app simulation দেখায় না: calldata script-এর output-এর সাথে মিলিয়ে নিন। app কাজ না করলে runbook section 3-এর raw call পদ্ধতি।
- owner ভুল দিলে constructor-এ আর সংশোধন করা যায় না।

### 2.3 `deploy/mainnet-config.json`-এর 6টি ঘর

আজ 6টিই `FILL_IN`।

| ঘর | কী দেবেন |
| --- | --- |
| `owner` | Safe-এর ঠিকানা |
| `treasury` | fee পাওয়ার ঠিকানা (Safe-ও হতে পারে) |
| `usdcFeed` | Chainlink USDC/USD। প্রার্থী: `0x84EA90AC252Dc437031461836DB5164219147905` |
| `usdcEscrowCap` | যেমন `"50000"`; `"0"` মানে সীমা নেই |
| `tokens[0].feed` | cirBTC-র জন্য BTC/USD। প্রার্থী: `0xa109B535C70C8Be9995be64Bb6751AcDB27e03De` |
| `tokens[0].escrowCap` | যেমন `"1"`; `"0"` মানে সীমা নেই |

প্রার্থী ঠিকানা 2026-12-23-এ Chainlink directory থেকে পড়া। বসানোর আগে নিজে মিলিয়ে নিন।

**cirBTC সিদ্ধান্ত:** এর নিজের feed নেই, BTC/USD দিয়ে দাম ধরা হয়। cirBTC যদি BTC-র চেয়ে সস্তায় চলে, buy order যে পূরণ করে সে পার্থক্যটা রেখে দিতে পারে (report O6)।

**সতর্কতা:** cirBTC মুছে অন্য কোনো token যোগ না করলে mainnet-এ **কোনো order বা DCA বানানো যাবে না** (market swap ও bridge চলবে)। EURC নিতে চাইলে: token `0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1`, feed `0x361b95c10b76Ca3f35C686d423e43A951755Bf23`, সাথে `maxStalenessSeconds` ও `escrowCap`।

আগে থেকেই বসানো (মিলিয়ে নিন): flat fee `20000` (0.02 USDC), ন্যূনতম order 5 USDC, protocol fee 10 bps, bridge fee 0, delay 172800 সেকেন্ড।

### 2.4 Deployer-এ 2 USDC

আনুমানিক খরচ 0.24 USDC, সর্বোচ্চ 0.27 (25 gwei ধরে)। dry run চলার সময়ের হিসাব দেখায়।

### 2.5 Fingerprint মিলানো (report section 7)

| Contract | Fingerprint |
| --- | --- |
| `ArcForwarder` | `0x3a21088a6e8c6bbd07b354bbd23aa3fff5004ca5d76118924bb4ed95382268ed` |
| `ArcTradeOrders` | `0x652f5117dfe1830b40adbdae9d3333516911c4d9fe187ab31d7f628d583e8615` |
| `ArcBridgeReceiver` | `0xb4703ba1503f3617c6f63590d37117dc200897583f8774494314e3feedf62468` |

আজকের build তিনটির সাথেই মিলেছে। config-এ কোনো `FILL_IN` বাকি থাকলে dry run fingerprint দেখানোর আগেই থামে। **একটিও না মিললে broadcast করবেন না।**

### Dry run (কিছু পাঠায় না)

```powershell
cd F:\tactora.xyz\.claude\worktrees\mainnet-audit
```
```powershell
cmd /c mklink /J node_modules F:\tactora.xyz\node_modules
```
```powershell
& "$HOME\.foundry-v1.7.1\forge.exe" build
```
```powershell
& "$HOME\.bun\bin\bun.exe" run scripts/mainnet/deploy.ts
```

কাজ শেষে অস্থায়ী link সরাতে:

```powershell
cmd /c rmdir node_modules
```

## 3. Broadcast ও তার পরের ক্রম

Broadcast (ইচ্ছা করে comment করা, আপনার সিদ্ধান্তের পরে):

```powershell
# $env:MAINNET_DEPLOYER_PRIVATE_KEY = "<এখানে type করুন, কোনো file-এ রাখবেন না>"; $env:MAINNET_CONFIRM = "DEPLOY_TO_MAINNET"
```
```powershell
# & "$HOME\.bun\bin\bun.exe" run scripts/mainnet/deploy.ts --broadcast
```

তারপর:

1. ওই terminal বন্ধ করুন।
2. `deploy/mainnet-config.json` ও `deploy/mainnet-deployment.json` অন্য নিরাপদ জায়গায় copy করুন। দুটোই git-ignored এবং শুধু এই worktree folder-এ থাকে। folder মুছে গেলে `apply-config.ts` ও `verify.ts` চলবে না।
3. Safe থেকে script-এর ছাপানো owner call পাঠান: cirBTC থাকলে, treasury আলাদা হলে আর দুটি cap থাকলে মোট 11টি (6টি অপেক্ষায় যায়, 5টি সাথে সাথে)।
4. Server env বসিয়ে service recreate করুন (ধাপ 4), তারপর preflight।
5. প্রতিটি queue call execute হওয়ার 48 ঘণ্টা পরে `apply-config.ts` চালান, ছাপানো 6টি call Safe থেকে পাঠান। ready হওয়ার 14 দিনের মধ্যে না করলে আবার queue করতে হবে।
6. `verify.ts` pass করাতে হবে।
7. Explorer-এ source verify, ছোট order দিয়ে pause ও cancel-এর মহড়া, তারপর অল্প টাকার smoke test।
8. সব ঠিক থাকলে ঘোষণা দিন এবং চাইলে `VITE_DEFAULT_NETWORK=arc` করুন।

প্রথম 48 ঘণ্টা feed আর router চালু না থাকায় order বা DCA বানানো যাবে না। market swap ও bridge তখনও চলবে।

```powershell
& "$HOME\.bun\bin\bun.exe" run scripts/mainnet/apply-config.ts
```
```powershell
& "$HOME\.bun\bin\bun.exe" run scripts/mainnet/verify.ts
```

## 4. Service, দায়িত্ব, env ও recreate

**"Worker" নামে আলাদা কোনো service নেই।** `server/worker.ts` হলো সেই program যা keeper আর indexer container-গুলো চালায়; `ROLE=keeper` বা `ROLE=indexer` দিয়ে কাজ ঠিক হয়। মোট service 8টি: `web`, `api`, `keeper-testnet`, `keeper-mainnet`, `indexer-testnet`, `indexer-mainnet`, `postgres`, `redis`।

| Service | কাজ | mainnet-এর জন্য দরকারি env |
| --- | --- | --- |
| `api` (`ROLE=api`) | quote gateway, admin, history, gasless ও bridge relayer, RPC proxy, chat, alert | contract-এর 5টি লাইন, `RELAYER_PRIVATE_KEY_ARC`, `ALLOWED_ORIGINS`, `PLATFORM_ADMIN_ADDRESSES`, `ADMIN_TOKEN`, `SECRETS_ENCRYPTION_KEY`, RPC; ঐচ্ছিক: `PLATFORM_FEE_*`, `ZEROEX_API_KEY`, `ALERT_WEBHOOK_URL` |
| `keeper-mainnet` (`ROLE=keeper`, `KEEPER_NETWORK=arc`) | trigger হওয়া order ও DCA execute করে, `activateStop`, `pokeTrailing` | `VITE_ORDERS_ADDRESS_ARC_MAINNET`, `KEEPER_PRIVATE_KEY_ARC`, `KEEPER_WS_URL_ARC`, `KEEPER_REQUIRE_PROFIT=false`, RPC |
| `indexer-mainnet` (`ROLE=indexer`, `INDEXER_NETWORK=arc`) | contract event Postgres-এ লেখে, প্রতিবার শেষ 120 block আবার পড়ে | `VITE_ORDERS_ADDRESS_ARC_MAINNET`, `VITE_ORDERS_DEPLOY_TX_ARC_MAINNET` (শুরুর block), RPC |
| `web` | app পরিবেশন; চালুর সময় `VITE_*` মান `/env.js`-এ লেখে | `VITE_ORDERS_ADDRESS_ARC_MAINNET`, `VITE_ORDERS_DEPLOY_TX_ARC_MAINNET`, `VITE_RPC_URL_ARC` (public URL, কখনো key সহ নয়), `VITE_DEFAULT_NETWORK` |
| `keeper-testnet`, `indexer-testnet` | testnet-এর একই কাজ | নিজস্ব `_ARC_TESTNET` মান; mainnet বদলে এদের কিছু হয় না |
| `postgres`, `redis` | data, leader lock, session, rate limit | `POSTGRES_PASSWORD`, `REDIS_PASSWORD` |

- Keeper ও indexer 1টি করে চলে; 2টি দিলে একটি hot standby। কাজ করে কেবল Redis lock ধরা leader।
- contract ঠিকানা বা key না থাকলে worker বসে থাকে, বারবার চেষ্টা করে এবং Admin-এর System tab-এ কারণ দেখায়।
- forwarder আর bridge receiver-এর ঠিকানা `web`-এর লাগে না; browser সেগুলো `api` থেকে পায়।

### চলমান server থাকলে সতর্কতা

`gen-env.ts` নতুন `ADMIN_TOKEN`, `SECRETS_ENCRYPTION_KEY`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD` বানায়। **পুরো file চলমান Coolify env-এর ওপর বসাবেন না**: Postgres পুরোনো password-ই রাখে, তাই সংযোগ ভেঙে যাবে, আর admin থেকে রাখা API key আর পড়া যাবে না।

শুধু এগুলো যোগ করুন:

- deploy-এর ছাপানো 5টি লাইন
- `KEEPER_PRIVATE_KEY_ARC`, `RELAYER_PRIVATE_KEY_ARC`
- `KEEPER_REQUIRE_PROFIT=false` (খালি থাকলে mainnet-এ `true` ধরা হয়; gas বাড়লে order আটকে থাকবে)
- `ALLOWED_ORIGINS`, `PLATFORM_ADMIN_ADDRESSES` (আগে থেকে না থাকলে)

নতুন wallet বানাতে আলাদা file-এ লিখুন, শুধু `_ARC` দিয়ে শেষ হওয়া দুটি key কপি করুন, তারপর file মুছুন:

```powershell
& "$HOME\.bun\bin\bun.exe" run scripts/coolify/gen-env.ts --mainnet --new-keeper-key --out deploy/coolify/production.new.env
```

একদম নতুন server হলে পুরো file ব্যবহার করুন, আর testnet order ঠিকানা v2 নয় সেটা দেখে নিন।

### কোন পরিবর্তনে কোনটি recreate করবেন

| বদলালেন | recreate করুন |
| --- | --- |
| contract-এর 5টি লাইন | `api`, `keeper-mainnet`, `indexer-mainnet`, `web` |
| `KEEPER_PRIVATE_KEY_ARC`, `KEEPER_WS_URL_ARC` | `keeper-mainnet` |
| `KEEPER_REQUIRE_PROFIT` | `keeper-mainnet`, `keeper-testnet` |
| `RELAYER_PRIVATE_KEY_ARC`, `PLATFORM_ADMIN_ADDRESSES`, `ALLOWED_ORIGINS`, `PLATFORM_FEE_*` | `api` |
| `VITE_DEFAULT_NETWORK` | `api`, `web` |
| `RPC_PRIMARY_URL_Arc` | `api`, `keeper-mainnet`, `indexer-mainnet` |
| `TACTORA_TAG` (নতুন কোড) | আগে `pull`, তারপর সব app service |

Coolify-তে: variable save করে **Redeploy**। সাধারণ Compose হলে server-এ (আপনার PC-তে নয়):

```bash
docker compose --env-file deploy/coolify/production.env up -d --no-deps api keeper-mainnet indexer-mainnet web
```

`docker compose restart` পুরোনো মানই রেখে দেয়, তাই এটি ব্যবহার করবেন না।

যাচাই:

- `bun run scripts/coolify/preflight.ts deploy/coolify/production.env` (server-এর পুরো env ওই file-এ থাকতে হবে)
- `https://<domain>/api/health`: `"ok": true`; `networks.arc.contract` আপনার ঠিকানা; `networks.arc.keeper.running` ও `leader` true; `networks.arc.indexer.lagBlocks` 0-এর কাছে
- Admin > System: Redis, database, keeper, indexer ঠিক; keeper-এর gas যথেষ্ট

### Alchemy Pay As You Go-তে যাওয়া (contract redeploy ছাড়া)

শর্ত: চলমান image-এ এই branch-এর কোড থাকতে হবে (ধাপ 2.0)।

1. Alchemy-তে Arc Mainnet-এর জন্য Pay As You Go app বানান; URL: `https://arc-mainnet.g.alchemy.com/v2/<KEY>`। free tier মাত্র 10 block-এর log খোঁজে, তাই history-তে কাজে আসে না।
2. Server env-এ যোগ করুন `RPC_PRIMARY_URL_Arc=<ওই URL>`। কখনো কোনো `VITE_` setting-এ নয়। `RPC_URL_Arc` ও `VITE_RPC_URL_ARC` যেমন আছে থাকবে (fallback)। ঐচ্ছিক: `KEEPER_WS_URL_ARC=wss://...`।
3. `TACTORA_TAG` আগের মতোই রাখুন, যাতে redeploy অন্য কোড না টানে। তারপর তিনটি service recreate করুন:

```bash
docker compose --env-file deploy/coolify/production.env up -d --no-deps api keeper-mainnet indexer-mainnet
```

4. `preflight.ts` চালান (শুধু host দেখায়, key নয়), `/api/health` ও Admin > System দেখুন।
5. ফেরত যেতে: variable মুছে একই তিনটি recreate করুন।

কোনো contract redeploy বা image rebuild লাগে না।

## 5. Deploy-এর পরে যা হাতে পাবেন

| কী | কোথায় |
| --- | --- |
| 3টি contract ঠিকানা, deploy tx, block | terminal ও `deploy/mainnet-deployment.json` |
| 5টি env লাইন: `VITE_ORDERS_ADDRESS_ARC_MAINNET`, `VITE_ORDERS_DEPLOY_TX_ARC_MAINNET`, `VITE_FORWARDER_ADDRESS_ARC_MAINNET`, `VITE_BRIDGE_RECEIVER_ADDRESS_ARC_MAINNET`, `VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_MAINNET` | terminal |
| Safe-এর জন্য owner call (নাম, `to`, `data`) | terminal ও `mainnet-deployment.json`-এর `ownerCalls` |
| `chainId`, `deployedAt`, `deployer`, `owner`, `treasury`, `configDelaySeconds` | `mainnet-deployment.json` |
| 48 ঘণ্টা পরে: 6টি `applyConfig` call ও contract-এর চলতি setting | `apply-config.ts`-এর output |
| "The deployment matches the configuration and this checkout." | `verify.ts`-এর output |

নিজে থেকে হয় **না**: explorer-এ source verification, server env file, keeper ও relayer wallet, audit report।

```bash
forge verify-contract --chain 5042 --show-standard-json-input <address> contracts/ArcTradeOrders.sol:ArcTradeOrders > orders.json
```

বাকি দুটি contract-এর জন্যও একই; তারপর explorer.arc.io-তে browser থেকে জমা দিন।

## 6. পরিষ্কার অবস্থা (2026-12-24, সন্ধ্যা)

- কোনো test server, anvil, forge বা bun process চলছে না; পরীক্ষার port-গুলোতে (3001, 5173, 8545 ইত্যাদি) কেউ শুনছে না।
- `node_modules` link দুপুর 14:23-এ আবার বানানো হয়েছিল; সরানো হয়েছে। মূল folder-এর `node_modules` অক্ষত।
- একটি headless Edge process (PID 21128, সকাল 11:36 থেকে) চলছে। এই repo-র script যে flag দিয়ে browser চালায় তার সাথে মেলে না, তাই এটি বন্ধ করা হয়নি।
- `.scratch/` folder আছে (git-ignored): log, মহড়ার file, Slither install। এতে `PRIVATE_KEY=0x...` ধরনের কোনো লাইন পাওয়া যায়নি।

## 7. জানা ছোট সমস্যা

Docker-এ Admin > Wallets-এর "Bridge receiver set" সবসময় "No" দেখায়, কারণ `web` service ওই মানটি পায় না। bridge-এর কাজে প্রভাব নেই; ঠিক করা হয়নি।
