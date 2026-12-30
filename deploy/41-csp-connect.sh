#!/bin/sh
# Runs on every start of the web container, after 40-runtime-env.sh (nginx runs /docker-entrypoint.d/*.sh in name order).
# Writes /etc/nginx/csp-connect.conf, which deploy/security-headers.conf includes. CSP_CONNECT_MODE says what it holds:
#   off      (default) nothing: the page keeps `connect-src 'self' https: wss:` from security-headers.conf.
#   report   a second, report-only policy that lists the hosts the app connects to. The browser still allows everything; a host that is
#            not listed shows up as a violation in the browser console. Use this first, on the real site, with the real wallets.
#   enforce  the same list as a second enforced policy. A browser applies every policy it is sent, so the narrower one wins.
# The list is the hosts known at build time (/etc/nginx/csp-hosts.txt, from deploy/build/csp-hosts.ts), the origins of VITE_RPC_URL_ARC
# and VITE_CIRCLE_CLIENT_URL, and CSP_CONNECT_EXTRA (origins separated by spaces or commas). Anything that is not a plain
# http(s) or ws(s) origin is skipped with a line in the container log; a skipped value never stops the container.
# It also touches the HTML pages (index.html and the one per address beside it) on every start.
# A browser that revalidates a cached page keeps the headers of the stored copy that the
# 304 answer does not repeat, so a Content-Security-Policy-Report-Only or enforced header that was once sent would stay on that page for
# a returning visitor after the mode was changed or turned off. A new modification time gives the page a new ETag, so the next visit
# is a full answer with the current headers only (found in the browser while checking this).
# CSP_CONNECT_OUT, CSP_HOSTS_FILE and CSP_INDEX_FILE only exist so that tests can run this script outside the image.
set -u
MODE=${CSP_CONNECT_MODE:-off}
OUT=${CSP_CONNECT_OUT:-/etc/nginx/csp-connect.conf}
HOSTS=${CSP_HOSTS_FILE:-/etc/nginx/csp-hosts.txt}
INDEX=${CSP_INDEX_FILE:-/usr/share/nginx/html/index.html}

done_() {
  touch "$INDEX" 2>/dev/null || echo "41-csp-connect: could not touch $INDEX; a returning visitor may keep an older policy until the page changes" >&2
  find "$(dirname "$INDEX")" -name '*.html' -exec touch {} + 2>/dev/null || true
  exit 0
}

off() {
  printf '# CSP_CONNECT_MODE is off: no extra connect-src policy.\n' > "$OUT" || echo "41-csp-connect: cannot write $OUT" >&2
  done_
}

case "$MODE" in
  off|'') off ;;
  report) HEADER=Content-Security-Policy-Report-Only ;;
  enforce) HEADER=Content-Security-Policy ;;
  *) echo "41-csp-connect: CSP_CONNECT_MODE '$MODE' is not off, report or enforce; the extra policy stays off" >&2; off ;;
esac

[ -r "$HOSTS" ] || { echo "41-csp-connect: $HOSTS is missing; the extra policy stays off" >&2; off; }

ORIGIN_RE='^(https?|wss?)://[A-Za-z0-9.-]+(:[0-9]{1,5})?$'

# Prints the origin of every URL on stdin (one per line, or several separated by commas or spaces). $1 names where they came from.
origins() {
  tr ', ' '\n\n' | while IFS= read -r u; do
    [ -n "$u" ] || continue
    o=$(printf '%s' "$u" | sed -E 's#^((https?|wss?)://[^/?\#]*).*#\1#')
    if printf '%s\n' "$o" | grep -Eq "$ORIGIN_RE"; then
      printf '%s\n' "$o"
    else
      echo "41-csp-connect: skipped a value from $1 (not a plain http(s) or ws(s) origin)" >&2
    fi
  done
}

LIST=$(
  {
    origins csp-hosts.txt < "$HOSTS"
    for n in VITE_RPC_URL_ARC VITE_CIRCLE_CLIENT_URL CSP_CONNECT_EXTRA; do
      v=$(printenv "$n" 2>/dev/null || true)
      [ -n "$v" ] || continue
      printf '%s\n' "$v" | origins "$n"
    done
  } | sort -u | tr '\n' ' '
)

{
  echo "# CSP_CONNECT_MODE=$MODE, written at container start by 41-csp-connect.sh."
  echo "add_header $HEADER \"connect-src 'self' ${LIST% }\" always;"
} > "$OUT" || { echo "41-csp-connect: cannot write $OUT" >&2; done_; }
echo "41-csp-connect: $MODE, $(printf '%s\n' "$LIST" | wc -w | tr -d ' ') origins"
done_
