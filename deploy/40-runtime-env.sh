#!/bin/sh
# Runs on every start of the web container (nginx runs /docker-entrypoint.d/*.sh).
# Writes the public site settings from the container environment into /env.js, which index.html loads before the app.
# Only the names listed here are written, and only public values belong in them: this file is readable by anyone.
# A value with a quote, backslash, angle bracket or line break is skipped (none of these settings needs one).
set -eu
OUT=/usr/share/nginx/html/env.js
NAMES="VITE_DEFAULT_NETWORK VITE_RPC_URL_ARC_TESTNET VITE_RPC_URL_ARC VITE_ORDERS_ADDRESS_ARC_TESTNET VITE_ORDERS_DEPLOY_TX_ARC_TESTNET VITE_ORDERS_ADDRESS_ARC_MAINNET VITE_ORDERS_DEPLOY_TX_ARC_MAINNET VITE_SWAP_TARGETS_ARC VITE_SOCIAL_X VITE_SOCIAL_DISCORD VITE_SOCIAL_TELEGRAM VITE_SOCIAL_GITHUB VITE_DOCS_URL VITE_SUPPORT_URL VITE_TERMS_URL VITE_PRIVACY_URL VITE_CIRCLE_CLIENT_KEY VITE_CIRCLE_CLIENT_URL VITE_CIRCLE_SPONSOR_GAS VITE_WALLETCONNECT_PROJECT_ID VITE_RPC_PROXY"

# Letters, digits and these punctuation marks cover every real value (URLs, addresses, hashes, "LIVE_API_KEY:...").
SAFE='^[A-Za-z0-9:/._,@?=&#%+~ -]*$'

{
  echo "// Written at container start from the environment."
  echo "window.__ENV__ = {"
  for n in $NAMES; do
    v=$(printenv "$n" 2>/dev/null || true)
    [ -n "$v" ] || continue
    if ! printf '%s\n' "$v" | grep -Eq "$SAFE" || [ "$(printf '%s' "$v" | wc -l)" -gt 0 ]; then
      echo "40-runtime-env: skipped $n (contains a character that is not allowed)" >&2
      continue
    fi
    printf '  "%s": "%s",\n' "$n" "$v"
  done
  echo "}"
} > "$OUT"
