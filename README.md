# Tactora

Tactora (tactora.xyz): AI-assisted, non-custodial trading terminal on Arc, Circle's chain where USDC is the gas token. Market swaps go through a quote gateway (KyberSwap, 0x, test routers on testnet). Conditional orders (limit, stop-loss, take-profit, stop-limit, trailing stop, OCO) and recurring buys (DCA) are escrowed in the `ArcTradeOrders` contract and executed by permissionless keepers. Around that: a Markets page, a wallet dashboard, a command-driven Agent, a CCTP bridge, gasless order creation, and an admin dashboard for the operator. The interface is a soft glass terminal in light and dark ([DESIGN.md](DESIGN.md)) that works like an app on phones.

The contracts are unaudited and none is deployed on Arc mainnet from this repository. Arc Testnet runs the full stack with a clearly labelled test harness.

## Where to read

| You want | Read |
| --- | --- |
| What the product does, what is testnet only, what is not verified | [docs/features.md](docs/features.md) |
| How the parts fit and what each may do | [docs/architecture.md](docs/architecture.md) |
| Run, configure, deploy on Docker or Coolify, scale, troubleshoot | [docs/operations.md](docs/operations.md) |
| Go live on Arc mainnet | [docs/go-live-checklist.md](docs/go-live-checklist.md), [docs/mainnet-runbook.md](docs/mainnet-runbook.md) |
| Every other topic | [docs/README.md](docs/README.md) (index) |
| Bengali guide | [docs/guide-bn.md](docs/guide-bn.md) |
| Agent and repository conventions | [AGENTS.md](AGENTS.md) |

## Development

Prerequisites: Bun (`.bun-version`), Foundry (`.foundry-version`).

```bash
bun install
bun run dev              # frontend on :5173, proxies /api to :3001
bun run server           # backend on :3001 (ROLE=all, SQLite in ./data)
bun run check            # lint and typecheck
forge test               # contract tests (bun run contracts:test)
```

Put your settings in a local `.env`; every variable is explained in [docs/operations.md](docs/operations.md#configuration-reference). Secrets stay on the backend and never carry a `VITE_` prefix. Never commit `.env`.

The env templates (`.env.example`, `deploy/coolify/production.env.example`) and the bun unit tests (`tests/`) are kept outside this repository. The production template can be written again with `bun run scripts/coolify/gen-env.ts --template --mainnet --out deploy/coolify/production.env.example --force`.

## Testnet test assets

Arc Testnet has no Chainlink feeds and no aggregator, so the project ships a harness: test tokens (tBTC, tETH, tSOL) with public, settable price feeds and test swap routers. It lets you try every order type on real contracts. Prices there are not market prices. See [docs/testnet-harness.md](docs/testnet-harness.md).

## Fees

Gas is paid in USDC. Orders pay a protocol fee and a flat keeper fee, both in USDC, set on the contract by its owner within fixed ceilings. Market swaps can carry a platform fee in USDC taken by the aggregator (`PLATFORM_FEE_BPS`, at most 1%). The bridge fee is a contract setting and is 0% today. The table is in [docs/features.md](docs/features.md#fees-at-a-glance).

## Tech stack

React 18, Vite, TypeScript, Tailwind, wagmi, viem, Lightweight Charts. Bun backend (`server/`) with SQLite or Postgres and optional Redis. Solidity with OpenZeppelin and Foundry in `contracts/`.
