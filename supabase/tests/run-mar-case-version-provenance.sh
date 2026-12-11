#!/bin/bash
# MAR case-version provenance (20261211150000 + repair script) on a THROWAWAY
# Postgres 15 (production is 15.8). Never point this at the shared project.
#   docker run -d --name mcv-scratch-pg --tmpfs /var/lib/postgresql/data \
#     -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55451:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55451 PGUSER=postgres supabase/tests/run-mar-case-version-provenance.sh
#   docker rm -f mcv-scratch-pg
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists mcv_scratch" -c "create database mcv_scratch" >/dev/null
export PGDATABASE=mcv_scratch
run() { psql -qtA -v ON_ERROR_STOP=1 -f "$1"; }
q() { psql -qtA -v ON_ERROR_STOP=1 -c "$1"; }
eq() { [ "$(q "$1")" = "$2" ] || { echo "FAIL: $1 => $(q "$1") (wanted $2)" >&2; exit 1; }; }
MIG=supabase/migrations/20261211150000_mar_case_version_provenance.sql
RB=supabase/rollbacks/20261211150000_mar_case_version_provenance.rollback.sql
FIX=supabase/scripts/20261211_repair_mar_case_version.sql
DOWN=supabase/scripts/20261211_repair_mar_case_version.down.sql
A=17ed4e47-5a8e-40f3-870a-aa9e84ee7003; B=cef4b745-02cd-468a-90f7-600de3dd072e
C=c0000000-0000-0000-0000-00000000000c; D=d0000000-0000-0000-0000-00000000000d
E=e0000000-0000-0000-0000-00000000000e; F=f0000000-0000-0000-0000-00000000000f
ALL="array['$A','$B','$C','$D','$E','$F']::uuid[]"
T1=00000000-0000-0000-0000-0000000000c1; T2=00000000-0000-0000-0000-0000000000c2; S1=00000000-0000-0000-0000-0000000000b1
P47=f7b31cae-1df7-4fa0-9afb-404024575f38
reads() { q "select mcv_test.mar_events('$1',$2,'$3','$4','$5')"; } # learner room patient assignment case_version
with_ids() { sed "s#array\['17ed4e47-5a8e-40f3-870a-aa9e84ee7003'\]::uuid\[\]#array[$1]::uuid[]#" "$FIX"; }

run supabase/tests/fixtures/learning-library-practice-schema.sql
run supabase/tests/fixtures/mar-first-packet-schema.sql
run supabase/tests/mar-case-version-provenance.pre.sql
echo "reproduced before the fix: old attempt unreadable with either version string, newer attempt fine: ok"

# The data script refuses until the migration exists.
if psql -qtA -v ON_ERROR_STOP=1 -f "$FIX" >/dev/null 2>&1; then echo "FAIL: script ran before migration" >&2; exit 1; fi
echo "repair script refuses before the migration: ok"

legacy=$(q "select mcv_test.legacy_digest()")
run "$MIG"; run "$MIG"   # idempotent
# Every pre-existing value of every row (updated_at included) is identical after the migration.
eq "select mcv_test.legacy_digest()" "$legacy"
eq "select count(*) from pg_trigger where tgrelid='public.student_room_assignments'::regclass and tgname='update_assignments_updated_at' and tgenabled='O'" 1
# The test would catch a naive backfill: it bumps updated_at through update_assignments_updated_at.
psql -qtA -v ON_ERROR_STOP=1 >/dev/null <<SQL
begin;
update public.student_room_assignments set assessment_case_key_version = null;
update public.student_room_assignments set assessment_case_key_version = case_key_version where assessment_version is not null and case_key_version like 'case-key-v%';
do \$\$ begin if mcv_test.legacy_digest() = '$legacy' then raise exception 'naive backfill did not change anything: test cannot detect the bug'; end if; end \$\$;
rollback;
SQL
echo "migration backfill leaves every existing row value (incl. updated_at) identical; a naive backfill would not: ok"
eq "select assessment_case_key_version is not distinct from 'case-key-v2' from public.student_room_assignments where id='$A'" t
eq "select count(*) from public.student_room_assignments where assessment_case_key_version = 'case-key-v2'" 4          # A C E F
eq "select count(*) from public.student_room_assignments where assessment_case_key_version is null" 2                   # B D
eq "select case_key_version from public.student_room_assignments where id='$A'" case-key-v2                              # migration itself repairs nothing
echo "migration: provenance copied for graded rows, no existing MAR value changed: ok"

# Guard: the OLD generate-feedback write no longer clobbers a MAR-pinned assignment.
q "select mcv_test.old_generate_feedback('$D')" >/dev/null
eq "select case_key_version from public.student_room_assignments where id='$D'" room-48-mar-v1
eq "select assessment_case_key_version from public.student_room_assignments where id='$D'" case-key-v2
eq "select grade||'/'||assessment_version||'/'||rubric_version from public.student_room_assignments where id='$D'" "82/assessment-v5-althea-2026-11-13/feedback-v6-althea-2026-11-13"
eq "$(echo "select mcv_test.mar_events('$T1',48,'f7b31cae-1df7-4fa0-9afb-404024575f48','$D','room-48-mar-v1')")" 2
# New-style write (assessment_case_key_version only) is untouched by the guard.
q "update public.student_room_assignments set assessment_case_key_version = 'case-key-v3', feedback_status='completed' where id='$D'" >/dev/null
eq "select case_key_version||'/'||assessment_case_key_version from public.student_room_assignments where id='$D'" "room-48-mar-v1/case-key-v3"
# A writer that sets both: its explicit grading value wins, MAR value still preserved.
q "update public.student_room_assignments set case_key_version='case-key-v9', assessment_case_key_version='case-key-v4' where id='$D'" >/dev/null
eq "select case_key_version||'/'||assessment_case_key_version from public.student_room_assignments where id='$D'" "room-48-mar-v1/case-key-v4"
# Rows with no snapshot (legacy) can still change case_key_version.
q "update public.student_room_assignments set case_key_version='case-key-v3' where id='$F'" >/dev/null
eq "select case_key_version from public.student_room_assignments where id='$F'" case-key-v3
q "update public.student_room_assignments set case_key_version='case-key-v2' where id='$F'" >/dev/null
echo "guard: old and new feedback writers keep the MAR version and record the grading key: ok"

# Repair (default scope = ED 22 attempt A only).
before=$(q "select mcv_test.row_digest($ALL)"); snaps=$(q "select mcv_test.snap_digest()")
psql -qtA -v ON_ERROR_STOP=1 -f "$FIX" 2>&1 | grep -q "repaired 1 assignment" || { echo "FAIL: repair notice" >&2; exit 1; }
eq "select case_key_version from public.student_room_assignments where id='$A'" room-47-mar-v1
eq "select case_key_version from public.student_room_assignments where id='$C'" case-key-v2          # not in scope
eq "select case_key_version from public.student_room_assignments where id='$E'" case-key-v2          # other school, not in scope
eq "select mcv_test.row_digest($ALL)" "$before"                    # grade, feedback, provenance, updated_at... all identical
eq "select mcv_test.snap_digest()" "$snaps"
eq "select assessment_case_key_version from public.student_room_assignments where id='$A'" case-key-v2
eq "select count(*) from public.mar_case_version_repair_log where assignment_id='$A' and prior_case_key_version='case-key-v2' and restored_case_key_version='room-47-mar-v1'" 1
eq "select count(*) from public.mar_case_version_repair_log" 1
eq "$(echo "select mcv_test.mar_events('$T1',47,'$P47','$A','room-47-mar-v1')")" 4
eq "$(echo "select mcv_test.mar_events('$T1',47,'$P47','$B','room-47-mar-v1')")" 4
# School/owner boundaries unchanged: another school's test user, a student, and the owner for a wrong version are refused.
for who in $T2 $S1; do
  q "select mcv_test.expect_err(\$\$select mcv_test.mar_events('$who',47,'$P47','$A','room-47-mar-v1')\$\$, 'MANUAL_MAR_ASSIGNMENT_SCOPE_MISMATCH')" >/dev/null
done
q "select mcv_test.expect_err(\$\$select mcv_test.mar_events('$T1',47,'$P47','$A','case-key-v2')\$\$, 'MANUAL_MAR_ASSIGNMENT_SCOPE_MISMATCH')" >/dev/null
q "select mcv_test.expect_err(\$\$select mcv_test.mar_events('$T2',47,'$P47','$E','case-key-v2')\$\$, 'MANUAL_MAR_SNAPSHOT_SCOPE_MISMATCH')" >/dev/null  # E still broken (out of scope)
echo "repair: ED 22 attempt readable; only case_key_version changed; others/other schools untouched; boundaries intact: ok"

psql -qtA -v ON_ERROR_STOP=1 -f "$FIX" 2>&1 | grep -q "nothing to repair" || { echo "FAIL: rerun not a no-op" >&2; exit 1; }
eq "select count(*) from public.mar_case_version_repair_log" 1
# Refusals: unpreserved provenance; ids with no mismatch / no snapshot are no-ops.
q "update public.student_room_assignments set assessment_case_key_version = null where id='$C'" >/dev/null
if with_ids "'$C'" | psql -qtA -v ON_ERROR_STOP=1 >/tmp/mcv-refuse.out 2>&1; then echo "FAIL: repaired without preserved provenance" >&2; exit 1; fi
grep -q "fail the scope/provenance checks" /tmp/mcv-refuse.out || { echo "FAIL: refusal text: $(cat /tmp/mcv-refuse.out)" >&2; exit 1; }
eq "select case_key_version from public.student_room_assignments where id='$C'" case-key-v2
q "update public.student_room_assignments set assessment_case_key_version = 'case-key-v2' where id='$C'" >/dev/null
for id in $D $F; do with_ids "'$id'" | psql -qtA -v ON_ERROR_STOP=1 2>&1 | grep -q "nothing to repair" || { echo "FAIL: $id should be a no-op" >&2; exit 1; }; done
eq "select count(*) from public.mar_case_version_repair_log" 1
echo "repair refusals and no-ops: ok"

# Opt-in wider scope (C and E), then undo everything the script did.
mid=$(q "select mcv_test.row_digest($ALL)")
with_ids "'$C','$E'" | psql -qtA -v ON_ERROR_STOP=1 >/dev/null
eq "select count(*) from public.manual_mar_assignment_snapshots s join public.student_room_assignments a on a.id=s.assignment_id where a.case_key_version <> s.case_version" 0
eq "select mcv_test.row_digest($ALL)" "$mid"
psql -qtA -v ON_ERROR_STOP=1 -f "$DOWN" 2>&1 | grep -q "restored 3 assignment" || { echo "FAIL: undo count" >&2; exit 1; }
psql -qtA -v ON_ERROR_STOP=1 -f "$DOWN" >/dev/null   # re-runnable
for id in $A $C $E; do eq "select case_key_version from public.student_room_assignments where id='$id'" case-key-v2; done
eq "select mcv_test.row_digest($ALL)" "$mid"   # (the refusal test above touched C's updated_at, so compare with mid, not before)
eq "select count(*) from public.mar_case_version_repair_log" 0
echo "wider scope works; undo restores the exact prior values and leaves everything else identical: ok"

# Schema rollback (twice): guard gone, column + log kept, old clobbering behavior is back.
psql -qtA -v ON_ERROR_STOP=1 -f "$FIX" >/dev/null
run "$RB"; run "$RB"
eq "select count(*) from pg_trigger where tgname='preserve_assignment_mar_case_version' and not tgisinternal" 0
eq "select count(*) from information_schema.columns where table_name='student_room_assignments' and column_name='assessment_case_key_version'" 1
eq "select to_regclass('public.mar_case_version_repair_log') is not null" t
q "select mcv_test.old_generate_feedback('$B')" >/dev/null
eq "select case_key_version from public.student_room_assignments where id='$B'" case-key-v2
echo "rollback (twice): guard removed, data kept: ok"
run "$MIG"   # re-apply after rollback is clean
rm -f /tmp/mcv-refuse.out
psql -qtA -d postgres -c "drop database mcv_scratch" >/dev/null
echo "ALL PASSED"
