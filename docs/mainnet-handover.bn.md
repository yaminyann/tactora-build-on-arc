# Tactora mainnet: কে কী করবে, কার access কী, কীভাবে setup হবে

তারিখ: 2026-12-26। Branch: `audit/mainnet-readiness`।

**অবস্থা: mainnet broadcast No-Go।** mainnet-এ কিছুই পাঠানো হয়নি, contract-এর কোনো কোড বদলায়নি।

সব command চালাবেন এই folder-এ (মূল `F:\tactora.xyz` অন্য branch-এ আছে):

```powershell
cd F:\tactora.xyz\.claude\worktrees\mainnet-audit
```

পূর্ণ বিবরণ (ইংরেজি): [readiness report](../DEPLOYMENT_READINESS_REPORT.md), [runbook](mainnet-runbook.md)।

## 0. সবচেয়ে সহজ পথ (নতুনদের জন্য)

Claude আপনাকে কোনো seed phrase বা private key বানিয়ে দেবে না, mainnet-এ deploy-ও করবে না। chat-এ লেখা সবকিছু সংরক্ষিত থাকে, তাই সেখানে দেখানো key আর গোপন নয়। key যার, টাকা ও contract-এর নিয়ন্ত্রণ তার। আর mainnet deploy ফেরানো যায় না। কেউ আপনার seed phrase বা private key চাইলে দেবেন না।

আপনি নিজেই পারবেন: `scripts/mainnet/guided.ps1` প্রতিটি ধাপে কী করতে হবে তা বলে দেয়। এই পথে Safe লাগে না (নিচের অংশগুলোতে যেখানে Safe-এর কথা আছে, সেটি বেশি নিরাপদ পথ)।

### কোন wallet

**MetaMask** (metamask.io থেকে browser extension; বিজ্ঞাপন বা অন্য link থেকে নয়)। seed phrase MetaMask নিজেই আপনাকে দেখাবে: কাগজে লিখে রাখুন, ছবি তুলবেন না, কাউকে পাঠাবেন না।

deploy-এর জন্য কোনো website-এ "connect wallet" করতে হয় না। contract বসার পরে `tactora.xyz/admin`-এ এই wallet connect করবেন।

MetaMask-এ network যোগ করুন (Add a custom network):

| ঘর | মান |
| --- | --- |
| Network name | `Arc` |
| RPC URL | `https://rpc.mainnet.arc.io` |
| Chain ID | `5042` |
| Currency symbol | `USDC` |
| Block explorer | `https://explorer.arc.io` |

### কয়টি wallet

| Wallet | কাজ | Arc-এ কত USDC | key কোথায় যাবে |
| --- | --- | --- | --- |
| MetaMask Account 1 | deploy, contract owner, fee পাওয়া (treasury) | প্রায় 3 | শুধু script-এর লুকানো prompt-এ, deploy ও apply-এর সময় |
| Keeper (নতুন, অংশ 4.3-এর `cast wallet new`) | order চালানো | প্রায় 3 | শুধু Coolify-র `KEEPER_PRIVATE_KEY_ARC` |

Relayer লাগে না (gasless বন্ধ থাকবে)।

**যা মেনে নিচ্ছেন:** এখানে একটি key-ই সব। সেটি চুরি গেলে বা হারালে contract-এর নিয়ন্ত্রণ যায়। পরে Safe বানিয়ে ownership সরানো যায় (`transferOwnership`, তারপর Safe থেকে `acceptOwnership`; order contract ও bridge receiver দুটোতেই), আর `setTreasury` দিয়ে fee-র ঠিকানা।

### USDC আনা

পাঠানোর সময় network **Arc** বেছে নিতে হবে। Ethereum বা অন্য network-এ পাঠালে Arc-এ দেখা যাবে না। আগে 1 USDC পাঠিয়ে MetaMask-এর Arc network-এ এসেছে কিনা দেখুন। কোন exchange সরাসরি Arc-এ পাঠায় তা যাচাই করা হয়নি; আপনার exchange-এ Arc না থাকলে পাঠাবেন না, আগে উপায় খুঁজুন। keeper-এর ঠিকানায় পরে MetaMask থেকেই পাঠাতে পারবেন।

### ধাপ

1. Account 1-এর **ঠিকানা** (public, `0x...`) config-এর `owner` ও `treasury`-তে বসবে, সাথে দুটি cap (অংশ 4.2)। ঠিকানাটি দিলে Claude বসিয়ে check চালাতে পারে।
2. Check (key লাগে না, কিছু পাঠায় না):

```powershell
powershell -ExecutionPolicy Bypass -File F:\tactora.xyz\.claude\worktrees\mainnet-audit\scripts\mainnet\guided.ps1
```

3. অংশ 4.1: merge, images, redeploy।
4. Deploy: Start menu থেকে **নিজের Windows PowerShell** খুলুন (Claude app-এর Terminal panel নয়)।

```text
powershell -ExecutionPolicy Bypass -File F:\tactora.xyz\.claude\worktrees\mainnet-audit\scripts\mainnet\guided.ps1 -Deploy
```

script private key চাইবে (MetaMask > Account 1 > Account details > private key; paste করতে right-click; screen-এ কিছু দেখাবে না), তারপর `SINGLE` ও `DEPLOY` লিখতে বলবে। শেষে Documents folder-এ একটি copy রাখে ও 5টি env লাইন দেখায়। key copy করার আগে Windows-এর clipboard history (Settings > System > Clipboard) বন্ধ রাখুন, আর paste করার পরে অন্য কিছু copy করুন।

5. অংশ 4.7: 5টি লাইন ও keeper key Coolify-তে, `PLATFORM_ADMIN_ADDRESSES`-এ Account 1-এর ঠিকানা, তারপর Redeploy।
6. 48 ঘণ্টা পরে একই ভাবে:

```text
powershell -ExecutionPolicy Bypass -File F:\tactora.xyz\.claude\worktrees\mainnet-audit\scripts\mainnet\guided.ps1 -Apply
```

`APPLY` লিখে Account 1-এর key দিন। শেষে "The deployment matches the configuration and this checkout." দেখালে ঠিক আছে।

**External audit হয়নি।** contract-এ bug থাকলে অন্য user-দের টাকা হারাতে পারে, আর তা ফেরানো যায় না। এই ঝুঁকি নেবেন কিনা আপনার সিদ্ধান্ত।

**যা পরীক্ষা হয়েছে:** 2026-12-26-এ এই PC-তে Arc mainnet-এর একটি স্থানীয় নকলে (local fork), মূল্যহীন অস্থায়ী key দিয়ে deploy, ঘড়ি 48 ঘণ্টা এগিয়ে apply ও verify পুরো চলেছে। আসল mainnet-এ কিছু পাঠানো হয়নি। পরীক্ষায় prompt-গুলোর উত্তর স্বয়ংক্রিয়ভাবে দেওয়া হয়েছে; হাতে key paste করে দেখা হয়নি।

## 1. কে deploy করবে

**আপনি।** mainnet-এর কোনো transaction আমি (Claude) পাঠাব না, কোনো private key হাতে নেব না।

| ধাপ | কাজ | কে |
| --- | --- | --- |
| A | branch push ও PR | আমি, আপনি "হ্যাঁ" বললে |
| B | `main`-এ merge, "Images" workflow সবুজ হওয়া | আপনি |
| C | database backup, `TACTORA_TAG` বসিয়ে redeploy, testnet-এ নতুন কোড পরীক্ষা | আপনি (বাইরে থেকে health দেখব আমি) |
| D | External audit | আপনি ও auditor |
| E | Safe বানানো ও test transaction | আপনি |
| F | config-এর বাকি ঘর: ঠিকানা ও cap দেওয়া | আপনি দেবেন; আমি বসিয়ে dry run চালাব |
| G | Deployer-এ 2 USDC, **broadcast** | **শুধু আপনি** |
| H | Safe থেকে owner call | আপনি |
| I | Coolify-তে mainnet env ও redeploy | আপনি |
| J | 48 ঘণ্টা পরে apply-এর calldata বের করা | আমি বা আপনি; Safe থেকে পাঠাবেন আপনি |
| K | `verify.ts` ও health যাচাই | আমি বা আপনি |
| L | explorer-এ source verify, অল্প টাকার smoke test, ঘোষণা | আপনি |

## 2. কার কাছে কোন credential থাকবে

| Credential | কোথা থেকে | কোথায় রাখবেন | আমাকে দেবেন? |
| --- | --- | --- | --- |
| Deployer private key | নতুন wallet (একবার ব্যবহার) | password manager; broadcast-এর সময় আলাদা PowerShell window | **না** |
| Safe signer-দের key ও seed (2 বা 3টি) | hardware বা আলাদা device-এর wallet | offline | **না** |
| Keeper private key | নতুন wallet | শুধু Coolify env | **না** |
| Relayer private key (ঐচ্ছিক) | নতুন wallet | শুধু Coolify env | **না** |
| `ADMIN_TOKEN`, `SECRETS_ENCRYPTION_KEY`, database ও Redis password | চলমান server-এ আছেই | Coolify env; **বদলাবেন না** | **না** |
| Alchemy URL (key সহ) | Alchemy dashboard | Coolify env | **না** |
| 0x, OpenRouter, Gemini, Groq key (ঐচ্ছিক) | যার যার dashboard | Coolify env বা Admin > API keys | **না** |
| GitHub, Coolify, server, domain, Circle Console, Alchemy login | আপনার account | password manager, 2FA সহ | **না** |
| Safe ঠিকানা, treasury ঠিকানা | public | config | হ্যাঁ |
| Platform admin wallet-এর ঠিকানা | public | Coolify env | দরকার হলে |
| Escrow cap ও কোন coin list হবে | আপনার সিদ্ধান্ত | config | হ্যাঁ |

## 3. কার access কী

| কে | কী করতে পারে | কী পারে না |
| --- | --- | --- |
| Safe (contract owner) | fee, feed, router, cap, pause; fee বাড়ানো ও feed/router যোগ 48 ঘণ্টা পরে | user-এর জমা টাকা তুলতে পারে না |
| Deployer | শুধু deploy করে | deploy-এর পরে কোনো অধিকার নেই |
| Keeper wallet | trigger হওয়া order execute করে | কারও টাকায় অধিকার নেই |
| Relayer wallet | gasless ও bridge mint-এর gas দেয় | কারও টাকায় অধিকার নেই |
| Platform admin | `/admin`: monitoring, worker restart, API key, chat model | contract বদলাতে পারে না |
| Coolify বা server admin | সব server secret দেখতে পারে, keeper ও relayer key সহ | Safe বা deployer key পায় না |
| GitHub-এ লিখতে পারে যে | server-এ কোন কোড যাবে, অর্থাৎ user কী সই করবে | |
| আমি (Claude, আপনার PC-তে) | project folder পড়া-লেখা, command চালানো, public তথ্য পড়া, `gh` login দিয়ে আপনার GitHub-এ (repo admin) | mainnet transaction পাঠাব না; Coolify বা server-এর login আমাকে দেওয়া হয়নি |

দুটি বিষয় জেনে রাখুন:

- repo **public**, আর `main` branch-এ কোনো protection নেই। GitHub-এ 2FA রাখুন এবং `main`-এ branch protection চালু করুন।
- branch push করলে audit report ও তাতে লেখা findings সবাই দেখতে পাবে। চলমান site-এ fix পৌঁছায় merge ও redeploy-এর পরে, তাই push-এর পর দেরি না করাই ভালো।

## 4. ধাপে ধাপে setup

### 4.1 নতুন কোড server-এ (ধাপ A থেকে C)

tactora.xyz এখন চলছে testnet-এ (order contract v3), mainnet contract বসানো নেই। Server-এর image শুধু `main` থেকে build হয়, তাই merge-এর আগে redeploy করলে পুরোনো কোডই থাকবে।

1. push ও PR, তারপর `main`-এ merge।
2. "Images" workflow সবুজ হওয়া পর্যন্ত অপেক্ষা।
3. Server-এ Postgres backup (`<postgres-container>` পাবেন `docker ps` থেকে):

```bash
docker exec <postgres-container> pg_dump -U tactora tactora > tactora-backup.sql
```

4. Coolify-তে `TACTORA_TAG=<merge commit-এর পুরো sha>`, তারপর Redeploy। database-এর দুটি schema ধাপ নিজে থেকে চলবে।
5. mainnet ঠিকানা বসানোর **আগেই** testnet-এ পরীক্ষা করুন: market buy, একটি limit order, cancel, Admin > System।

### 4.2 Safe ও config (ধাপ E, F)

- app.safe.global-এ network **Arc**, 2-of-3 বা বেশি; browser extension wallet দিয়ে সই। একটি নিরীহ transaction execute করে দেখুন। Arc-এ app simulation দেখায় না।
- signer wallet-এ কিছু USDC রাখুন (gas)।

`deploy/mainnet-config.json`-এ **4টি ঘর বাকি**:

| ঘর | কী দেবেন |
| --- | --- |
| `owner` | Safe-এর ঠিকানা (ভুল দিলে পরে সংশোধন অসম্ভব) |
| `treasury` | fee পাওয়ার ঠিকানা (Safe-ও হতে পারে) |
| `usdcEscrowCap` | যেমন `"10000"`; `"0"` মানে সীমা নেই |
| `tokens[0].escrowCap` | coin-টির cap; `"0"` মানে সীমা নেই |

বসানো হয়ে গেছে (2026-12-26-এ chain-এ যাচাই, Chainlink directory-র সাথে মেলে):

- `usdcFeed` = `0x84EA90AC252Dc437031461836DB5164219147905` (USDC / USD)
- `tokens[0].feed` = `0xa109B535C70C8Be9995be64Bb6751AcDB27e03De` (BTC / USD, cirBTC-র জন্য)

**Coin-এর সিদ্ধান্ত।** cirBTC-র নিজের feed নেই; BTC-র চেয়ে সস্তায় চললে buy order যে পূরণ করে সে পার্থক্য রেখে দিতে পারে (report O6)। আমার পরামর্শ: launch-এ cirBTC-র বদলে EURC (token `0xbef5f6d51cb62b58e6a8f77868681825c6fe21c1`, feed `0x361b95c10b76Ca3f35C686d423e43A951755Bf23`), cap ছোট রাখা। cap যেকোনো সময় সাথে সাথে বদলানো যায়; নতুন coin যোগ করতে 48 ঘণ্টা লাগে। কোনো coin না রাখলে কোনো order বা DCA বানানো যাবে না।

**Router।** `swapTargets`-এর দ্বিতীয়টি 0x-এর। 0x key না নিলে ওই line মুছে দিতে পারেন (পরে যোগ করতে 48 ঘণ্টা)।

### 4.3 Wallet বানানো ও fund করা

আলাদা Windows PowerShell window-এ চালান। **Claude app-এর Terminal panel-এ নয়**, কারণ সেখানকার লেখা আমি পড়তে পারি।

```powershell
& "$HOME\.foundry-v1.7.1\cast.exe" wallet new
```

প্রতিবার একটি নতুন ঠিকানা ও private key দেখায়। দরকার: deployer, keeper, আর gasless চাইলে relayer। key সাথে সাথে password manager-এ রাখুন, তারপর window বন্ধ করুন।

| Wallet | Arc mainnet-এ কত USDC |
| --- | --- |
| Deployer | 2 |
| Keeper | কয়েক USDC |
| Relayer | কয়েক USDC |
| Safe-এর যে signer execute করবে | অল্প |

### 4.4 Dry run (কিছু পাঠায় না, key লাগে না)

```powershell
cmd /c mklink /J node_modules F:\tactora.xyz\node_modules
```
```powershell
& "$HOME\.foundry-v1.7.1\forge.exe" build
```
```powershell
& "$HOME\.bun\bin\bun.exe" run scripts/mainnet/deploy.ts
```

fingerprint মিলতে হবে:

| Contract | Fingerprint |
| --- | --- |
| `ArcForwarder` | `0x3a21088a6e8c6bbd07b354bbd23aa3fff5004ca5d76118924bb4ed95382268ed` |
| `ArcTradeOrders` | `0x652f5117dfe1830b40adbdae9d3333516911c4d9fe187ab31d7f628d583e8615` |
| `ArcBridgeReceiver` | `0xb4703ba1503f3617c6f63590d37117dc200897583f8774494314e3feedf62468` |

2026-12-26-এ অস্থায়ী owner, treasury ও cap দিয়ে dry run পাস করেছে: তিনটিই মিলেছে, খরচ আনুমানিক 0.23 USDC (সর্বোচ্চ 0.27)। **একটিও না মিললে broadcast করবেন না।**

### 4.5 Broadcast (শুধু আপনি, audit ও বাকি সব শেষ হলে)

আলাদা Windows PowerShell window-এ, উপরের folder-এ। হাতে command না লিখে `scripts/mainnet/guided.ps1 -Deploy` চালালেও হয় (অংশ 0)। নিচের line-গুলো ইচ্ছা করে comment করা।

**key command-এর ভেতরে টাইপ করবেন না।** আপনার PowerShell প্রতিটি command history file-এ রাখে। নিচের প্রথম line key আলাদা করে চায়, তাই key history-তে যায় না। MetaMask থেকে key নিলে সামনে `0x` যোগ করুন; paste করতে right-click ব্যবহার করুন।

```powershell
# $env:MAINNET_DEPLOYER_PRIVATE_KEY = [System.Net.NetworkCredential]::new('', (Read-Host 'Deployer key' -AsSecureString)).Password
```
```powershell
# $env:MAINNET_CONFIRM = "DEPLOY_TO_MAINNET"
```
```powershell
# & "$HOME\.bun\bin\bun.exe" run scripts/mainnet/deploy.ts --broadcast
```
```powershell
# Remove-Item Env:MAINNET_DEPLOYER_PRIVATE_KEY, Env:MAINNET_CONFIRM
```

তারপর window বন্ধ করুন, clipboard খালি করুন, আর এই দুটি file অন্য নিরাপদ জায়গায় copy করুন: `deploy/mainnet-config.json` ও `deploy/mainnet-deployment.json`। দুটোই git-এ যায় না।

### 4.6 Safe থেকে owner call (ধাপ H)

script যে calldata ছাপায় (cirBTC বা অন্য একটি coin, আলাদা treasury ও দুটি cap থাকলে 11টি; 0x router মুছলে 10টি) সেগুলো Transaction Builder-এ: `to` = ছাপানো ঠিকানা, value 0, "Custom data"-য় calldata। web app কাজ না করলে runbook section 3-এর raw call।

### 4.7 Coolify env (ধাপ I)

**চলমান env মুছবেন না, পুরো নতুন file-ও বসাবেন না।** শুধু নিচের line-গুলো যোগ করুন:

```text
VITE_ORDERS_ADDRESS_ARC_MAINNET=<deploy output>
VITE_ORDERS_DEPLOY_TX_ARC_MAINNET=<deploy output>
VITE_FORWARDER_ADDRESS_ARC_MAINNET=<deploy output>
VITE_BRIDGE_RECEIVER_ADDRESS_ARC_MAINNET=<deploy output>
VITE_BRIDGE_RECEIVER_DEPLOY_TX_ARC_MAINNET=<deploy output>
KEEPER_PRIVATE_KEY_ARC=<keeper key, 0x সহ>
RELAYER_PRIVATE_KEY_ARC=<relayer key, gasless চাইলে>
KEEPER_REQUIRE_PROFIT=false
KEEPER_WS_URL_ARC=wss://rpc.mainnet.arc.io
RPC_URL_Arc=https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.drpc.mainnet.arc.io,https://rpc.quicknode.mainnet.arc.io
VITE_RPC_URL_ARC=https://rpc.mainnet.arc.io,https://rpc.blockdaemon.mainnet.arc.io,https://rpc.drpc.mainnet.arc.io,https://rpc.quicknode.mainnet.arc.io
RPC_PRIMARY_URL_Arc=<Alchemy URL, ঐচ্ছিক>
```

সাথে দেখে নিন: `ALLOWED_ORIGINS` = `https://tactora.xyz`, `PLATFORM_ADMIN_ADDRESSES`-এ আপনার admin wallet। `KEEPER_REQUIRE_PROFIT` খালি থাকলে mainnet-এ `true` ধরা হয়, তখন gas বাড়লে order আটকে থাকে। `VITE_DEFAULT_NETWORK` এখন `arc-testnet`-ই রাখুন।

তারপর **Redeploy**। Coolify ছাড়া সাধারণ Compose হলে server-এ:

```bash
docker compose --env-file deploy/coolify/production.env up -d --no-deps api keeper-mainnet indexer-mainnet web
```

`docker compose restart` পুরোনো মানই রেখে দেয়।

### 4.8 48 ঘণ্টা পরে (ধাপ J থেকে L)

```powershell
& "$HOME\.bun\bin\bun.exe" run scripts/mainnet/apply-config.ts
```

ছাপানো 6টি call (0x router মুছলে 5টি) Safe থেকে পাঠান, ready হওয়ার 14 দিনের মধ্যে। তারপর:

```powershell
& "$HOME\.bun\bin\bun.exe" run scripts/mainnet/verify.ts
```

`verify.ts` পাস করলে explorer.arc.io-তে source verify, ছোট order দিয়ে pause ও cancel-এর মহড়া, অল্প টাকার smoke test, তারপর ঘোষণা ও `VITE_DEFAULT_NETWORK=arc`। প্রথম 48 ঘণ্টা order বা DCA চলবে না; market swap ও bridge চলবে।

## 5. আর্কিটেকচার ও service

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

কোনো contract proxy নয়, তাই upgrade নেই। বিপদে: pause, user-দের cancel, তারপর নতুন contract।

"Worker" নামে আলাদা service নেই: `server/worker.ts` keeper ও indexer container-গুলো চালায় (`ROLE=keeper` বা `ROLE=indexer`)।

| Service | কাজ | mainnet env |
| --- | --- | --- |
| `api` | quote, admin, history, relayer, RPC proxy, chat, alert | contract-এর 5টি লাইন, `RELAYER_PRIVATE_KEY_ARC`, `ALLOWED_ORIGINS`, `PLATFORM_ADMIN_ADDRESSES`, RPC |
| `keeper-mainnet` | order ও DCA execute | order contract, `KEEPER_PRIVATE_KEY_ARC`, `KEEPER_WS_URL_ARC`, `KEEPER_REQUIRE_PROFIT`, RPC |
| `indexer-mainnet` | event database-এ লেখা | order contract ও deploy tx, RPC |
| `web` | app | order contract ও deploy tx, `VITE_RPC_URL_ARC`, `VITE_DEFAULT_NETWORK` |
| `keeper-testnet`, `indexer-testnet`, `postgres`, `redis` | আগের মতোই | নতুন কিছু লাগে না |

### পরে কিছু বদলালে কোনটি recreate

| বদলালেন | recreate |
| --- | --- |
| contract-এর 5টি লাইন | `api`, `keeper-mainnet`, `indexer-mainnet`, `web` |
| `KEEPER_PRIVATE_KEY_ARC`, `KEEPER_WS_URL_ARC` | `keeper-mainnet` |
| `KEEPER_REQUIRE_PROFIT` | `keeper-mainnet`, `keeper-testnet` |
| `RELAYER_PRIVATE_KEY_ARC`, `PLATFORM_ADMIN_ADDRESSES`, `ALLOWED_ORIGINS`, `PLATFORM_FEE_*` | `api` |
| `RPC_PRIMARY_URL_Arc` | `api`, `keeper-mainnet`, `indexer-mainnet` |
| `VITE_DEFAULT_NETWORK` | `api`, `web` |

### Alchemy পরে যোগ করা

Pay As You Go app (Arc Mainnet) বানিয়ে `RPC_PRIMARY_URL_Arc=https://arc-mainnet.g.alchemy.com/v2/<KEY>` যোগ করুন (কখনো `VITE_` setting-এ নয়), `api`, `keeper-mainnet`, `indexer-mainnet` recreate করুন। contract redeploy বা image rebuild লাগে না। ফেরত যেতে variable মুছে একই তিনটি recreate করুন।

### যাচাই

`https://tactora.xyz/api/health`-এ `networks.arc.contract` আপনার ঠিকানা, `networks.arc.keeper.running` ও `leader` true, `networks.arc.indexer.lagBlocks` 0-এর কাছে।

## 6. Deploy-এর পরে যা হাতে পাবেন

- 3টি contract ঠিকানা, deploy tx ও block (terminal ও `deploy/mainnet-deployment.json`)
- 5টি env লাইন
- Safe-এর owner call-গুলো (নাম, `to`, `data`)
- 48 ঘণ্টা পরে 6টি `applyConfig` call
- `verify.ts`-এর output: "The deployment matches the configuration and this checkout."

নিজে থেকে হয় না: explorer-এ source verification, keeper ও relayer wallet, server env, audit report।

## 7. জানা ছোট সমস্যা

Docker-এ Admin > Wallets-এর "Bridge receiver set" সবসময় "No" দেখায়, কারণ `web` service ওই মানটি পায় না। bridge-এর কাজে প্রভাব নেই; ঠিক করা হয়নি।
