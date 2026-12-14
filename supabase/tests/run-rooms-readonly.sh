#!/usr/bin/env bash
# Rooms read-only suite on a THROWAWAY local Postgres (own container + network, removed afterwards).
# Never connects to a shared database. Uses an image already present (no pulls).
# Phase pre = today's policies (documents current behaviour); phase post = after 20261214230000 (NOT APPLIED elsewhere).
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=rr-sqltest-$$; NET=rr-sqltest-net-$$
cleanup() { docker rm -f "$NAME" > /dev/null 2>&1 || true; docker network rm "$NET" > /dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$NET" > /dev/null
docker run -d --name "$NAME" --network "$NET" --memory 384m -e POSTGRES_PASSWORD="$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')" postgres:15.3-alpine > /dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done; sleep 2
run() { docker exec -i "$NAME" psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
run -1 < "$R/supabase/tests/fixtures/admin-patients-schema.sql" > /dev/null
run -1 < "$R/supabase/migrations/20250319000000_room_all_schools_access.sql" > /dev/null
run -1 < "$R/supabase/tests/fixtures/rooms-readonly-schema.sql" > /dev/null
run -1 < "$R/supabase/tests/fixtures/rooms-readonly-seed.sql" > /dev/null
run -v phase=pre < "$R/supabase/tests/rooms-readonly.integration.sql" > /dev/null
run -c "insert into rr.digests values ('seed', rr.digest())" > /dev/null
run -1 < "$R/supabase/migrations/20261214230000_rooms_super_admin_only_writes.sql" > /dev/null
run -c "insert into rr.digests values ('after-migration', rr.digest())" > /dev/null
run -v phase=post < "$R/supabase/tests/rooms-readonly.integration.sql" > /dev/null
run < "$R/supabase/tests/rooms-readonly.commit.sql" > /dev/null
run -At -c "select 'migration left rows unchanged: ' || ((select d from rr.digests where label='seed') = (select d from rr.digests where label='after-migration'))"
run -At -F' | ' -c "select phase, case when ok then 'PASS' else 'FAIL' end, name, got from rr.results order by n" > "${RR_OUT:-/dev/stdout}"
run -At -c "select phase || ': ' || count(*) filter (where ok) || '/' || count(*) || ' PASS' from rr.results group by phase order by phase desc"
test "$(run -At -c "select count(*) from rr.results where not ok")" = 0
