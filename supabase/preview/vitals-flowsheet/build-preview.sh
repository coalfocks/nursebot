#!/usr/bin/env bash
# ISOLATED p87vit PREVIEW ONLY. Builds the SPA against the preview gateway (never the shared/production project).
# Usage: OUT=~/p87vit-backend/dist ANON_KEY_FILE=~/p87vit-backend/anon.key bash build-preview.sh
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
OUT=${OUT:-$HOME/p87vit-backend/dist}
ANON_KEY_FILE=${ANON_KEY_FILE:-$HOME/p87vit-backend/anon.key}
cd "$ROOT"
VITE_SUPABASE_URL=https://skribert.tail12cdf0.ts.net/p87vit/api \
VITE_SUPABASE_ANON_KEY="$(cat "$ANON_KEY_FILE")" \
VITE_BUILD_ID="p87vit-$(git rev-parse --short HEAD)" \
  npx vite build --base /p87vit/ --outDir "$OUT" --emptyOutDir
# Guard: the preview bundle must never point at the shared project.
if grep -rq 'lvpbwtfvairspufrashl' "$OUT"; then echo "preview bundle references the shared project" >&2; exit 1; fi
sha256sum "$OUT"/assets/index-*.js
