#!/bin/bash
# Runs the Learning Library practice SQL suite on a THROWAWAY Postgres 15
# (production is 15.8). Never point this at the shared project.
#   docker run -d --name llp-scratch --tmpfs /var/lib/postgresql/data \
#     -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55437:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55437 PGUSER=postgres supabase/tests/run-learning-library-practice.sh
#   docker rm -f llp-scratch
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists llp_scratch" -c "create database llp_scratch" >/dev/null
export PGDATABASE=llp_scratch
run() { psql -qtA -v ON_ERROR_STOP=1 -f "$1"; }
run supabase/tests/fixtures/learning-library-practice-schema.sql
run supabase/tests/learning-library-practice.pre.sql
run supabase/migrations/20261209200000_learning_library_student_practice.sql
run supabase/scripts/20261209_enable_learning_library_practice_rooms.sql
run supabase/scripts/20261209_enable_learning_library_practice_rooms.sql   # idempotent
run supabase/tests/learning-library-practice.integration.sql
run supabase/rollbacks/20261209200000_learning_library_student_practice.rollback.sql
psql -qtA -v ON_ERROR_STOP=1 -c "do \$\$ begin if llp_test.existing_digest() is distinct from (select digest from llp_test.before) or to_regclass('public.learning_library_practice_attempts') is not null or to_regclass('public.learning_library_practice_rooms') is not null or exists (select 1 from pg_policies where policyname = 'published course videos readable by students') then raise exception 'rollback incomplete'; end if; end \$\$;" -c "select 'learning library practice rollback: ok'"
psql -qtA -d postgres -c "drop database llp_scratch" >/dev/null
