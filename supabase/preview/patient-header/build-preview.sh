#!/usr/bin/env bash
# ISOLATED p90hdr PREVIEW ONLY. Builds the SPA against the preview gateway (never the shared/production project).
# Usage: OUT=~/p90hdr-backend/dist ANON_KEY_FILE=~/p90hdr-backend/anon.key bash build-preview.sh
# BASE=/ builds the Netlify DRAFT variant (served at the draft root, API still via the Funnel /p90hdr/api path).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
OUT=${OUT:-$HOME/p90hdr-backend/dist}
ANON_KEY_FILE=${ANON_KEY_FILE:-$HOME/p90hdr-backend/anon.key}
BASE=${BASE:-/p90hdr/}
cd "$ROOT"
# The app is served under /p90hdr/: give the router that basename for THIS build only (source restored on exit; the
# production App.tsx is unchanged, where BASE_URL is "/" anyway).
APP=src/App.tsx; BK=$(mktemp); cp "$APP" "$BK"; trap 'cp "$BK" "$APP"; rm -f "$BK"' EXIT
[ "$BASE" = / ] || python3 -I -c 'import sys;p=sys.argv[1];s=open(p).read();o="    <Router>\n";assert s.count(o)==1,"Router not found";open(p,"w").write(s.replace(o,"    <Router basename={import.meta.env.BASE_URL.replace(/\\/$/, \"\") || undefined}>\n"))' "$APP"
VITE_SUPABASE_URL=https://skribert.tail12cdf0.ts.net/p90hdr/api \
VITE_SUPABASE_ANON_KEY="$(cat "$ANON_KEY_FILE")" \
VITE_BUILD_ID="p90hdr-$(git rev-parse --short HEAD)" \
  npx vite build --base "$BASE" --outDir "$OUT" --emptyOutDir
# Guard: the preview bundle must never point at the shared project.
if grep -rq 'lvpbwtfvairspufrashl' "$OUT"; then echo "preview bundle references the shared project" >&2; exit 1; fi
[ "$BASE" = / ] && printf '/*  /index.html  200\n' > "$OUT/_redirects"
sha256sum "$OUT"/assets/index-*.js
