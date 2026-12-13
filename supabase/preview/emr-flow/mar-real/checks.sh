#!/bin/bash
# p85mon PREVIEW ONLY: SQL checks for the real MAR on p85mon-db (isolation, immutability, idempotent startup). Every mutation
# is inside a rolled-back transaction except the startup idempotency check, which uses throwaway ids for the test_user and deletes them.
# Usage: LD=<test_user LD05A assignment id> supabase/preview/emr-flow/mar-real/checks.sh
set -uo pipefail
C=p85mon-db; fails=0; mkdir -p /tmp/p85mar
sqlas() { # uid('' = anon) sql -> last line or ERR:<message>
  local claims role; if [ -z "$1" ]; then role=anon; claims='{"role":"anon"}'; else role=authenticated; claims="{\"sub\":\"$1\",\"role\":\"authenticated\"}"; fi
  local out; out=$(printf "begin; set local role %s; select set_config('request.jwt.claims', '%s', true) \\\\g /dev/null\n%s\n;rollback;\n" "$role" "$claims" "$2" | docker exec -i $C psql -U postgres -qtAX -v ON_ERROR_STOP=1 2>&1)
  if echo "$out" | grep -q '^ERROR:'; then echo "ERR:$(echo "$out" | grep -m1 '^ERROR:' | sed 's/^ERROR: *//')"; else echo "$out" | grep -v '^$' | tail -1; fi
}
q() { docker exec -i $C psql -U postgres -qtAX -v ON_ERROR_STOP=1 -c "$1" 2>&1 | tail -1; }
check() { if [ "$2" = "$3" ] || [[ "$3" == $2 ]]; then echo "ok   $1 => $3"; else echo "FAIL $1 => $3 (wanted $2)"; fails=$((fails+1)); fi; }
A=a0000000-0000-4000-8000-0000000000a1; B=a0000000-0000-4000-8000-0000000000b1; Cs=a0000000-0000-4000-8000-0000000000c1
D1=a0000000-0000-4000-8000-0000000000d1; D2=a0000000-0000-4000-8000-0000000000d2; S=a0000000-0000-4000-8000-0000000000e1
P=9a000000-0000-4000-8000-000000002005
R="select public.get_mar_assignment_reader('$LD')::text"
K="select md5(public.get_manual_mar_packet('$P', 2005, '$LD', 'syn-mar-v1')::text)"
echo "== 5. isolation (real reader + real get_manual_mar_packet + real RLS)"
check "owner test_user reader" '{"reader": "manual"*' "$(sqlas $A "$R")"
owner_pkt=$(sqlas $A "$K"); check "owner test_user packet" '[0-9a-f]*' "$owner_pkt"
for who in "B:$B" "C:$Cs" "adminS1:$D1" "adminS2:$D2" "super:$S" "anon:"; do
  n=${who%%:*}; id=${who#*:}
  echo "   $n reader: $(sqlas "$id" "$R" | cut -c1-110)"
  echo "   $n packet: $(sqlas "$id" "$K" | cut -c1-110)"
  echo "   $n snapshots table: $(sqlas "$id" "select count(*) from public.manual_mar_assignment_snapshots" | cut -c1-90)"
  echo "   $n mar_administration_events/history_revisions/baseline_versions for LD: $(sqlas "$id" "select (select count(*) from public.mar_administration_events where assignment_id='$LD')||'/'||(select count(*) from public.mar_history_revisions where assignment_id='$LD')||'/'||(select count(*) from public.mar_assignment_baseline_versions where assignment_id='$LD')" | cut -c1-90)"
  echo "   $n sees LD assignment row: $(sqlas "$id" "select count(*) from public.student_room_assignments where id='$LD'" | cut -c1-90)"
done
check "learner B reader denied" 'ERR:MAR_ASSIGNMENT_SCOPE_MISMATCH' "$(sqlas $B "$R")"
check "learner C (other school) reader denied" 'ERR:MAR_ASSIGNMENT_SCOPE_MISMATCH' "$(sqlas $Cs "$R")"
check "anon reader denied" 'ERR:permission denied*' "$(sqlas '' "$R")"
check "anon packet denied" 'ERR:permission denied*' "$(sqlas '' "$K")"
check "learner B packet denied" 'ERR:*' "$(sqlas $B "$K")"
check "learner C packet denied" 'ERR:*' "$(sqlas $Cs "$K")"
check "snapshots table not readable by authenticated" 'ERR:permission denied*' "$(sqlas $B "select count(*) from public.manual_mar_assignment_snapshots")"
check "B cannot see A's assignment row" 0 "$(sqlas $B "select count(*) from public.student_room_assignments where id='$LD'")"
echo "   RLS enabled on: $(q "select string_agg(relname, ',' order by relname) from pg_class where relnamespace='public'::regnamespace and relkind='r' and relrowsecurity")"
echo "   RLS NOT enabled on: $(q "select string_agg(relname, ',' order by relname) from pg_class where relnamespace='public'::regnamespace and relkind='r' and not relrowsecurity")"

echo "== 6. snapshot immutability"
h_before=$(sqlas $A "$K"); r_before=$(sqlas $A "$R")
out=$(docker exec -i $C psql -U postgres -qtAX -v ON_ERROR_STOP=1 2>&1 <<SQL
begin;
update public.manual_mar_packets set revision = 2, events = jsonb_set(events, '{0,medicationName}', '"PLACEHOLDER Med A EDITED"'), updated_at = now() where id = '3a000000-0000-4000-8000-000000002005';
insert into public.manual_mar_packets (patient_id, room_id, case_version, revision, events, created_by)
  select patient_id, room_id, 'syn-mar-v2', 1, jsonb_set(events, '{0,medicationName}', '"PLACEHOLDER Med A v2"'), created_by from public.manual_mar_packets where id = '3a000000-0000-4000-8000-000000002005';
set local role authenticated; select set_config('request.jwt.claims', '{"sub":"$A","role":"authenticated"}', true) \g /dev/null
select 'reader_after_edit=' || md5(public.get_manual_mar_packet('$P', 2005, '$LD', 'syn-mar-v1')::text);
select 'eligible=' || (public.get_mar_eligible_case_version(2005)->>'caseVersion');
select 'new=' || (public.create_test_user_assignment_with_manual_snapshot('a7000000-0000-4000-8000-0000000000f6', 2005, 'syn-mar-v2', now(), now() - interval '1 minute', null)->>'caseVersion');
select 'new_first_med=' || (public.get_manual_mar_packet('$P', 2005, 'a7000000-0000-4000-8000-0000000000f6', 'syn-mar-v2')->'events'->0->>'medicationName');
select 'old_first_med=' || (public.get_manual_mar_packet('$P', 2005, '$LD', 'syn-mar-v1')->'events'->0->>'medicationName');
rollback;
SQL
)
echo "$out" | sed 's/^/   /'
check "old assignment packet hash unchanged after packet edit + new version" "reader_after_edit=$h_before" "$(echo "$out" | grep reader_after_edit)"
check "new assignment pins new version" "new=syn-mar-v2" "$(echo "$out" | grep '^new=')"
check "new assignment sees new content" "new_first_med=PLACEHOLDER Med A v2" "$(echo "$out" | grep new_first_med)"
check "old assignment still sees its snapshot" "old_first_med=PLACEHOLDER Med A" "$(echo "$out" | grep old_first_med)"
check "authenticated UPDATE of snapshot rejected" 'ERR:permission denied*' "$(sqlas $A "update public.manual_mar_assignment_snapshots set events='[]' where assignment_id='$LD'")"
check "authenticated DELETE of snapshot rejected" 'ERR:permission denied*' "$(sqlas $A "delete from public.manual_mar_assignment_snapshots where assignment_id='$LD'")"
check "case_key_version change on a MAR-pinned assignment is reverted (20261211150000 guard)" 'syn-mar-v1' "$(docker exec -i $C psql -U postgres -qtAX -c "begin; update public.student_room_assignments set case_key_version='case-key-v9' where id='$LD'; select case_key_version from public.student_room_assignments where id='$LD'; rollback;" | grep -v '^$' | tail -1)"
# Real behavior: the 20261211150000 guard (security invoker) reads manual_mar_assignment_snapshots, which authenticated cannot read,
# so a learner-side repin errors out instead of being silently reverted. Either way the pinned version cannot change.
check "test_user cannot repin own assignment (rejected)" 'ERR:*' "$(sqlas $A "update public.student_room_assignments set case_key_version='syn-mar-v2' where id='$LD' returning case_key_version")"
check "reader unchanged after all of the above" "$r_before" "$(sqlas $A "$R")"

echo "== 7. retry hardening (sequential + concurrent)"
N=a7000000-0000-4000-8000-0000000000f7; M=a7000000-0000-4000-8000-0000000000f8
T="now()::date::timestamptz"
call() { printf "\\set VERBOSITY terse\nset role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$A\",\"role\":\"authenticated\"}', false) \\\\g /dev/null\nselect (public.create_test_user_assignment_with_manual_snapshot('%s', 2005, 'syn-mar-v1', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z', null)->>'replayed');\n" "$1" | docker exec -i $C psql -U postgres -qtAX 2>&1 | grep -v '^$' | tail -1; }
check "first call creates" false "$(call $N)"
check "second call replays" true "$(call $N)"
for i in 1 2 3 4; do call $M > /tmp/p85mar/conc.$i & done; wait
echo "   concurrent results: $(cat /tmp/p85mar/conc.* | sort | uniq -c | tr '\n' ' ')"
check "concurrent: one assignment" 1 "$(q "select count(*) from public.student_room_assignments where id='$M'")"
check "concurrent: one snapshot" 1 "$(q "select count(*) from public.manual_mar_assignment_snapshots where assignment_id='$M'")"
# With 20261213020000 (advisory lock per assignment UUID) under true concurrency: one creator, the other three wait and
# take the replay path (no 23505 duplicate key); a follow-up retry with the same envelope replays too.
# (Before 20261213020000 the three losers failed with 23505 duplicate key.)
check "concurrent: no duplicate key errors" 0 "$(grep -l 'duplicate key\|ERROR' /tmp/p85mar/conc.* | wc -l)"
check "concurrent: three replays" 3 "$(grep -c '^true$' /tmp/p85mar/conc.* | awk -F: '{s+=$2} END {print s}')"
check "concurrent: follow-up retry replays" true "$(call $M)"
check "concurrent: exactly one creator" 1 "$(grep -c '^false$' /tmp/p85mar/conc.* | awk -F: '{s+=$2} END {print s}')"
check "retry with different envelope rejected" 'ERR:MAR_TEST_ASSIGNMENT_RETRY_MISMATCH' "$(sqlas $A "select public.create_test_user_assignment_with_manual_snapshot('$N', 2005, 'syn-mar-v1', '2026-12-14T00:00:00Z', '2026-12-13T00:00:00Z', null)")"
q "delete from public.emr_monitoring_attempts where assignment_id in ('$N','$M'); delete from public.student_room_assignments where id in ('$N','$M')" >/dev/null
rm -rf /tmp/p85mar
echo "checks: $fails failed"; exit $fails
