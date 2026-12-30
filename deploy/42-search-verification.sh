#!/bin/sh
# Runs on every start of the web container, after 40-runtime-env.sh and 41-csp-connect.sh (nginx runs /docker-entrypoint.d/*.sh in
# name order). Adds the search consoles' ownership tags to the landing page from the environment, so verifying the site needs no
# rebuild:
#   VITE_GSC_VERIFICATION    the content value of Google Search Console's "HTML tag" method
#   VITE_BING_VERIFICATION   the content value of Bing Webmaster Tools' meta tag (msvalidate.01)
# Only letters, digits, - and _ are accepted. A restart replaces the tags, it never repeats them.
# SEARCH_INDEX_FILE only exists so that this script can be run outside the image.
set -u
INDEX=${SEARCH_INDEX_FILE:-/usr/share/nginx/html/index.html}

add() { # $1: setting name, $2: meta name
  v=$(printenv "$1" 2>/dev/null || true)
  [ -n "$v" ] || return 0
  if [ "$(printf '%s' "$v" | wc -l)" -gt 0 ] || ! printf '%s\n' "$v" | grep -Eq '^[A-Za-z0-9_-]{8,128}$'; then
    echo "42-search-verification: skipped $1 (only letters, digits, - and _ are accepted)" >&2
    return 0
  fi
  sed -i -e "s#<meta name=\"$2\"[^>]*>##g" -e "s#</head>#<meta name=\"$2\" content=\"$v\" /></head>#" "$INDEX" ||
    echo "42-search-verification: cannot write $INDEX" >&2
}

add VITE_GSC_VERIFICATION google-site-verification
add VITE_BING_VERIFICATION msvalidate.01
exit 0
