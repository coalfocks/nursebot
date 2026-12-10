#!/bin/bash
# Runs the Learning Library PLAYBACK GATE suite on a THROWAWAY Postgres 15.
# Never point this at the shared project.
#   docker run -d --name llpgate-scratch --tmpfs /var/lib/postgresql/data \
#     -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55439:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55439 PGUSER=postgres supabase/tests/run-learning-library-playback-gate.sh
#   docker rm -f llpgate-scratch
# Chains on the practice CARD suite (every prior assertion still runs), then
# 20261210200000 + its suite, a real two-session start race, and the rollback.
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists llpg_scratch" -c "create database llpg_scratch" >/dev/null
export PGDATABASE=llpg_scratch
run() { psql -qtA -v ON_ERROR_STOP=1 -f "$1"; }
CARD=supabase/scripts/20261209_enable_learning_library_practice_card_room_101.sql
card_with() { sed "s#null /\* ROOM_101_ID \*/#$1 /* ROOM_101_ID */#" "$CARD"; }
expect_refusal() { # $1 = room id literal, $2 = expected message fragment
  local out
  if out=$(card_with "$1" | psql -qtA -v ON_ERROR_STOP=1 2>&1); then echo "FAIL: card script accepted $1" >&2; exit 1; fi
  grep -q "$2" <<<"$out" || { echo "FAIL: card script $1: expected '$2', got: $out" >&2; exit 1; }
  echo "card script refuses $1: ok"
}

run supabase/tests/fixtures/learning-library-practice-schema.sql
run supabase/tests/learning-library-practice.pre.sql
run supabase/migrations/20261209200000_learning_library_student_practice.sql
run supabase/scripts/20261209_enable_learning_library_practice_rooms.sql
run supabase/tests/learning-library-practice.integration.sql
run supabase/tests/learning-library-practice-card.pre.sql
run supabase/migrations/20261209230000_learning_library_practice_card.sql
run supabase/scripts/20261209_disable_learning_library_practice_rooms_201_207.sql
run supabase/scripts/20261209_disable_learning_library_practice_rooms_201_207.sql   # idempotent
# Card data script: refusals first (nothing committed), then twice for real (idempotent).
unset_out=$(psql -qtA -v ON_ERROR_STOP=1 -f "$CARD" 2>&1 || true)
grep -q "ROOM_101_ID parameter is not set" <<<"$unset_out" && echo "card script refuses unset parameter: ok" || { echo "FAIL: unset parameter: $unset_out" >&2; exit 1; }
expect_refusal 113 "Room 00"
expect_refusal 9102 "archived"
expect_refusal 424242 "does not exist"
expect_refusal 30 "expected 101"
expect_refusal 43 "expected 101"
psql -qtA -c "do \$\$ begin if exists (select 1 from public.learning_library_practice_card) then raise exception 'refused runs left a row'; end if; end \$\$;"
card_with 9101 | psql -qtA -v ON_ERROR_STOP=1
card_with 9101 | psql -qtA -v ON_ERROR_STOP=1   # idempotent
run supabase/tests/learning-library-practice-card.integration.sql
run supabase/tests/learning-library-playback-gate.pre.sql
run supabase/migrations/20261210200000_learning_library_playback_gate.sql
run supabase/tests/learning-library-playback-gate.integration.sql

# Two sessions start the card for S2 at once (two tabs): exactly one attempt.
S2=00000000-0000-0000-0000-0000000000e2
as_s2="select set_config('request.jwt.claim.sub', '$S2', false)"
psql -qtA -v ON_ERROR_STOP=1 -c "$as_s2" -c "begin" -c "set local role authenticated" \
  -c "select public.start_learning_library_practice_card('e2000000-0000-0000-0000-000000000001')->>'created'" \
  -c "select pg_sleep(2)" -c "commit" > /tmp/llpg_race1.out 2>&1 &
race1=$!
sleep 0.7
second=$(psql -qtA -v ON_ERROR_STOP=1 -c "$as_s2" -c "set role authenticated" \
  -c "select public.start_learning_library_practice_card('e2000000-0000-0000-0000-000000000002')" | tail -1)
wait $race1
grep -qx true /tmp/llpg_race1.out || { echo "FAIL: race session 1: $(cat /tmp/llpg_race1.out)" >&2; exit 1; }
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ declare r jsonb := '$second'; begin
  if not (r->>'resumed')::boolean or r->>'assignmentId' <> 'e2000000-0000-0000-0000-000000000001' then raise exception 'race session 2: %', r; end if;
  if (select count(*) from public.learning_library_practice_attempts where student_id = '$S2') <> 1
     or (select count(*) from public.student_room_assignments where student_id = '$S2') <> 1 then raise exception 'race created two attempts'; end if;
end \$\$;" -c "select 'two-session start race (one attempt): ok'"
rm -f /tmp/llpg_race1.out

# Rollback (twice: idempotent): card functions back to 20261209230000, rows kept.
rows_before=$(psql -qtA -c "select llpg_test.rows_digest()")
run supabase/rollbacks/20261210200000_learning_library_playback_gate.rollback.sql
run supabase/rollbacks/20261210200000_learning_library_playback_gate.rollback.sql
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin
  if to_regclass('public.walkthrough_playback_coverage') is not null
     or to_regprocedure('public.record_walkthrough_playback(uuid,integer,numeric,numeric)') is not null
     or to_regprocedure('public.get_walkthrough_playback_progress()') is not null
     or to_regprocedure('public.learning_library_playback_gate(uuid)') is not null
     or to_regprocedure('public.learning_library_playback_videos(uuid)') is not null then raise exception 'rollback incomplete'; end if;
  if llpg_test.card_fn_digest() is distinct from (select card_fn_digest from llpg_test.before) then raise exception 'rollback did not restore card functions'; end if;
  if llpg_test.objects_digest() is distinct from (select objects_digest from llpg_test.before) then raise exception 'rollback changed other objects'; end if;
  if llpg_test.rows_digest() is distinct from '$rows_before' then raise exception 'rollback changed rows'; end if;
end \$\$;" -c "select 'learning library playback gate rollback: ok'"
# Re-apply after rollback works (fresh empty coverage).
run supabase/migrations/20261210200000_learning_library_playback_gate.sql >/dev/null
psql -qtA -d postgres -c "drop database llpg_scratch" >/dev/null
echo "learning library playback gate suite: PASS"
