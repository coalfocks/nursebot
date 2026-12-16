#!/usr/bin/env bash
# Assign Cases MAR history suite on a THROWAWAY local Postgres (own container + network, removed
# afterwards). Never connects to a shared database. Uses an image already present (no pulls). Synthetic data only.
# Baseline = main at f67dbbd: PR 93 migrations incl. 20261215040000 + the latest repo definitions of the MAR publish/
# assign/snapshot/reader functions (verbatim line ranges). Replays the statements the Assign Cases form issues
# (old: unversioned insert; new: versioned path) as school admin A, school admin B and Super Admin.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=ach-sqltest-$$; NET=ach-sqltest-net-$$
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
         tests/fixtures/teaching-content-seed.sql migrations/20261215020000_teaching_content_super_admin_only_writes.sql \
         migrations/20261215030000_teaching_chart_patient_write_guard.sql tests/fixtures/mar-publish-schema.sql MAR \
         tests/fixtures/mar-publish-seed.sql; do
  if [ "$f" = MFP ]; then
    sed -e '/^create table public.medical_orders (/,/^);/d' -e 's/, public.medical_orders from anon/ from anon/' \
      "$R/supabase/tests/fixtures/mar-first-packet-schema.sql" | run -1 > /dev/null
    continue
  fi
  if [ "$f" = MAR ]; then  # latest repo definitions, verbatim line ranges
    M=$R/supabase/migrations
    { sed -n '14,84p;86,103p;131,177p' "$M/20261019100015_mar_materialization_scope_and_snapshot_reader.sql"
      sed -n '4,6p;12,73p' "$M/20261029170000_mar_role_reader_contract.sql"
      sed -n '43,78p;80,115p' "$M/20261021141147_manual_mar_assignment_snapshot_hardening.sql"
      sed -n '205,242p' "$M/20261029170000_mar_role_reader_contract.sql"; } | run -1 > /dev/null
    continue
  fi
  [ -f "$R/supabase/$f" ] || { echo "missing $f" >&2; exit 2; }
  run -1 < "$R/supabase/$f" > /dev/null
done
# main (f67dbbd) state: item 18 guard applied. No new migration in this change.
run -1 < "$R/supabase/migrations/20261215040000_mar_publish_super_admin_only.sql" > /dev/null
[ "${INSPECT:-0}" = 1 ] && { run -At -F' | ' -c "${INSPECT_SQL}"; exit 0; }
SUITE="$R/supabase/tests/assign-cases-mar-history.integration.sql"
run -v phase=main < "$SUITE" > /dev/null
run -At -F' | ' -c "select phase, case when ok then 'PASS' else 'FAIL' end, name, left(got, 120) from ach.results order by n" > "${TP_OUT:-/dev/stdout}"
run -At -c "select 'digest of pre-existing rows: before=' || (select v from ach.kv where k='d0') || ' after=' || (select v from ach.kv where k='d1') || ' unchanged=' || ((select v from ach.kv where k='d0') = (select v from ach.kv where k='d1'))"
run -At -c "select phase || ': ' || count(*) filter (where ok) || '/' || count(*) || ' PASS' from ach.results group by phase order by min(n)"
test "$(run -At -c "select count(*) from ach.results where not ok")" = 0
