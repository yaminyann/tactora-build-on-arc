# Tactora documentation

Tactora is a non-custodial trading terminal on Arc. Users swap through a quote gateway, place escrowed conditional orders (limit, stop-loss, take-profit, stop-limit, trailing stop, OCO) and recurring buys (DCA), bridge USDC in with CCTP, and can drive it all from a command-driven Agent. Funds stay in a contract the user can always exit; anyone can execute an order once its condition is met.

Each page names the date it was checked against the code. Facts about third-party networks and APIs (0x, KyberSwap, Chainlink, Circle) come from the dates given in `AGENTS.md`; re-check them before relying on them. Anything not run from this repository is marked "not verified" where it appears.

## Start here

| If you want to | Read |
| --- | --- |
| Know what the product does and what is testnet only or unverified | [features.md](features.md) |
| Understand how the pieces fit and what each may do | [architecture.md](architecture.md) |
| Run, configure, deploy, scale and troubleshoot | [operations.md](operations.md) |
| Launch on Arc mainnet | [the readiness report](../DEPLOYMENT_READINESS_REPORT.md) (open gates first), [go-live-checklist.md](go-live-checklist.md), then [mainnet-runbook.md](mainnet-runbook.md); hand-over summary in Bengali: [mainnet-handover.bn.md](mainnet-handover.bn.md) |
| Get every API key and account | [api-keys.md](api-keys.md) |
| See what is planned, in progress or blocked | [implementation-tracker.md](implementation-tracker.md) |

## Contract

| Doc | Contents |
| --- | --- |
| [contract-reference.md](contract-reference.md) | Every function, event, error and struct, and the swap-execution algorithm |
| [order-types.md](order-types.md) | Each order type: triggers, minimum-output rules, worked examples |
| [oracle-and-pricing.md](oracle-and-pricing.md) | Price feeds, staleness, decimals, and why the DEX price is not trusted |
| [security.md](security.md) | Trust model, threat table, review history, known limitations |
| [audit-2026-12-mainnet-readiness.md](audit-2026-12-mainnet-readiness.md) | The December 2026 readiness review: what was fixed and what is not proven |
| [gasless.md](gasless.md) | The forwarder, the relayer and signed order requests |
| [bridge.md](bridge.md) | CCTP V2 deposits and withdrawals, the receiver contract and its fee |

## Off-chain system

| Doc | Contents |
| --- | --- |
| [backend-api.md](backend-api.md) | HTTP endpoints, quote gateway, caching, rate limits, error codes |
| [indexer.md](indexer.md) | Event indexer, database, history and swap-report endpoints |
| [rpc-scaling.md](rpc-scaling.md) | RPC rate limits, the endpoint pool and the browser proxy |
| [agent-station.md](agent-station.md) | The command-driven Agent: grammar, confirmation flow, model, voice, strategies |
| [markets.md](markets.md) | The Markets page and the free market-data sources |
| [admin-panel.md](admin-panel.md) | The admin dashboard, the owner's contract controls, statistics and API keys |
| [frontend.md](frontend.md) | Pages, components, data flow, state and theming |
| [brand-kit.md](brand-kit.md) | The logo as code, the brand assets, how to rebuild them, and the content pages (docs, API, SDK, changelog, announcements) |

## Quality and testing

| Doc | Contents |
| --- | --- |
| [testing.md](testing.md) | Contract and application test suites and how to run them |
| [testnet-harness.md](testnet-harness.md) | Test tokens, test price feeds and test routers for trying every order type on Arc Testnet |
| [test-reports/](test-reports/README.md) | Recorded live testnet campaigns with transaction hashes |
| [social-marketing.md](social-marketing.md) | The social post kit and its honesty rules |
| [glossary.md](glossary.md) | Terms used across the docs |
| [guide-bn.md](guide-bn.md) | A Bengali guide to the product. It still carries the Lumarc name and predates several features, so check it against [features.md](features.md) |

## Repository map

```
contracts/                     ArcTradeOrders, ArcForwarder, ArcBridgeReceiver, testnet/ test contracts, test/ Foundry tests
server/                        Bun backend: API, keeper and indexer workers, gateway, relayer, market data
server/testnet/                Harness deploy and end-to-end scripts (Arc Testnet only)
src/                           React app: trading/ (config, hooks, agent/), components/, wallet/
scripts/                       Checks, mainnet deploy kit (mainnet/), Coolify env tools (coolify/), social kit (social/)
tests/                         bun test suites
deploy/                        nginx config, env templates, mainnet config example
docs/                          this folder
```
