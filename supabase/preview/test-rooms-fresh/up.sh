#!/usr/bin/env bash
# ISOLATED p96tr PREVIEW ONLY (Test Rooms "Reset" on completed sessions). Disposable stack: p96tr-db (Postgres 15.3) +
# p96tr-rest (PostgREST v12.2.3) on private docker network p96trnet. Never points at a shared database. Synthetic data only.
# Base: the synthetic generated schema + real MAR/Test Room chain of the disposable p85mon preview (pg_dump saved once to
# $B/base.sql), then (PREVIEW ONLY, none of these are applied anywhere shared):
#   fidelity.sql (production FK "on delete set null" + *_assignment_scope_check constraints on attempt rows),
#   20261214213000, 20261214230000, 20261215020000 (PR 93 prerequisites of the PR 95 guard),
#   20261209200000, 20261209230000, 20261210200000 + Room 101 card script (Learning Library seven-video gate),
#   PR 95 guard 20261215050000 / 060000 / 070000 read from origin/fix/emr-admin-school-scope at $PR95_SHA,
#   PR 96's own 20261215160000_test_room_atomic_active_reset (atomic reset of an active session),
#   seed.sql (synthetic T1/T2 sessions).
# Writes synthetic accounts/keys to $B (mode 600). Re-running keeps existing secrets and an existing DB.
set -euo pipefail
R=$(cd "$(dirname "$0")/../../.." && pwd); H="$R/supabase/preview/test-rooms-fresh"; B=${B:-$HOME/p96tr-backend}
PR95_SHA=${PR95_SHA:-f50b2ad}
umask 077; mkdir -p "$B"
[ -f "$B/base.sql" ] || { docker exec p85mon-db pg_dump -U postgres -d postgres > "$B/base.sql"; }
[ -f "$B/dbpass" ] || python3 -c 'import secrets;print(secrets.token_urlsafe(24))' > "$B/dbpass"
[ -f "$B/accounts.json" ] || python3 - "$B/accounts.json" <<'PY'
import json, secrets, sys
users = [('1', 't1', 'Test User T1 (synthetic)'), ('2', 't2', 'Test User T2 (synthetic)')]
out = [{'id': f'c9600000-0000-4000-8000-00000000000{n}', 'email': f'p96tr.{k}@example.test', 'full_name': name,
        'password': secrets.token_urlsafe(12)} for n, k, name in users]
json.dump({'jwt_secret': secrets.token_urlsafe(48), 'users': out}, open(sys.argv[1], 'w'), indent=1)
PY
python3 - "$B" <<'PY'
import json, hmac, hashlib, base64, sys, os
d = sys.argv[1]; cfg = json.load(open(f'{d}/accounts.json'))
b = lambda x: base64.urlsafe_b64encode(x).rstrip(b'=').decode()
def key(role):
    h = b(json.dumps({"alg": "HS256", "typ": "JWT"}, separators=(',', ':')).encode())
    p = b(json.dumps({"role": role, "iss": "p96tr-preview", "iat": 1700000000, "exp": 4102444800}, separators=(',', ':')).encode())
    return f"{h}.{p}." + b(hmac.new(cfg['jwt_secret'].encode(), f"{h}.{p}".encode(), hashlib.sha256).digest())
for role, name in (('anon', 'anon.key'), ('service_role', 'service.key')):
    if not os.path.exists(f'{d}/{name}'): open(f'{d}/{name}', 'w').write(key(role))
PY
chmod 600 "$B"/dbpass "$B"/accounts.json "$B"/anon.key "$B"/service.key "$B"/base.sql
cp "$H/gateway.mjs" "$H/front.mjs" "$B/"
docker image inspect postgres:15.3-alpine postgrest/postgrest:v12.2.3 > /dev/null
docker network inspect p96trnet > /dev/null 2>&1 || docker network create p96trnet > /dev/null
run() { docker exec -i p96tr-db psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
if ! docker inspect p96tr-db > /dev/null 2>&1; then
  docker run -d --name p96tr-db --network p96trnet -p 127.0.0.1:55881:5432 -e POSTGRES_PASSWORD="$(cat "$B/dbpass")" --memory 384m postgres:15.3-alpine > /dev/null
  for _ in $(seq 1 60); do docker exec p96tr-db pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done; sleep 2
  run -v dbpass="$(cat "$B/dbpass")" > /dev/null <<'SQL'
create role anon nologin noinherit; create role authenticated nologin noinherit; create role service_role nologin noinherit bypassrls;
select format('create role authenticator login noinherit password %L', :'dbpass') \gexec
grant anon, authenticated, service_role to authenticator;
SQL
  run < "$B/base.sql" > /dev/null 2> "$B/base-load.err" || true
  grep -v 'already exists\|^$' "$B/base-load.err" | head -5 || true
  run -1 < "$H/fidelity.sql" > /dev/null
  M="$R/supabase/migrations"
  for f in 20261214213000_admin_list_school_patients 20261214230000_rooms_super_admin_only_writes \
           20261215020000_teaching_content_super_admin_only_writes \
           20261209200000_learning_library_student_practice 20261209230000_learning_library_practice_card \
           20261210200000_learning_library_playback_gate; do
    echo "apply $f"; run -1 < "$M/$f.sql" > /dev/null
  done
  for f in 20261215050000_attempt_orders_write_scope 20261215060000_attempt_orders_patient_room_scope 20261215070000_attempt_lab_source_order_scope; do
    echo "apply PR95 $f @ $PR95_SHA"; git -C "$R" show "$PR95_SHA:supabase/migrations/$f.sql" | run -1 > /dev/null
  done
  echo "apply PR 96 20261215160000_test_room_atomic_active_reset"; run -1 < "$M/20261215160000_test_room_atomic_active_reset.sql" > /dev/null
  run -1 < "$H/seed.sql" > /dev/null
  # Room 101 (id 9605) as the Learning Library card room (same row the repo's enable script writes; that script also
  # insists on the production school name, which the synthetic school does not have).
  run -c "insert into public.learning_library_practice_card(card_key, room_id, audience, enabled, approved_by, note) values ('library', 9605, 'student', true, 'p96tr preview', 'synthetic preview card')" > /dev/null
  run -c "notify pgrst, 'reload schema'" > /dev/null
fi
if ! docker inspect p96tr-rest > /dev/null 2>&1; then
  SECRET=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["jwt_secret"])' "$B/accounts.json")
  docker run -d --name p96tr-rest --network p96trnet -p 127.0.0.1:55882:3000 --memory 192m \
    -e PGRST_DB_URI="postgres://authenticator:$(cat "$B/dbpass")@p96tr-db:5432/postgres" -e PGRST_DB_SCHEMAS=public \
    -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$SECRET" postgrest/postgrest:v12.2.3 > /dev/null
fi
echo "stack up: p96tr-db 127.0.0.1:55881, p96tr-rest 127.0.0.1:55882; backend dir $B"
