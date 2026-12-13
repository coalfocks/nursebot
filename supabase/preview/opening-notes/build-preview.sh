#!/usr/bin/env bash
# ISOLATED p88notes PREVIEW ONLY. Builds the SPA against the preview gateway (never the shared/production project).
# Usage: OUT=~/p88notes-backend/dist ANON_KEY_FILE=~/p88notes-backend/anon.key bash build-preview.sh
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
OUT=${OUT:-$HOME/p88notes-backend/dist}
ANON_KEY_FILE=${ANON_KEY_FILE:-$HOME/p88notes-backend/anon.key}
cd "$ROOT"
# The app is served under /p88notes/: give the router that basename for THIS build only (source restored on exit; the
# production App.tsx is unchanged, where BASE_URL is "/" anyway).
APP=src/App.tsx; BK=$(mktemp); cp "$APP" "$BK"; trap 'cp "$BK" "$APP"; rm -f "$BK"' EXIT
python3 -I -c 'import sys;p=sys.argv[1];s=open(p).read();o="    <Router>\n";assert s.count(o)==1,"Router not found";open(p,"w").write(s.replace(o,"    <Router basename={import.meta.env.BASE_URL.replace(/\\/$/, \"\") || undefined}>\n"))' "$APP"
VITE_SUPABASE_URL=https://skribert.tail12cdf0.ts.net/p88notes/api \
VITE_SUPABASE_ANON_KEY="$(cat "$ANON_KEY_FILE")" \
VITE_BUILD_ID="p88notes-$(git rev-parse --short HEAD)" \
  npx vite build --base /p88notes/ --outDir "$OUT" --emptyOutDir
# Guard: the preview bundle must never point at the shared project.
if grep -rq 'lvpbwtfvairspufrashl' "$OUT"; then echo "preview bundle references the shared project" >&2; exit 1; fi
sha256sum "$OUT"/assets/index-*.js
