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

# Two sessions start the Library card for test user T5 at once: exactly one attempt.
T5=00000000-0000-0000-0000-0000000000e8
as_t5="select set_config('request.jwt.claim.sub', '$T5', false)"
psql -qtA -v ON_ERROR_STOP=1 -c "$as_t5" -c "begin" -c "set local role authenticated" \
  -c "select public.start_learning_library_test_room_practice('e8000000-0000-0000-0000-000000000001')->>'created'" \
  -c "select pg_sleep(2)" -c "commit" > /tmp/llpg_race2.out 2>&1 &
race2=$!
sleep 0.7
second=$(psql -qtA -v ON_ERROR_STOP=1 -c "$as_t5" -c "set role authenticated" \
  -c "select public.start_learning_library_test_room_practice('e8000000-0000-0000-0000-000000000002')" | tail -1)
wait $race2
grep -qx true /tmp/llpg_race2.out || { echo "FAIL: test room race session 1: $(cat /tmp/llpg_race2.out)" >&2; exit 1; }
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ declare r jsonb := '$second'; begin
  if not (r->>'resumed')::boolean or r->>'assignmentId' <> 'e8000000-0000-0000-0000-000000000001' then raise exception 'test room race session 2: %', r; end if;
  if (select count(*) from public.learning_library_test_room_attempts where test_user_id = '$T5') <> 1
     or (select count(*) from public.student_room_assignments where student_id = '$T5') <> 1
     or (select count(*) from public.manual_mar_assignment_snapshots s join public.student_room_assignments a on a.id = s.assignment_id
         where a.student_id = '$T5') <> 1 then raise exception 'test room race created two attempts'; end if;
end \$\$;" -c "select 'two-session test room start race (one attempt): ok'"
rm -f /tmp/llpg_race2.out

# Rollback (twice: idempotent): card functions back to 20261209230000, rows kept.
rows_before=$(psql -qtA -c "select llpg_test.rows_digest()")
run supabase/rollbacks/20261210200000_learning_library_playback_gate.rollback.sql
run supabase/rollbacks/20261210200000_learning_library_playback_gate.rollback.sql
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin
  if to_regclass('public.walkthrough_playback_coverage') is not null
     or to_regprocedure('public.record_walkthrough_playback(uuid,integer,numeric,numeric)') is not null
     or to_regprocedure('public.get_walkthrough_playback_progress()') is not null
     or to_regprocedure('public.learning_library_playback_gate(uuid)') is not null
     or to_regprocedure('public.learning_library_playback_videos(uuid)') is not null
     or to_regclass('public.learning_library_test_room_attempts') is not null
     or to_regprocedure('public.start_learning_library_test_room_practice(uuid)') is not null
     or to_regprocedure('public.learning_library_test_room_card_room(uuid)') is not null
     or to_regprocedure('public.learning_library_test_room_open_attempt(uuid,bigint)') is not null then raise exception 'rollback incomplete'; end if;
  if llpg_test.card_fn_digest() is distinct from (select card_fn_digest from llpg_test.before) then raise exception 'rollback did not restore card functions'; end if;
  if llpg_test.objects_digest() is distinct from (select objects_digest from llpg_test.before) then raise exception 'rollback changed other objects'; end if;
  if llpg_test.rows_digest() is distinct from '$rows_before' then raise exception 'rollback changed rows'; end if;
end \$\$;" -c "select 'learning library playback gate rollback: ok'"
# Re-apply after rollback works (fresh empty coverage).
run supabase/migrations/20261210200000_learning_library_playback_gate.sql >/dev/null
psql -qtA -d postgres -c "drop database llpg_scratch" >/dev/null

# Durations data script (+ down) on its own scratch database.
DUR=supabase/scripts/20261210_set_library_video_durations.sql
psql -qtA -d postgres -c "drop database if exists llpg_dur" -c "create database llpg_dur" >/dev/null
export PGDATABASE=llpg_dur
psql -qtA -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
create table public.walkthrough_videos (id uuid not null, version integer not null default 1, title text not null default '',
  status text not null, audience text not null, duration_seconds integer, primary key (id, version));
insert into public.walkthrough_videos(id, version, status, audience) select k::uuid, 1, 'published', 'test_room' from unnest(array[
  '06216dc8-3420-49c3-a10c-dee8455a47db','1a004bd9-a257-4fd5-a285-f72ddd501e78','4580468f-2aec-4fff-9444-6a7ed50ddc9e',
  '623d49a5-3400-4d32-9a84-3a82b536841c','8d70f650-bfad-40d8-b52e-bf39f549db62','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
  'ef3cf2ec-2091-4db7-86ac-5910aaced43c']) k;
insert into public.walkthrough_videos(id, version, status, audience) values
  ('06216dc8-3420-49c3-a10c-dee8455a47db', 2, 'draft', 'test_room'),            -- other version: never touched
  ('99999999-0000-0000-0000-000000000001', 1, 'published', 'test_room');        -- other video: never touched
create function public.dur_digest() returns text language sql as
  $$ select md5(string_agg(id || ':' || version || ':' || status || ':' || coalesce(duration_seconds::text, 'null'), ',' order by id, version)) from public.walkthrough_videos $$;
SQL
dur_refuses() { # $1 = setup sql, $2 = undo sql, $3 = expected message fragment
  local before out
  psql -qtA -v ON_ERROR_STOP=1 -c "$1" >/dev/null
  before=$(psql -qtA -c "select public.dur_digest()")
  if out=$(psql -qtA -v ON_ERROR_STOP=1 -f "$DUR" 2>&1); then echo "FAIL: durations script accepted: $1" >&2; exit 1; fi
  grep -q "$3" <<<"$out" || { echo "FAIL: durations script: expected '$3', got: $out" >&2; exit 1; }
  [ "$(psql -qtA -c "select public.dur_digest()")" = "$before" ] || { echo "FAIL: refused durations run changed rows" >&2; exit 1; }
  psql -qtA -v ON_ERROR_STOP=1 -c "$2" >/dev/null
  echo "durations script refuses ($3): ok"
}
dur_refuses "update public.walkthrough_videos set status = 'draft' where id = '623d49a5-3400-4d32-9a84-3a82b536841c' and version = 1" \
            "update public.walkthrough_videos set status = 'published' where id = '623d49a5-3400-4d32-9a84-3a82b536841c' and version = 1" "not published"
dur_refuses "update public.walkthrough_videos set duration_seconds = 117 where id = 'a25d3424-afdf-42a4-b8e3-ea8652c78e2e' and version = 1" \
            "update public.walkthrough_videos set duration_seconds = null where id = 'a25d3424-afdf-42a4-b8e3-ea8652c78e2e' and version = 1" "already has duration 117"
dur_refuses "update public.walkthrough_videos set version = 3 where id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c'" \
            "update public.walkthrough_videos set version = 1 where id = 'ef3cf2ec-2091-4db7-86ac-5910aaced43c'" "ef3cf2ec-2091-4db7-86ac-5910aaced43c v1 missing"
# Partially applied (one row already correct) -> sets the rest; second run is a no-op.
psql -qtA -v ON_ERROR_STOP=1 -c "update public.walkthrough_videos set duration_seconds = 116 where id = '06216dc8-3420-49c3-a10c-dee8455a47db' and version = 1" >/dev/null
out=$(psql -qtA -v ON_ERROR_STOP=1 -f "$DUR" 2>&1); grep -q "6 row(s) set" <<<"$out" || { echo "FAIL: durations apply: $out" >&2; exit 1; }
grep -q "pre-state 06216dc8-3420-49c3-a10c-dee8455a47db: status=published duration_seconds=116" <<<"$out" || { echo "FAIL: pre-state notice: $out" >&2; exit 1; }
out=$(psql -qtA -v ON_ERROR_STOP=1 -f "$DUR" 2>&1); grep -q "0 row(s) set, 7 already correct" <<<"$out" || { echo "FAIL: durations idempotent: $out" >&2; exit 1; }
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin
  if (select string_agg(id || '=' || coalesce(duration_seconds::text, 'null'), ',' order by id, version) from public.walkthrough_videos)
     <> '06216dc8-3420-49c3-a10c-dee8455a47db=116,06216dc8-3420-49c3-a10c-dee8455a47db=null,1a004bd9-a257-4fd5-a285-f72ddd501e78=176,4580468f-2aec-4fff-9444-6a7ed50ddc9e=248,623d49a5-3400-4d32-9a84-3a82b536841c=86,8d70f650-bfad-40d8-b52e-bf39f549db62=65,99999999-0000-0000-0000-000000000001=null,a25d3424-afdf-42a4-b8e3-ea8652c78e2e=116,ef3cf2ec-2091-4db7-86ac-5910aaced43c=85'
  then raise exception 'durations: %', (select string_agg(id || '=' || coalesce(duration_seconds::text, 'null'), ',' order by id, version) from public.walkthrough_videos); end if;
end \$\$;" -c "select 'durations script apply + idempotent: ok'"
# Down: only rows still holding the script's value go back to NULL; idempotent.
psql -qtA -v ON_ERROR_STOP=1 -c "update public.walkthrough_videos set duration_seconds = 200 where id = '4580468f-2aec-4fff-9444-6a7ed50ddc9e'" >/dev/null
psql -qtA -v ON_ERROR_STOP=1 -f "${DUR%.sql}.down.sql" >/dev/null 2>&1
psql -qtA -v ON_ERROR_STOP=1 -f "${DUR%.sql}.down.sql" >/dev/null 2>&1
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin
  if (select count(*) from public.walkthrough_videos where duration_seconds is not null) <> 1
     or (select duration_seconds from public.walkthrough_videos where id = '4580468f-2aec-4fff-9444-6a7ed50ddc9e') <> 200 then raise exception 'durations down'; end if;
end \$\$;" -c "select 'durations script down: ok'"
psql -qtA -d postgres -c "drop database llpg_dur" >/dev/null
echo "learning library playback gate suite: PASS"
