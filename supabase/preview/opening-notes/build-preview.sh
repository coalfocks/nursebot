#!/usr/bin/env bash
# ISOLATED p88notes PREVIEW ONLY. Builds the SPA against the preview gateway (never the shared/production project).
# Usage: OUT=~/p88notes-backend/dist ANON_KEY_FILE=~/p88notes-backend/anon.key bash build-preview.sh
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
OUT=${OUT:-$HOME/p88notes-backend/dist}
ANON_KEY_FILE=${ANON_KEY_FILE:-$HOME/p88notes-backend/anon.key}
cd "$ROOT"
VITE_SUPABASE_URL=https://skribert.tail12cdf0.ts.net/p88notes/api \
VITE_SUPABASE_ANON_KEY="$(cat "$ANON_KEY_FILE")" \
VITE_BUILD_ID="p88notes-$(git rev-parse --short HEAD)" \
  npx vite build --base /p88notes/ --outDir "$OUT" --emptyOutDir
# Guard: the preview bundle must never point at the shared project.
if grep -rq 'lvpbwtfvairspufrashl' "$OUT"; then echo "preview bundle references the shared project" >&2; exit 1; fi
sha256sum "$OUT"/assets/index-*.js
