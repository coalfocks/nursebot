#!/usr/bin/env bash
# ISOLATED p88notes PREVIEW ONLY. Creates the disposable stack: notes-db (Postgres 15.3) + notes-rest (PostgREST v12.2.3) on
# a private docker network, loads the schema, writes synthetic accounts/keys to $B (mode 600). Re-running keeps existing secrets.
# Never points at a shared database. Uses only images already present (no pulls).
set -euo pipefail
P=$(cd "$(dirname "$0")/.." && pwd); R=$(cd "$P/../../.." && pwd); B=${B:-$HOME/p88notes-backend}
umask 077; mkdir -p "$B"
[ -f "$B/dbpass" ] || python3 -c 'import secrets;print(secrets.token_urlsafe(24))' > "$B/dbpass"
[ -f "$B/accounts.json" ] || python3 - "$B/accounts.json" <<'PY'
import json, secrets, sys
ids = {'testuser.a':'a1','learner.b':'b1','learner.c':'c1','admin.school1':'d1','admin.school2':'d2','superadmin':'e1'}
names = {'testuser.a':'Test User A (School 1)','learner.b':'Learner B (School 1)','learner.c':'Learner C (School 2)','admin.school1':'School 1 Admin','admin.school2':'School 2 Admin','superadmin':'Preview Super Admin'}
users = [{'id': f'b8800000-0000-4000-8000-0000000000{s}', 'email': f'p88notes.{k}@example.test', 'full_name': names[k], 'password': secrets.token_urlsafe(12)} for k, s in ids.items()]
json.dump({'jwt_secret': secrets.token_urlsafe(48), 'users': users}, open(sys.argv[1], 'w'), indent=1)
PY
[ -f "$B/anon.key" ] || python3 - "$B" <<'PY'
import json, hmac, hashlib, base64, os, sys
d = sys.argv[1]; cfg = json.load(open(f'{d}/accounts.json'))
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode()
h = b(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode())
p = b(json.dumps({"role": "anon", "iss": "p88notes-preview", "iat": 1700000000, "exp": 4102444800}, separators=(',', ':')).encode())
s = b(hmac.new(cfg['jwt_secret'].encode(), f"{h}.{p}".encode(), hashlib.sha256).digest())
open(f'{d}/anon.key', 'w').write(f"{h}.{p}.{s}")
PY
chmod 600 "$B"/dbpass "$B"/accounts.json "$B"/anon.key
cp "$P/stack/gateway.mjs" "$P/stack/front.mjs" "$B/"
docker image inspect postgres:15.3-alpine postgrest/postgrest:v12.2.3 > /dev/null
docker network inspect p88notesnet > /dev/null 2>&1 || docker network create p88notesnet > /dev/null
if ! docker inspect notes-db > /dev/null 2>&1; then
  docker run -d --name notes-db --network p88notesnet -p 127.0.0.1:55741:5432 -e POSTGRES_PASSWORD="$(cat "$B/dbpass")" --memory 512m postgres:15.3-alpine > /dev/null
  for i in $(seq 1 60); do docker exec notes-db pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done
  sleep 2
  docker exec -i notes-db psql -q -v ON_ERROR_STOP=1 -U postgres -v dbpass="$(cat "$B/dbpass")" < "$P/stack/init.sql"
  for f in "$P/base-schema.generated.sql" "$P/standins.sql" "$R/supabase/migrations/20261120090000_case_started_at.sql" \
           "$R/supabase/migrations/20261213040000_emr_vitals_flowsheet.sql" "$R/supabase/migrations/20261213180000_emr_opening_notes.sql"; do
    docker exec -i notes-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$f" > /dev/null
  done
  docker exec -i notes-db psql -q -v ON_ERROR_STOP=1 -U postgres -c "notify pgrst, 'reload schema'" > /dev/null
fi
if ! docker inspect notes-rest > /dev/null 2>&1; then
  SECRET=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["jwt_secret"])' "$B/accounts.json")
  docker run -d --name notes-rest --network p88notesnet -p 127.0.0.1:55742:3000 --memory 256m \
    -e PGRST_DB_URI="postgres://authenticator:$(cat "$B/dbpass")@notes-db:5432/postgres" -e PGRST_DB_SCHEMAS=public \
    -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$SECRET" postgrest/postgrest:v12.2.3 > /dev/null
fi
echo "stack up: notes-db 127.0.0.1:55741, notes-rest 127.0.0.1:55742; backend dir $B"
