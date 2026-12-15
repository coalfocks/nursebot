#!/usr/bin/env bash
# Item 18 MAR publish Super Admin only suite on a THROWAWAY local Postgres (own container + network, removed
# afterwards). Never connects to a shared database. Uses an image already present (no pulls). Synthetic data only.
# Baseline = all earlier PR 93 migrations (incl. 20261215030000) + the latest repo definitions of the MAR publish/
# assign/snapshot functions (verbatim line ranges); phases: pre -> apply 20261215040000 (x2) -> post -> rollback file
# -> rollback (must match pre) -> re-apply -> reapply (must match post). Also diffs the RPC definitions.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
NAME=mp-sqltest-$$; NET=mp-sqltest-net-$$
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
      sed -n '43,78p' "$M/20261021141147_manual_mar_assignment_snapshot_hardening.sql"; } | run -1 > /dev/null
    continue
  fi
  [ -f "$R/supabase/$f" ] || { echo "missing $f" >&2; exit 2; }
  run -1 < "$R/supabase/$f" > /dev/null
done
MIG="$R/supabase/migrations/20261215040000_mar_publish_super_admin_only.sql"
RB="$R/supabase/rollbacks/20261215040000_mar_publish_super_admin_only.rollback.sql"
SUITE="$R/supabase/tests/mar-publish-super-admin.integration.sql"
DEFS="select string_agg(pg_get_functiondef(p.oid), E'\\n' order by p.proname) from pg_proc p where p.proname in ('publish_mar_case_version', 'publish_mar_case_version_from_manual_packet')"
TMPD=$(mktemp -d); trap 'cleanup; rm -rf "$TMPD"' EXIT
run -At -c "$DEFS" > "$TMPD/pre"
run -v phase=pre < "$SUITE" > /dev/null
D0=$(run -At -c "select mp.digest()")
run -1 < "$MIG" > /dev/null
run -1 < "$MIG" > /dev/null  # idempotent re-apply
D1=$(run -At -c "select mp.digest()")
run -At -c "$DEFS" > "$TMPD/post"
run -v phase=post < "$SUITE" > /dev/null
run -1 < "$RB" > /dev/null
run -At -c "$DEFS" > "$TMPD/rb"
run -v phase=rollback < "$SUITE" > /dev/null
run -1 < "$MIG" > /dev/null
run -v phase=reapply < "$SUITE" > /dev/null
D2=$(run -At -c "select mp.digest()")
run -At -c "$DEFS" > "$TMPD/re"
run -At -F' | ' -c "select phase, case when ok then 'PASS' else 'FAIL' end, name, left(got, 110) from mp.results order by n" > "${TP_OUT:-/dev/stdout}"
ADDED=$(diff "$TMPD/pre" "$TMPD/post" | grep -c '^>' || true); REMOVED=$(diff "$TMPD/pre" "$TMPD/post" | grep -c '^<' || true)
GUARDONLY=$(diff "$TMPD/pre" "$TMPD/post" | grep '^>' | grep -vcE 'item 18|rooms_write_actor_allowed|raise exception using errcode|MAR_PUBLISH_SUPER_ADMIN_ONLY|Existing published versions|^>   end if;' || true)
echo "RPC defs: post vs pre +$ADDED -$REMOVED lines (non-guard added: $GUARDONLY); rollback==pre: $(cmp -s "$TMPD/pre" "$TMPD/rb" && echo true || echo false); reapply==post: $(cmp -s "$TMPD/post" "$TMPD/re" && echo true || echo false)"
echo "MAR versions/packets/frozen MAR/history/events/assignments/feedback digest: seed=$D0 after-migration(x2)=$D1 after-all-phases=$D2 unchanged=$([ "$D0" = "$D1" ] && [ "$D1" = "$D2" ] && echo true || echo false)"
run -At -c "select phase || ': ' || count(*) filter (where ok) || '/' || count(*) || ' PASS' from mp.results group by phase order by min(n)"
test "$D0" = "$D1" && test "$D1" = "$D2" && test "$REMOVED" = 0 && test "$GUARDONLY" = 0 && cmp -s "$TMPD/pre" "$TMPD/rb" && cmp -s "$TMPD/post" "$TMPD/re"
test "$(run -At -c "select count(*) from mp.results where not ok")" = 0
