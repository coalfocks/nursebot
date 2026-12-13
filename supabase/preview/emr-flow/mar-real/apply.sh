#!/bin/bash
# p85mon PREVIEW ONLY: installs the REAL repo MAR startup/snapshot/reader on the disposable p85mon-db (never a shared DB).
#   DB=postgres supabase/preview/emr-flow/mar-real/apply.sh          (DB = database inside the p85mon-db container)
# Order: drop stand-ins -> fixtures/learning-library-practice-schema.sql -> fixtures/mar-first-packet-schema.sql
#        -> 20261019100011 -> 20261029170000 -> 20261029173000 -> 20261030010848 -> 20261211150000 -> 20261213020000 -> seed -> post.
# Not idempotent on the fixture part (it creates tables); to re-apply, restore the pre-MAR dump first. Seed + reset are re-runnable.
set -euo pipefail
cd "$(dirname "$0")/../../../.."
C=${CONTAINER:-p85mon-db}; DB=${DB:-postgres}
case "$C" in p85mon-db) ;; *) echo "refusing: only the disposable p85mon-db container" >&2; exit 1;; esac
psqlf() { docker exec -i "$C" psql -U postgres -d "$DB" -qX -v ON_ERROR_STOP=1 "$@"; }
H=supabase/preview/emr-flow/mar-real; F=supabase/tests/fixtures; M=supabase/migrations
psqlf < $H/00-drop-standins.sql
python3 $H/filter-fixture.py $F/learning-library-practice-schema.sql \
  profiles,patients,rooms,student_room_assignments,walkthrough_courses \
  student_room_assignments_case_timestamps \
  '^create policy "fixture profiles readable"' '^CREATE TRIGGER student_room_assignments_case_timestamps ' | psqlf
python3 $H/filter-fixture.py $F/mar-first-packet-schema.sql medical_orders '' | psqlf
for m in 20261019100011_mar_read_scope_and_versions 20261029170000_mar_role_reader_contract \
         20261029173000_mar_test_assignment_retry_hardening 20261030010848_mar_allow_history_preserving_sandbox_attempts \
         20261211150000_mar_case_version_provenance 20261213020000_test_room_startup_serialize_by_assignment; do
  psqlf < $M/$m.sql
done
psqlf < $H/50-seed-mar.sql
psqlf < $H/90-post.sql
echo "p85mon real MAR installed on $C/$DB"
