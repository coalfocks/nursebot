#!/usr/bin/env bash
# Only the independent p95stage stack. Preserve all output and source backups.
set -euo pipefail
R=$(cd "$(dirname "$0")/../../.." && pwd)
B=${B:-$HOME/p95stage-backend}
cd "$R"
cp src/App.tsx "$B/App-before-build.tsx"
cp src/lib/supabase.ts "$B/supabase-before-build.ts"
trap 'cp "$B/App-before-build.tsx" src/App.tsx; cp "$B/supabase-before-build.ts" src/lib/supabase.ts' EXIT
python3 - <<'PY'
p='src/App.tsx';s=open(p).read();old='    <Router>\n';assert s.count(old)==1;s=s.replace(old,'    <Router basename={import.meta.env.BASE_URL.replace(/\\/$/, "") || undefined}>\n');open(p,'w').write(s)
p='src/lib/supabase.ts';s=open(p).read();old='createClient<Database>(supabaseUrl, supabaseAnonKey)';assert old in s;s=s.replace(old,"createClient<Database>(supabaseUrl, supabaseAnonKey, { auth: { storageKey: 'p95stage-auth' } })");open(p,'w').write(s)
PY
VITE_SUPABASE_URL=https://skribert.tail12cdf0.ts.net/p95stage/api \
VITE_SUPABASE_ANON_KEY="$(cat "$B/anon.key")" \
VITE_EMR_MONITORING_API_URL=https://skribert.tail12cdf0.ts.net/p95stage/monitor \
VITE_BUILD_ID="p95stage-$(git rev-parse --short HEAD)" \
 capped node node_modules/vite/bin/vite.js build --base /p95stage/ --outDir "$B/dist-$(git rev-parse --short HEAD)"
if rg -ql 'lvpbwtfvairspufrashl' "$B/dist-$(git rev-parse --short HEAD)"; then echo 'Unexpected shared project reference' >&2; exit 1; fi
