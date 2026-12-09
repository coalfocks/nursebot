#!/bin/bash
# Runs the Learning Library practice CARD suite on a THROWAWAY Postgres 15
# (production is 15.8). Never point this at the shared project.
#   docker run -d --name llpcard-scratch --tmpfs /var/lib/postgresql/data \
#     -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55438:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55438 PGUSER=postgres supabase/tests/run-learning-library-practice-card.sh
#   docker rm -f llpcard-scratch
# Builds on the PR #77 suite: fixture -> #77 pre -> 20261209200000 -> 201-207
# enable script -> #77 integration, then the card migration + data scripts.
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists llpc_scratch" -c "create database llpc_scratch" >/dev/null
export PGDATABASE=llpc_scratch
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
# Schema rollback (twice: idempotent). Card markers exist -> video_id stays nullable, rows kept.
rows_before=$(psql -qtA -c "select llpc_test.rows_digest()")
run supabase/rollbacks/20261209230000_learning_library_practice_card.rollback.sql
run supabase/rollbacks/20261209230000_learning_library_practice_card.rollback.sql
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin
  if to_regclass('public.learning_library_practice_card') is not null
     or to_regprocedure('public.get_learning_library_practice_card()') is not null
     or to_regprocedure('public.start_learning_library_practice_card(uuid)') is not null
     or to_regprocedure('public.learning_library_practice_card_room(uuid)') is not null then raise exception 'card rollback incomplete'; end if;
  if llpc_test.rows_digest() is distinct from '$rows_before' then raise exception 'card rollback changed rows'; end if;
  if to_regprocedure('public.learning_library_practice_attempt(uuid)') is null or to_regclass('public.learning_library_practice_rooms') is null then raise exception 'card rollback touched PR #77 objects'; end if;
end \$\$;" -c "select 'learning library practice card rollback (card markers kept): ok'"
# With no card markers the rollback restores NOT NULL and the full pre-migration digest.
psql -qtA -v ON_ERROR_STOP=1 -c "delete from public.learning_library_practice_attempts where video_id is null" >/dev/null
run supabase/migrations/20261209230000_learning_library_practice_card.sql
run supabase/rollbacks/20261209230000_learning_library_practice_card.rollback.sql
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin if llpc_test.digest() is distinct from (select digest from llpc_test.before)
  or (select is_nullable from information_schema.columns where table_schema='public' and table_name='learning_library_practice_attempts' and column_name='video_id') <> 'NO'
  then raise exception 'clean rollback did not restore the pre-migration schema'; end if; end \$\$;" -c "select 'learning library practice card clean rollback: ok'"
psql -qtA -d postgres -c "drop database llpc_scratch" >/dev/null
