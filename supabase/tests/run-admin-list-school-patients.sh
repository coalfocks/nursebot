#!/usr/bin/env bash
# Runs the admin_list_school_patients suite on a THROWAWAY local Postgres (own container + network,
# removed afterwards). Never connects to a shared database. Uses an image already present (no pulls).
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=adm-sqltest-$$; NET=adm-sqltest-net-$$
cleanup() { docker rm -f "$NAME" > /dev/null 2>&1 || true; docker network rm "$NET" > /dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$NET" > /dev/null
docker run -d --name "$NAME" --network "$NET" --memory 384m -e POSTGRES_PASSWORD="$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')" postgres:15.3-alpine > /dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done; sleep 2
run() { docker exec -i "$NAME" psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
run -1 < "$R/supabase/tests/fixtures/admin-patients-schema.sql" > /dev/null
run -1 < "$R/supabase/migrations/20250319000000_room_all_schools_access.sql" > /dev/null
run -1 < "$R/supabase/migrations/20261214213000_admin_list_school_patients.sql" > /dev/null
run -1 < "$R/supabase/tests/fixtures/admin-patients-seed.sql" > /dev/null
run -At < "$R/supabase/tests/admin-list-school-patients.integration.sql"
