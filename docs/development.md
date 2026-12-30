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

## Search and sharing

Each page's title, description, canonical address and structured data are in `src/content/seo.ts`. The web build writes one HTML file per page from it, with `sitemap.xml`, `llms-full.txt` and a 404 page (`deploy/build/seo-pages.ts`); `public/robots.txt` and `public/llms.txt` are written by hand.

Each page's code is a chunk of its own (`lazyPage` in `src/App.tsx`), and the built HTML preloads the chunk that address needs. A new page goes into `App.tsx`, `src/content/seo.ts`, `PAGE_MODULES` in `deploy/build/seo-pages.ts` and the page list in `deploy/nginx.conf`.

To verify the site with Google Search Console or Bing Webmaster Tools, set `VITE_GSC_VERIFICATION` or `VITE_BING_VERIFICATION` (the meta tag's content value) on the web service and restart it.

The smart contracts, operator tools and unit tests are not part of this repository.
