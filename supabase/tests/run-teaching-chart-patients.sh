#!/usr/bin/env bash
# Item 17 teaching-chart patient write guard suite on a THROWAWAY local Postgres (own container + network, removed
# afterwards). Never connects to a shared database. Uses an image already present (no pulls). Synthetic data only.
# Baseline = all earlier PR 93 migrations (incl. 20261215020000); phases: pre -> apply 20261215030000 (x2) -> post
# -> rollback file -> rollback (must match pre) -> re-apply -> reapply (must match post).
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=tp-sqltest-$$; NET=tp-sqltest-net-$$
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
         tests/fixtures/teaching-content-seed.sql migrations/20261215020000_teaching_content_super_admin_only_writes.sql; do
  if [ "$f" = MFP ]; then
    sed -e '/^create table public.medical_orders (/,/^);/d' -e 's/, public.medical_orders from anon/ from anon/' \
      "$R/supabase/tests/fixtures/mar-first-packet-schema.sql" | run -1 > /dev/null
    continue
  fi
  [ -f "$R/supabase/$f" ] || { echo "missing $f" >&2; exit 2; }
  run -1 < "$R/supabase/$f" > /dev/null
done
MIG="$R/supabase/migrations/20261215030000_teaching_chart_patient_write_guard.sql"
RB="$R/supabase/rollbacks/20261215030000_teaching_chart_patient_write_guard.rollback.sql"
SUITE="$R/supabase/tests/teaching-chart-patients.integration.sql"
run -v phase=pre < "$SUITE" > /dev/null
D0=$(run -At -c "select tp.digest()")
run -1 < "$MIG" > /dev/null
run -1 < "$MIG" > /dev/null  # idempotent re-apply
D1=$(run -At -c "select tp.digest()")
run -v phase=post < "$SUITE" > /dev/null
run -1 < "$RB" > /dev/null
run -v phase=rollback < "$SUITE" > /dev/null
run -1 < "$MIG" > /dev/null
run -v phase=reapply < "$SUITE" > /dev/null
D2=$(run -At -c "select tp.digest()")
run -At -F' | ' -c "select phase, case when ok then 'PASS' else 'FAIL' end, name, left(got, 110) from tp.results order by n" > "${TP_OUT:-/dev/stdout}"
echo "patients/rooms/assignments/chart digest: seed=$D0 after-migration(x2)=$D1 after-all-phases=$D2 unchanged=$([ "$D0" = "$D1" ] && [ "$D1" = "$D2" ] && echo true || echo false)"
run -At -c "select phase || ': ' || count(*) filter (where ok) || '/' || count(*) || ' PASS' from tp.results group by phase order by min(n)"
test "$D0" = "$D1" && test "$D1" = "$D2"
test "$(run -At -c "select count(*) from tp.results where not ok")" = 0
