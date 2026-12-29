# Development

The web app is React, TypeScript, Vite, Tailwind, wagmi and viem (`src/`). The API is a Bun server (`server/`) with SQLite or Postgres and optional Redis.

## Run it locally

You need [Bun](https://bun.sh) at the version in `.bun-version`.

```bash
bun install
bun run server   # API on http://localhost:3001
bun run dev      # web app on http://localhost:5173, sends /api to the API
```

The app talks to Arc Mainnet. There is no test network, so anything you sign uses real funds. Settings go in a local `.env`, which git ignores. Keys stay on the server and never start with `VITE_`.

## Checks

```bash
bun run typecheck
bunx oxlint --type-aware src
bunx oxlint .
```

## Build

`Dockerfile` builds two images, `api` and `web`. GitHub Actions publishes them, and `docker-compose.yml` runs them with Postgres and Redis.

The smart contracts, operator tools and unit tests are not part of this repository.
