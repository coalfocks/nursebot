#!/bin/bash
# Runs the PR #77 practice suite PLUS the student-course media suite, in apply
# order, on a THROWAWAY Postgres 15 (production is 15.8). Never point this at
# the shared project.
#   docker run -d --name pr77-media-scratch-pg --tmpfs /var/lib/postgresql/data \
#     -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55447:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55447 PGUSER=postgres supabase/tests/run-learning-library-media.sh
#   docker rm -f pr77-media-scratch-pg
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists llm_scratch" -c "create database llm_scratch" >/dev/null
export PGDATABASE=llm_scratch
run() { psql -qtA -v ON_ERROR_STOP=1 -f "$1"; }
run supabase/tests/fixtures/learning-library-practice-schema.sql
run supabase/tests/fixtures/learning-library-media-schema.sql
run supabase/tests/learning-library-practice.pre.sql
# apply step 1: PR #77 migration
run supabase/migrations/20261209200000_learning_library_student_practice.sql
# apply step 2: room-enabling data script (twice: idempotent)
run supabase/scripts/20261209_enable_learning_library_practice_rooms.sql
run supabase/scripts/20261209_enable_learning_library_practice_rooms.sql
run supabase/tests/learning-library-practice.integration.sql
run supabase/tests/learning-library-media.pre.sql
# apply step 3: media migration
run supabase/migrations/20261209210000_learning_library_student_course_media.sql
# apply step 4 (Room 202 course item script, twice + its down script) runs inside the media integration
run supabase/tests/learning-library-media.integration.sql
# rollback media migration -> pre-media policy/function/grant digest and per-actor storage access
run supabase/rollbacks/20261209210000_learning_library_student_course_media.rollback.sql
run supabase/scripts/20261209_add_room202_video_to_student_course.down.sql
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin
  if llm_test.digest() is distinct from (select digest from llm_test.before) then raise exception 'media rollback: policies/functions/grants differ'; end if;
  if exists (select * from llm_test.snapshot() except select * from llm_test.access_before)
     or exists (select * from llm_test.access_before except select * from llm_test.snapshot()) then
    raise exception 'media rollback: storage access differs from before';
  end if; end \$\$;" -c "select 'learning library media rollback: ok'"
# then the PR #77 rollback, exactly as its own runner checks it
run supabase/rollbacks/20261209200000_learning_library_student_practice.rollback.sql
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin if llp_test.existing_digest() is distinct from (select digest from llp_test.before) or to_regclass('public.learning_library_practice_attempts') is not null or to_regclass('public.learning_library_practice_rooms') is not null or exists (select 1 from pg_policies where policyname = 'published course videos readable by students') then raise exception 'rollback incomplete'; end if; end \$\$;" -c "select 'learning library practice rollback: ok'"
psql -qtA -d postgres -c "drop database llm_scratch" >/dev/null
