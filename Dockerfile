# One Dockerfile, two images (built by GitHub Actions, .github/workflows/images.yml, and pulled by the deploy host):
#   target "api"  - the Bun backend (quote gateway, keeper, indexer, admin status API)
#   target "web"  - nginx serving the built frontend and proxying /api to the api service
# The web image holds no site settings: public VITE_* values are written into /env.js when the container starts
# (deploy/40-runtime-env.sh), so changing one is a restart, not a rebuild. Secrets (ADMIN_TOKEN, KEEPER_PRIVATE_KEY, API keys)
# only ever reach the api container at run time.
#
# There is deliberately no "# syntax=" line: it makes BuildKit pull a frontend image from Docker Hub before
# anything else, and a slow or blocked pull looks like a build that hangs without output.

# One Bun version for everything: the api image below, the install in the build stage and CI (.bun-version). It used to float
# (the image tag named only the major version, so it took whatever 1.x was newest on the day it was built), so a rebuild could run a
# different Bun than the tests did.
# Change it here and in .bun-version together; tests/deploy-pins.test.ts fails when they differ.
ARG BUN_VERSION=1.3.14

# ---------- frontend build ----------
# Built with Node, not Bun: the Vite build is lighter on Node. Bun only installs the packages, inside this stage,
# so there is no node_modules copy between stages (copying a big dependency tree was the step that stalled).
# GitHub Actions builds this, so the deploy server never compiles anything.
FROM node:22-slim AS build
ARG BUN_VERSION
WORKDIR /app
ENV NODE_OPTIONS=--max-old-space-size=1792
RUN npm install -g bun@${BUN_VERSION} --no-audit --no-fund
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
# Only what the build reads, so editing nginx or server files does not rerun the (slow, memory-hungry) build.
COPY index.html vite.config.ts tailwind.config.js postcss.config.js tsconfig.json ./
COPY src ./src
COPY public ./public
# The Brand Kit page offers one zip of public/brand; it is built here, not stored in git.
COPY deploy/build/make-brand-zip.ts ./deploy/build/make-brand-zip.ts
RUN bun deploy/build/make-brand-zip.ts
# vite.config.ts imports it: the per-page HTML files, sitemap.xml and llms-full.txt.
COPY deploy/build/seo-pages.ts ./deploy/build/seo-pages.ts
RUN node node_modules/vite/bin/vite.js build
# The hosts the browser app connects to (RPC endpoints of every chain in the wagmi config, Coinbase, Circle, WalletConnect), for the optional strict connect-src.
COPY deploy/build/csp-hosts.ts ./deploy/build/csp-hosts.ts
RUN bun deploy/build/csp-hosts.ts /app/csp-hosts.txt

# ---------- web (nginx) ----------
FROM nginx:1.27-alpine AS web
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY deploy/market-proxy.conf /etc/nginx/market-proxy.conf
COPY deploy/security-headers.conf /etc/nginx/security-headers.conf
COPY deploy/40-runtime-env.sh /docker-entrypoint.d/40-runtime-env.sh
COPY deploy/41-csp-connect.sh /docker-entrypoint.d/41-csp-connect.sh
COPY deploy/42-search-verification.sh /docker-entrypoint.d/42-search-verification.sh
COPY --from=build /app/csp-hosts.txt /etc/nginx/csp-hosts.txt
RUN chmod +x /docker-entrypoint.d/40-runtime-env.sh /docker-entrypoint.d/41-csp-connect.sh /docker-entrypoint.d/42-search-verification.sh && : > /etc/nginx/csp-connect.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1

# ---------- api (Bun) ----------
FROM oven/bun:${BUN_VERSION} AS api
WORKDIR /app
ENV NODE_ENV=production
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY tsconfig.json tsconfig.server.json ./
COPY server ./server
COPY src ./src
COPY public ./public
# The indexer database lives here. Mount a volume on it or history is rebuilt from chain on every deploy.
RUN mkdir -p /app/data && chown -R bun:bun /app/data
USER bun
EXPOSE 3001
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.API_PORT||3001)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "server/index.ts"]
