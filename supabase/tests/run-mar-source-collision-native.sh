#!/usr/bin/env bash
# MAR source collision suite on native disposable Postgres.
# Never connects to shared data; preserves scratch files. Requires native server tools on PATH.
# Baseline = main at f67dbbd: PR 93 migrations incl. 20261215040000 + the latest repo definitions of the MAR publish/
# assign/snapshot/reader functions (verbatim line ranges). Replays the statements the Assign Cases form issues
# (old: unversioned insert; new: versioned path) as school admin A, school admin B and Super Admin.
set -euo pipefail
R=$(cd "$(dirname "$0")/../.." && pwd)
# Native disposable Postgres; retain files (no cleanup), stop only our server.
TESTDIR=$(mktemp -d /tmp/pr94-mar-collision-XXXXXX)
initdb -D "$TESTDIR/data" -A trust --no-locale > "$TESTDIR/init.log"
mkdir "$TESTDIR/socket"
pg_ctl -D "$TESTDIR/data" -l "$TESTDIR/server.log" -o "-k $TESTDIR/socket -p 55971 -c listen_addresses=''" -w start > /dev/null
trap 'pg_ctl -D "$TESTDIR/data" -m fast -w stop >/dev/null' EXIT
run() { psql -h "$TESTDIR/socket" -p 55971 -d postgres -q -X -v ON_ERROR_STOP=1 "$@"; }
echo "Native scratch: $TESTDIR"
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
# Base state: item 18 guard applied; new migration tested below.
run -1 < "$R/supabase/migrations/20261215040000_mar_publish_super_admin_only.sql" > /dev/null
[ "${INSPECT:-0}" = 1 ] && { run -At -F' | ' -c "${INSPECT_SQL}"; exit 0; }
if [ "${REGRESSION_ONLY:-0}" = 1 ]; then
  run < "$R/supabase/migrations/20261215180000_classroom_mar_source_collision.sql"
fi
SUITE="$R/supabase/tests/assign-cases-mar-history.integration.sql"
run -v phase=main < "$SUITE" > /dev/null
if [ "${REGRESSION_ONLY:-0}" = 1 ]; then
  run -c "select count(*) filter(where ok) as passed,count(*) as total from ach.results"
  run -c "do \$\$ begin if exists(select 1 from ach.results where not ok) then raise exception 'Regression failed'; end if; end \$\$;"
else
  run -f "$R/supabase/tests/mar-source-collision.integration.sql"
fi
