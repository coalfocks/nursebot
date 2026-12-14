#!/usr/bin/env bash
# ISOLATED p89fm PREVIEW ONLY (fetal monitor UI layout). Creates the disposable stack: fm-db (Postgres 15.3) + fm-rest
# (PostgREST v12.2.3) on a private docker network, loads the schema + the monitoring migrations from main, writes synthetic
# accounts/keys to $B (mode 600), copies the production monitoring router into $B/lib and starts gateway (:55763) and front
# (:55764, needs $B/dist). Re-running keeps existing secrets/containers. Never points at a shared database. No image pulls.
set -euo pipefail
P=$(cd "$(dirname "$0")/.." && pwd); R=$(cd "$P/../../.." && pwd); B=${B:-$HOME/p89fm-backend}
umask 077; mkdir -p "$B/lib"
[ -f "$B/dbpass" ] || python3 -c 'import secrets;print(secrets.token_urlsafe(24))' > "$B/dbpass"
[ -f "$B/accounts.json" ] || python3 - "$B/accounts.json" <<'PY'
import json, secrets, sys
ids = {'superadmin':'e1','learner.a':'a1','testuser.b':'b1','admin.school1':'d1','learner.c':'c1'}
names = {'superadmin':'Preview Super Admin','learner.a':'Learner A (School 1)','testuser.b':'Test User B (School 1)','admin.school1':'School 1 Admin','learner.c':'Learner C (School 1)'}
users = [{'id': f'b8900000-0000-4000-8000-0000000000{s}', 'email': f'p89fm.{k}@example.test', 'full_name': names[k], 'password': secrets.token_urlsafe(12)} for k, s in ids.items()]
json.dump({'jwt_secret': secrets.token_urlsafe(48), 'users': users}, open(sys.argv[1], 'w'), indent=1)
PY
[ -f "$B/anon.key" ] || python3 - "$B" <<'PY'
import json, hmac, hashlib, base64, sys
d = sys.argv[1]; cfg = json.load(open(f'{d}/accounts.json'))
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode()
h = b(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode())
p = b(json.dumps({"role": "anon", "iss": "p89fm-preview", "iat": 1700000000, "exp": 4102444800}, separators=(',', ':')).encode())
s = b(hmac.new(cfg['jwt_secret'].encode(), f"{h}.{p}".encode(), hashlib.sha256).digest())
open(f'{d}/anon.key', 'w').write(f"{h}.{p}.{s}")
PY
chmod 600 "$B"/dbpass "$B"/accounts.json "$B"/anon.key
cp "$P/stack/gateway.mjs" "$P/stack/front.mjs" "$B/"
cp "$R/supabase/functions/emr-monitoring/router.ts" "$R/supabase/functions/emr-monitoring/handlers.generated.mjs" "$B/lib/"
docker image inspect postgres:15.3-alpine postgrest/postgrest:v12.2.3 > /dev/null
docker network inspect p89fmnet > /dev/null 2>&1 || docker network create p89fmnet > /dev/null
if ! docker inspect fm-db > /dev/null 2>&1; then
  docker run -d --name fm-db --network p89fmnet -p 127.0.0.1:55761:5432 -e POSTGRES_PASSWORD="$(cat "$B/dbpass")" --memory 512m postgres:15.3-alpine > /dev/null
  for i in $(seq 1 60); do docker exec fm-db pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
  sleep 2
  docker exec -i fm-db psql -q -v ON_ERROR_STOP=1 -U postgres -v dbpass="$(cat "$B/dbpass")" < "$P/stack/init.sql"
  for f in "$P/base-schema.generated.sql" "$P/standins.sql" "$R/supabase/migrations/20261120090000_case_started_at.sql" \
           "$R/supabase/migrations/20261212140000_emr_monitoring_server_state.sql" "$R/supabase/migrations/20261212230000_emr_monitoring_freeze_at_case_start.sql" \
           "$R/supabase/migrations/20261213010000_emr_monitoring_read_waits_for_completion.sql" "$R/supabase/migrations/20261213030000_emr_monitoring_first_save_conflict.sql" \
           "$R/supabase/migrations/20261213040000_emr_vitals_flowsheet.sql"; do
    docker exec -i fm-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$f" > /dev/null
  done
  docker exec -i fm-db psql -q -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'" > /dev/null
fi
if ! docker inspect fm-rest > /dev/null 2>&1; then
  SECRET=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["jwt_secret"])' "$B/accounts.json")
  docker run -d --name fm-rest --network p89fmnet -p 127.0.0.1:55762:3000 --memory 256m \
    -e PGRST_DB_URI="postgres://authenticator:$(cat "$B/dbpass")@fm-db:5432/postgres" -e PGRST_DB_SCHEMAS=public \
    -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$SECRET" postgrest/postgrest:v12.2.3 > /dev/null
fi
start() { # name, cmd...
  local n=$1; shift
  if [ -f "$B/$n.pid" ] && kill -0 "$(cat "$B/$n.pid")" 2> /dev/null; then return; fi
  pushd "$B" > /dev/null; nohup "$@" > "$B/$n.log" 2>&1 < /dev/null & echo $! > "$B/$n.pid"; popd > /dev/null
}
start gateway node --experimental-transform-types --no-warnings "$B/gateway.mjs"
if [ -d "$B/dist" ]; then start front env DIST="$B/dist" node "$B/front.mjs"; fi
echo "stack up: fm-db 127.0.0.1:55761, fm-rest :55762, gateway :55763, front :55764 (dist: $([ -d "$B/dist" ] && echo yes || echo 'not built yet'))"
