#!/usr/bin/env bash
# Class assignment eligibility suite (item 15) on a THROWAWAY local Postgres (own container + network,
# removed afterwards). Never connects to a shared database. Uses an image already present (no pulls).
# Builds from the repo fixtures + migrations incl. both PR 93 migrations, then 20261215010000 (NOT APPLIED elsewhere).
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=ca-sqltest-$$; NET=ca-sqltest-net-$$
cleanup() { docker rm -f "$NAME" > /dev/null 2>&1 || true; docker network rm "$NET" > /dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$NET" > /dev/null
docker run -d --name "$NAME" --network "$NET" --memory 384m -e POSTGRES_PASSWORD="$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')" postgres:15.3-alpine > /dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done; sleep 2
run() { docker exec -i "$NAME" psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
for f in tests/fixtures/admin-patients-schema.sql migrations/20250319000000_room_all_schools_access.sql \
         migrations/20261214213000_admin_list_school_patients.sql tests/fixtures/admin-patients-seed.sql \
         tests/fixtures/rooms-readonly-schema.sql tests/fixtures/class-assignment-eligibility-seed.sql \
         migrations/20261214230000_rooms_super_admin_only_writes.sql; do
  run -1 < "$R/supabase/$f" > /dev/null
done
# Saved history created BEFORE the new migration: a normal assignment (L&D 04 A) and a legacy assignment to 0101.
run > /dev/null <<'SQL'
insert into public.profiles (id, email, full_name, role, school_id, study_year) values
  ('c15c15c1-0000-4000-8000-0000000000f1', 'ca.testuser@example.test', 'Test User (synthetic)', 'test_user', 'a0000000-0000-4000-8000-00000000000a', 1);
insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status) values
  ('c15c15c1-0000-4000-8000-0000000000a1', 'b9100000-0000-4000-8000-000000000006', (select id from public.rooms where room_number = 'L&D 04 A'), 'b9100000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-00000000000a', 'completed'),
  ('c15c15c1-0000-4000-8000-0000000000a2', 'b9100000-0000-4000-8000-000000000006', (select id from public.rooms where room_number = '0101'), 'b9100000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-00000000000a', 'assigned');
SQL
DIG="select md5(string_agg(t::text, '|' order by t.id)) from public.student_room_assignments t where t.id in ('c15c15c1-0000-4000-8000-0000000000a1','c15c15c1-0000-4000-8000-0000000000a2')"
D0=$(run -At -c "$DIG")
run -1 < "$R/supabase/migrations/20261215010000_class_assignment_room_eligibility.sql" > /dev/null
D1=$(run -At -c "$DIG")
run < "$R/supabase/tests/class-assignment-eligibility.integration.sql" > /dev/null
D2=$(run -At -c "$DIG")
run -At -F' | ' -c "select case when ok then 'PASS' else 'FAIL' end, name, left(got, 140) from ca.results order by n" > "${CA_OUT:-/dev/stdout}"
echo "existing rows digest: seed=$D0 after-migration=$D1 after-suite=$D2 unchanged=$([ "$D0" = "$D1" ] && [ "$D1" = "$D2" ] && echo true || echo false)"
echo "total rows: $(run -At -c 'select count(*) from public.student_room_assignments') (2 saved + 1 committed)"
run -At -c "select count(*) filter (where ok) || '/' || count(*) || ' PASS' from ca.results"
test "$D0" = "$D1" && test "$D1" = "$D2"
test "$(run -At -c "select count(*) from ca.results where not ok")" = 0
