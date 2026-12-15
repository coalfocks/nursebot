#!/usr/bin/env bash
# PR 95 attempt-orders PATIENT/ROOM scope suite on a THROWAWAY local Postgres (own container + network, removed
# afterwards). Never connects to a shared database. Uses an image already present (no pulls). Synthetic data only.
# Baseline = the attempt-orders baseline + 20261215050000 + fixtures/attempt-orders-scope-seed.sql (shared L&D 04 A/B/C
# chart, two active stage attempts for learner A, legacy + archived rooms, pre-existing mismatched rows).
# phases: pre (050000 only: the gap) -> apply 20261215060000 (x2) -> post -> rollback file -> rollback (must match pre)
# -> re-apply -> reapply (must match post) -> the earlier attempt-orders suite (post phase) on top of 060000.
# Digest of orders/labs/imaging/versions/assignments/grading/notes/vitals/MAR/patients/rooms must never change.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=aps-sqltest-$$; NET=aps-sqltest-net-$$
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
         tests/fixtures/attempt-orders-seed.sql \
         migrations/20261215050000_attempt_orders_write_scope.sql tests/fixtures/attempt-orders-scope-seed.sql; do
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
MIG="$R/supabase/migrations/20261215060000_attempt_orders_patient_room_scope.sql"
RB="$R/supabase/rollbacks/20261215060000_attempt_orders_patient_room_scope.rollback.sql"
SUITE="$R/supabase/tests/attempt-orders-patient-room-scope.integration.sql"
OLD="$R/supabase/tests/attempt-orders-write-scope.integration.sql"
OBJS="select string_agg(tgrelid::regclass || '.' || tgname, ',' order by 1) from pg_trigger where not tgisinternal"
FN="select string_agg(p.oid::regprocedure::text || '=' || md5(pg_get_functiondef(p.oid)), ' ' order by p.oid::regprocedure::text) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'"
run -v phase=pre < "$SUITE" > /dev/null
T0=$(run -At -c "$OBJS"); F0=$(run -At -c "$FN"); D0=$(run -At -c "select aps.digest()")
run -1 < "$MIG" > /dev/null
run -1 < "$MIG" > /dev/null  # idempotent re-apply
D1=$(run -At -c "select aps.digest()")
run -v phase=post < "$SUITE" > /dev/null
run -1 < "$RB" > /dev/null
T2=$(run -At -c "$OBJS"); F2=$(run -At -c "$FN")
run -v phase=rollback < "$SUITE" > /dev/null
run -1 < "$MIG" > /dev/null
run -v phase=reapply < "$SUITE" > /dev/null
run -v phase=post < "$OLD" > /dev/null
D2=$(run -At -c "select aps.digest()")
run -At -F' | ' -c "select phase, case when ok then 'PASS' else 'FAIL' end, name, left(got, 200) from aps.results order by n" > "${TP_OUT:-/dev/stdout}"
[ -n "${MATRIX_OUT:-}" ] && run -At -F' | ' -c "select phase, actor, ckey, tbl, op, outcome, exp, left(got, 120) from aps.matrix order by phase, actor, ckey, tbl" > "$MATRIX_OUT"
echo "triggers after rollback == before migration: $([ "$T0" = "$T2" ] && echo true || echo false); public functions after rollback == before: $([ "$F0" = "$F2" ] && echo true || echo false)"
echo "digest: seed=$D0 after-migration(x2)=$D1 after-all-phases=$D2 unchanged=$([ "$D0" = "$D1" ] && [ "$D1" = "$D2" ] && echo true || echo false)"
echo "gap (pre allow -> post deny) by actor: $(run -At -c "select coalesce(string_agg(actor || '=' || n, ' ' order by actor), 'none') from (select a.actor, count(*) n from aps.matrix a join aps.matrix b using (actor, ckey, tbl) where a.phase = 'pre' and b.phase = 'post' and a.outcome = 'allow' and b.outcome = 'deny' group by a.actor) s")"
echo "other changes pre->post (not allow->deny): $(run -At -c "select count(*) from aps.matrix a join aps.matrix b using (actor, ckey, tbl) where a.phase = 'pre' and b.phase = 'post' and a.outcome <> b.outcome and not (a.outcome = 'allow' and b.outcome = 'deny')")"
run -At -c "select phase || ': ' || count(*) filter (where ok) || '/' || count(*) || ' PASS' from aps.results group by phase order by min(n)"
echo "earlier attempt-orders suite (post phase, on top of 060000): $(run -At -c "select count(*) filter (where ok) || '/' || count(*) || ' PASS' from ao.results")"
[ "$F0" = "$F2" ] || diff <(tr ' ' '\n' <<< "$F0") <(tr ' ' '\n' <<< "$F2") | head -6
run -At -c "select 'earlier suite differs (only the documented detach delta allowed): ' || name || ' | ' || left(got, 160) from ao.results where ok is not true"
test "$D0" = "$D1" && test "$D1" = "$D2" && test "$T0" = "$T2" && test "$F0" = "$F2"
test "$(run -At -c "select count(*) from aps.results where ok is not true")" = 0
# One documented, intended delta: the learner detach-to-case-level update is still refused with 42501, but now by
# this guard (ATTEMPT_ORDER_SCOPE_MISMATCH, trigger zz_guard_attempt_orders runs before zz_guard_teaching_content).
test "$(run -At -c "select count(*) from ao.results where ok is not true and not (name = 'learner A detaches own active order to case level (item 16 refuses)' and got like 'err:42501:ATTEMPT_ORDER_SCOPE_MISMATCH%')")" = 0
