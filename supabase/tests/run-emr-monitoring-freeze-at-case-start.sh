#!/bin/bash
# EMR Monitoring freeze-at-Case-Start (20261212230000) on a THROWAWAY Postgres 15. Never point this at a shared project.
#   docker run -d --name ems-scratch --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55461:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55461 PGUSER=postgres supabase/tests/run-emr-monitoring-freeze-at-case-start.sh
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists emf_scratch" -c "create database emf_scratch" >/dev/null
export PGDATABASE=emf_scratch
# Once on 20261212230000 alone, once with 20261213010000 (reads wait for a pending completion) applied on top.
for extra in "" "-v with_20261213010000=1"; do
  psql -qtA -d postgres -c "drop database if exists emf_scratch" -c "create database emf_scratch" >/dev/null
  # shellcheck disable=SC2086
  psql -qtA -v ON_ERROR_STOP=1 $extra -c "set client_min_messages = notice" -f supabase/tests/emr-monitoring-freeze-at-case-start.integration.sql 2>&1 | tee /tmp/emf-out.$$ | grep -E "FAIL|ERROR|: ok$" || true
  grep -q 'freeze at case start rollback: ok' /tmp/emf-out.$$ || { echo "FAILED"; rm -f /tmp/emf-out.$$; exit 1; }
  echo "sql checks passed${extra:+ (with 20261213010000)}: $(grep -c 'NOTICE:  ok' /tmp/emf-out.$$)"; rm -f /tmp/emf-out.$$
done

# 6 (concurrency): two sessions start the same assignment at the same time; exactly one capture.
psql -qtA -d postgres -c "drop database emf_scratch" -c "create database emf_scratch" >/dev/null
psql -qtA -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<'SQL'
create schema if not exists auth;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create table public.profiles (id uuid primary key, role text not null, school_id uuid);
create table public.rooms (id bigint primary key, room_number text);
create table public.schools (id uuid primary key, name text);
create table public.student_room_assignments (id uuid primary key, student_id uuid not null references public.profiles(id), room_id bigint not null references public.rooms(id), school_id uuid not null,
  status text default 'assigned', is_sandbox boolean default false, window_start timestamptz, effective_date timestamptz, completed_at timestamptz);
\ir supabase/migrations/20261016190000_enforce_assignment_window_activation.sql
\ir supabase/migrations/20261120090000_case_started_at.sql
\ir supabase/migrations/20261212140000_emr_monitoring_server_state.sql
\ir supabase/migrations/20261212230000_emr_monitoring_freeze_at_case_start.sql
\ir supabase/migrations/20261213010000_emr_monitoring_read_waits_for_completion.sql
insert into public.profiles values ('00000000-0000-0000-0000-0000000000a1', 'student', '00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-0000000000d1', 'super_admin', null);
insert into public.rooms values (1, 'R1');
select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, '{"enabled":true,"marker":"v1"}', 0);
insert into public.student_room_assignments (id, student_id, room_id, school_id) values ('c0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a');
SQL
start='begin; update public.student_room_assignments set status = '"'"'in_progress'"'"' where id = '"'"'c0000000-0000-0000-0000-000000000001'"'"'; select pg_sleep(1); commit;'
psql -qtA -c "$start" >/dev/null & p1=$!
psql -qtA -c "select pg_sleep(0.2)" -c "select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, '{\"enabled\":true,\"marker\":\"v2\"}', 1)" -c "$start" >/dev/null & p2=$!
wait $p1 $p2
got=$(psql -qtA -c "select count(*) || ',' || min(frozen_config->>'marker') || ',' || bool_and(t.started_at = a.case_started_at) from public.emr_monitoring_attempts t join public.student_room_assignments a on a.id = t.assignment_id")
[ "$got" = "1,v1,true" ] && echo "concurrent starts: one capture (v1) ok" || { echo "FAIL concurrent starts: $got"; exit 1; }
psql -qtA -d postgres -c "drop database emf_scratch" >/dev/null

# Reads overlapping an uncommitted completion (20261213010000): real sessions, both lock orders, deadlock matrix, isolation.
supabase/tests/run-emr-monitoring-completion-overlap.sh
