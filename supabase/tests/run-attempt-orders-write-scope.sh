#!/usr/bin/env bash
# PR 95 attempt-orders write-scope suite on a THROWAWAY local Postgres (own container + network, removed afterwards).
# Never connects to a shared database. Uses an image already present (no pulls). Synthetic data only.
# Baseline = the item 18 baseline (all PR 93 migrations incl. 20261215040000) + fixtures/attempt-orders-seed.sql;
# phases: pre -> apply 20261215050000 (x2) -> post -> rollback file -> rollback (must match pre) -> re-apply ->
# reapply (must match post). Digest of all order/lab/imaging/assignment/grading tables must never change.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=ao-sqltest-$$; NET=ao-sqltest-net-$$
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
         tests/fixtures/mar-publish-seed.sql migrations/20261215040000_mar_publish_super_admin_only.sql \
         tests/fixtures/attempt-orders-seed.sql; do
  if [ "$f" = MFP ]; then
    sed -e '/^create table public.medical_orders (/,/^);/d' -e 's/, public.medical_orders from anon/ from anon/' \
      "$R/supabase/tests/fixtures/mar-first-packet-schema.sql" | run -1 > /dev/null
    continue
  fi
  if [ "$f" = MAR ]; then  # latest repo definitions, verbatim line ranges (as run-mar-publish-super-admin.sh)
    M=$R/supabase/migrations
    { sed -n '14,84p;86,103p;131,177p' "$M/20261019100015_mar_materialization_scope_and_snapshot_reader.sql"
      sed -n '4,6p;12,73p' "$M/20261029170000_mar_role_reader_contract.sql"
      sed -n '43,78p' "$M/20261021141147_manual_mar_assignment_snapshot_hardening.sql"; } | run -1 > /dev/null
    continue
  fi
  [ -f "$R/supabase/$f" ] || { echo "missing $f" >&2; exit 2; }
  run -1 < "$R/supabase/$f" > /dev/null
done
MIG="$R/supabase/migrations/20261215050000_attempt_orders_write_scope.sql"
RB="$R/supabase/rollbacks/20261215050000_attempt_orders_write_scope.rollback.sql"
SUITE="$R/supabase/tests/attempt-orders-write-scope.integration.sql"
OBJS="select string_agg(tgrelid::regclass || '.' || tgname, ',' order by 1) from pg_trigger where not tgisinternal"
run -v phase=pre < "$SUITE" > /dev/null
T0=$(run -At -c "$OBJS"); D0=$(run -At -c "select ao.digest()")
run -1 < "$MIG" > /dev/null
run -1 < "$MIG" > /dev/null  # idempotent re-apply
D1=$(run -At -c "select ao.digest()")
run -v phase=post < "$SUITE" > /dev/null
run -1 < "$RB" > /dev/null
T2=$(run -At -c "$OBJS")
run -v phase=rollback < "$SUITE" > /dev/null
run -1 < "$MIG" > /dev/null
run -v phase=reapply < "$SUITE" > /dev/null
D2=$(run -At -c "select ao.digest()")
run -At -F' | ' -c "select phase, case when ok then 'PASS' else 'FAIL' end, name, left(got, 160) from ao.results order by n" > "${TP_OUT:-/dev/stdout}"
[ -n "${MATRIX_OUT:-}" ] && run -At -F' | ' -c "select phase, actor, tbl, op, attempt, outcome, exp, left(got, 120) from ao.matrix order by phase, actor, tbl, op, attempt" > "$MATRIX_OUT"
echo "triggers after rollback == before migration: $([ "$T0" = "$T2" ] && echo true || echo false)"
echo "order/lab/imaging/assignment/grading digest: seed=$D0 after-migration(x2)=$D1 after-all-phases=$D2 unchanged=$([ "$D0" = "$D1" ] && [ "$D1" = "$D2" ] && echo true || echo false)"
echo "gap (pre allow -> post deny) by actor: $(run -At -c "select string_agg(actor || '=' || n, ' ' order by actor) from (select a.actor, count(*) n from ao.matrix a join ao.matrix b using (actor, tbl, op, attempt) where a.phase = 'pre' and b.phase = 'post' and a.outcome = 'allow' and b.outcome = 'deny' group by a.actor) s")"
run -At -c "select phase || ': ' || count(*) filter (where ok) || '/' || count(*) || ' PASS' from ao.results group by phase order by min(n)"
test "$D0" = "$D1" && test "$D1" = "$D2" && test "$T0" = "$T2"
test "$(run -At -c "select count(*) from ao.results where not ok")" = 0
