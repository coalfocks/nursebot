#!/usr/bin/env bash
# Item 16 teaching-content read-only suite on a THROWAWAY local Postgres (own container + network, removed afterwards).
# Never connects to a shared database. Uses an image already present (no pulls). Synthetic data only.
# Phase pre = before 20261215020000 (today's behaviour); phase post = after it (NOT APPLIED anywhere shared).
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=tc-sqltest-$$; NET=tc-sqltest-net-$$
cleanup() { docker rm -f "$NAME" > /dev/null 2>&1 || true; docker network rm "$NET" > /dev/null 2>&1 || true; }
trap cleanup EXIT
docker network create "$NET" > /dev/null
docker run -d --name "$NAME" --network "$NET" --memory 384m -e POSTGRES_PASSWORD="$(python3 -c 'import secrets;print(secrets.token_urlsafe(18))')" postgres:15.3-alpine > /dev/null
for _ in $(seq 1 60); do docker exec "$NAME" pg_isready -U postgres -q 2>/dev/null && break; sleep 1; done; sleep 2
run() { docker exec -i "$NAME" psql -q -X -v ON_ERROR_STOP=1 -U postgres "$@"; }
for f in tests/fixtures/admin-patients-schema.sql migrations/20250319000000_room_all_schools_access.sql \
         migrations/20261214213000_admin_list_school_patients.sql tests/fixtures/admin-patients-seed.sql \
         tests/fixtures/rooms-readonly-schema.sql tests/fixtures/class-assignment-eligibility-seed.sql \
         migrations/20261214230000_rooms_super_admin_only_writes.sql migrations/20261215010000_class_assignment_room_eligibility.sql \
         tests/fixtures/teaching-content-schema.sql MFP \
         migrations/20250314000000_create_case_blueprints.sql migrations/20260806190000_allow_test_users_to_write_assignment_orders.sql \
         migrations/20261019100000_completed_assignment_emr_write_guard.sql migrations/20261210010000_manual_mar_publish_from_saved_history.sql \
         tests/fixtures/teaching-content-seed.sql; do
  if [ "$f" = MFP ]; then
    # mar-first-packet-schema.sql minus its medical_orders stub + stub revoke (the real chart table is already loaded).
    sed -e '/^create table public.medical_orders (/,/^);/d' -e 's/, public.medical_orders from anon/ from anon/' \
      "$R/supabase/tests/fixtures/mar-first-packet-schema.sql" | run -1 > /dev/null
    continue
  fi
  [ -f "$R/supabase/$f" ] || { ls "$R/supabase/$(dirname "$f")" | grep -F "$(basename "$f" | cut -c1-14)" >&2; echo "missing $f" >&2; exit 2; }
  run -1 < "$R/supabase/$f" > /dev/null
done
run -v phase=pre < "$R/supabase/tests/teaching-content-readonly.integration.sql" > /dev/null
D0=$(run -At -c "select tc.digest()")
run -1 < "$R/supabase/migrations/20261215020000_teaching_content_super_admin_only_writes.sql" > /dev/null
D1=$(run -At -c "select tc.digest()")
run -1 < "$R/supabase/migrations/20261215020000_teaching_content_super_admin_only_writes.sql" > /dev/null  # idempotent re-apply
run -v phase=post < "$R/supabase/tests/teaching-content-readonly.integration.sql" > /dev/null
D2=$(run -At -c "select tc.digest()")
run -At -c "select 'attempt-level MAR save same before/after: ' || ((select d from tc.digests where label='pre:mar_attempt_admin') = (select d from tc.digests where label='post:mar_attempt_admin')) || ' (' || (select d from tc.digests where label='post:mar_attempt_admin') || ')'"
run -At -F' | ' -c "select phase, case when ok then 'PASS' else 'FAIL' end, name, left(got, 110) from tc.results order by n" > "${TC_OUT:-/dev/stdout}"
echo "teaching-content digest: seed=$D0 after-migration(x2)=$D1 after-suite=$D2 unchanged=$([ "$D0" = "$D1" ] && [ "$D1" = "$D2" ] && echo true || echo false)"
run -At -c "select phase || ': ' || count(*) filter (where ok) || '/' || count(*) || ' PASS' from tc.results group by phase order by phase desc"
test "$D0" = "$D1" && test "$D1" = "$D2"
test "$(run -At -c "select count(*) from tc.results where not ok")" = 0
test "$(run -At -c "select count(distinct d) from tc.digests where label like '%mar_attempt_admin'")" = 1
