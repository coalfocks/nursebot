#!/usr/bin/env bash
# ISOLATED p90hdr PREVIEW ONLY (patient header: code status + weight). Creates the disposable stack: hdr-db (Postgres 15.3) + hdr-rest (PostgREST v12.2.3) on
# a private docker network, loads the schema, writes synthetic accounts/keys to $B (mode 600). Re-running keeps existing secrets.
# Never points at a shared database. Uses only images already present (no pulls).
set -euo pipefail
P=$(cd "$(dirname "$0")/.." && pwd); R=$(cd "$P/../../.." && pwd); B=${B:-$HOME/p90hdr-backend}
umask 077; mkdir -p "$B"
[ -f "$B/dbpass" ] || python3 -c 'import secrets;print(secrets.token_urlsafe(24))' > "$B/dbpass"
[ -f "$B/accounts.json" ] || python3 - "$B/accounts.json" <<'PY'
import json, secrets, sys
ids = {'learner.a':'a1','learner.b':'b1','superadmin':'e1'}
names = {'learner.a':'Learner A (synthetic)','learner.b':'Learner B (synthetic)','superadmin':'Preview Super Admin'}
users = [{'id': f'b9000000-0000-4000-8000-0000000000{s}', 'email': f'p90hdr.{k}@example.test', 'full_name': names[k], 'password': secrets.token_urlsafe(12)} for k, s in ids.items()]
json.dump({'jwt_secret': secrets.token_urlsafe(48), 'users': users}, open(sys.argv[1], 'w'), indent=1)
PY
[ -f "$B/anon.key" ] || python3 - "$B" <<'PY'
import json, hmac, hashlib, base64, os, sys
d = sys.argv[1]; cfg = json.load(open(f'{d}/accounts.json'))
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode()
h = b(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode())
p = b(json.dumps({"role": "anon", "iss": "p90hdr-preview", "iat": 1700000000, "exp": 4102444800}, separators=(',', ':')).encode())
s = b(hmac.new(cfg['jwt_secret'].encode(), f"{h}.{p}".encode(), hashlib.sha256).digest())
open(f'{d}/anon.key', 'w').write(f"{h}.{p}.{s}")
PY
chmod 600 "$B"/dbpass "$B"/accounts.json "$B"/anon.key
cp "$P/stack/gateway.mjs" "$P/stack/front.mjs" "$B/"
docker image inspect postgres:15.3-alpine postgrest/postgrest:v12.2.3 > /dev/null
docker network inspect p90hdrnet > /dev/null 2>&1 || docker network create p90hdrnet > /dev/null
if ! docker inspect hdr-db > /dev/null 2>&1; then
  docker run -d --name hdr-db --network p90hdrnet -p 127.0.0.1:55781:5432 -e POSTGRES_PASSWORD="$(cat "$B/dbpass")" --memory 512m postgres:15.3-alpine > /dev/null
  for i in $(seq 1 60); do docker exec hdr-db pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
  sleep 2
  docker exec -i hdr-db psql -q -v ON_ERROR_STOP=1 -U postgres -v dbpass="$(cat "$B/dbpass")" < "$P/stack/init.sql"
  for f in "$P/base-schema.generated.sql" "$P/standins.sql" "$R/supabase/migrations/20261120090000_case_started_at.sql" \
           "$R/supabase/migrations/20261213040000_emr_vitals_flowsheet.sql" "$P/standins-fullsave.sql" \
           "$R/supabase/migrations/20261015193000_relative_hour_baseline_timeline.sql"; do
    docker exec -i hdr-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$f" > /dev/null
  done
  docker exec -i hdr-db psql -q -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'" > /dev/null
fi
if ! docker inspect hdr-rest > /dev/null 2>&1; then
  SECRET=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["jwt_secret"])' "$B/accounts.json")
  docker run -d --name hdr-rest --network p90hdrnet -p 127.0.0.1:55782:3000 --memory 256m \
    -e PGRST_DB_URI="postgres://authenticator:$(cat "$B/dbpass")@hdr-db:5432/postgres" -e PGRST_DB_SCHEMAS=public \
    -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$SECRET" postgrest/postgrest:v12.2.3 > /dev/null
fi
echo "stack up: hdr-db 127.0.0.1:55781, hdr-rest 127.0.0.1:55782; backend dir $B"
