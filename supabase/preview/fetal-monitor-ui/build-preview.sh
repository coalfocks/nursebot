#!/usr/bin/env bash
# ISOLATED p89fm PREVIEW ONLY. Builds the SPA against the preview gateway (never the shared/production project).
# Usage: OUT=~/p89fm-backend/dist.new bash build-preview.sh   (then swap dist)
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
OUT=${OUT:-$HOME/p89fm-backend/dist}
ANON_KEY_FILE=${ANON_KEY_FILE:-$HOME/p89fm-backend/anon.key}
cd "$ROOT"
# Served under /p89fm/: router basename for THIS build only (source restored on exit; production App.tsx unchanged).
APP=src/App.tsx; BK=$(mktemp); cp "$APP" "$BK"; trap 'cp "$BK" "$APP"; rm -f "$BK"' EXIT
python3 -I -c 'import sys;p=sys.argv[1];s=open(p).read();o="    <Router>\n";assert s.count(o)==1,"Router not found";open(p,"w").write(s.replace(o,"    <Router basename={import.meta.env.BASE_URL.replace(/\\/$/, \"\") || undefined}>\n"))' "$APP"
VITE_SUPABASE_URL=https://skribert.tail12cdf0.ts.net/p89fm/api \
VITE_SUPABASE_ANON_KEY="$(cat "$ANON_KEY_FILE")" \
VITE_EMR_MONITORING_API_URL=https://skribert.tail12cdf0.ts.net/p89fm/api/functions/v1/emr-monitoring \
VITE_BUILD_ID="p89fm-$(git rev-parse --short HEAD)" \
  npx vite build --base /p89fm/ --outDir "$OUT" --emptyOutDir
if grep -rq 'lvpbwtfvairspufrashl' "$OUT"; then echo "preview bundle references the shared project" >&2; exit 1; fi
sha256sum "$OUT"/assets/index-*.js
