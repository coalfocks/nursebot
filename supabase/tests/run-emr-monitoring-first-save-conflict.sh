#!/bin/bash
# 20261213030000: two Super Admins saving a room's FIRST config at once. THROWAWAY Postgres 15 only.
#   docker run -d --name efs-scratch --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55751:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55751 PGUSER=postgres supabase/tests/run-emr-monitoring-first-save-conflict.sh
# Prints one line per check; exits non-zero on any FAIL. Shows the pre-fix behaviour (23505) first, then the fix.
set -uo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
DB=efs_scratch; fails=0
psql -qtA -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
export PGDATABASE=$DB
SA1=00000000-0000-0000-0000-0000000000d1; SA2=00000000-0000-0000-0000-0000000000d2
psql -qtAX -v ON_ERROR_STOP=1 >/dev/null <<SQL
create schema if not exists auth;
do \$\$ begin create role anon nologin; exception when duplicate_object then null; end \$\$;
do \$\$ begin create role authenticated nologin; exception when duplicate_object then null; end \$\$;
do \$\$ begin create role service_role nologin; exception when duplicate_object then null; end \$\$;
create table public.profiles (id uuid primary key, role text not null, school_id uuid);
create table public.rooms (id bigint primary key, room_number text);
create table public.student_room_assignments (id uuid primary key, student_id uuid not null references public.profiles(id), room_id bigint not null references public.rooms(id), school_id uuid not null,
  status text default 'assigned', is_sandbox boolean default false, window_start timestamptz, effective_date timestamptz, completed_at timestamptz);
create table public.schools (id uuid primary key, name text);
\ir supabase/migrations/20261212140000_emr_monitoring_server_state.sql
insert into public.profiles values ('$SA1','super_admin',null), ('$SA2','super_admin',null);
insert into public.rooms select g, 'R'||g from generate_series(1, 40) g;
insert into public.emr_monitoring_room_configs (room_id, config, config_version, updated_by) values (40, '{"enabled":false,"mark":"existing"}', 3, '$SA1');
SQL
check() { if [ "$2" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: got [$2] want [$3]"; fails=$((fails+1)); fi; }
save() { psql -qtAX -c "\\set VERBOSITY terse" -c "set statement_timeout='20s'" -c "select public.emr_monitoring_save_config('$1', $2, '{\"enabled\":true,\"by\":\"$1\"}'::jsonb, $3)" 2>&1 | grep -v '^SET$' | sed -E 's/^psql:[^E]*ERROR: */ERR:/; s/^ERROR: */ERR:/'; }
# held: winner inserts and holds its transaction open; loser starts while it is open. Deterministic ordering.
held() { local room=$1 outcome=${2:-commit}
  ( psql -qtAX -c "begin" -c "select public.emr_monitoring_save_config('$SA1', $room, '{\"enabled\":true,\"by\":\"winner\"}'::jsonb, 0)" -c "select pg_sleep(1.5)" -c "$outcome" >/dev/null 2>&1 ) &
  sleep 0.5; save $SA2 $room 0; wait; }
burst() { local room=$1 T; T=$(date -u -d '+1 sec' '+%Y-%m-%d %H:%M:%S.%N+00')
  for u in $SA1 $SA2; do ( psql -qtAX -c "\\set VERBOSITY terse" -c "select pg_sleep_until('$T')" -c "select public.emr_monitoring_save_config('$u', $room, '{\"enabled\":true}'::jsonb, 0)" 2>&1 | grep -v '^$' | tail -1 | sed -E 's/^psql:[^E]*ERROR: */ERR:/; s/^ERROR: */ERR:/; s/ *$//' ) & done; wait; }
summ() { sed -E 's/^ERR:(duplicate key).*/ERR:23505/; s/^ERR:version_conflict.*/ERR:version_conflict/' | sort | uniq -c | awk '{print $2"x"$1}' | tr '\n' ' ' | sed 's/ $//'; }

echo "== before 20261213030000 (reproduction) =="
r=$(held 1); case "$r" in *duplicate\ key*) echo "REPRODUCED loser gets unique_violation 23505 (API 500 before the fix): $r";; *) echo "NOT REPRODUCED: $r";; esac
pre=$(psql -qtAX -c "select md5(pg_get_functiondef('public.emr_monitoring_save_config(uuid,bigint,jsonb,integer)'::regprocedure))")
before_rows=$(psql -qtAX -c "select md5(string_agg(room_id||':'||config::text||':'||config_version||':'||coalesce(updated_by::text,''), ',' order by room_id)) from public.emr_monitoring_room_configs where room_id <> 1")

echo "== after 20261213030000 =="
psql -qtAX -v ON_ERROR_STOP=1 -f supabase/migrations/20261213030000_emr_monitoring_first_save_conflict.sql >/dev/null
psql -qtAX -v ON_ERROR_STOP=1 -f supabase/migrations/20261213030000_emr_monitoring_first_save_conflict.sql >/dev/null && echo "PASS migration re-runnable"
check "held first save: loser gets version_conflict (API 409)" "$(held 2 | summ)" "ERR:version_conflictx1"
check "held first save: winner's config kept, version 1" "$(psql -qtAX -c "select config->>'by', config_version from public.emr_monitoring_room_configs where room_id=2")" "winner|1"
check "winner rolls back: waiting save succeeds with version 1" "$(held 3 rollback)" "1"
check "after winner rollback: loser's config stored" "$(psql -qtAX -c "select config->>'by', config_version from public.emr_monitoring_room_configs where room_id=3")" "$SA2|1"
for room in $(seq 4 23); do out=$(burst $room | summ); check "simultaneous first save room $room: exactly one 1 and one 409" "$out" "1x1 ERR:version_conflictx1"; done
check "existing room (v3): stale first-save (expected 0) refused" "$(save $SA2 40 0 | summ)" "ERR:version_conflictx1"
check "existing room (v3): config unchanged" "$(psql -qtAX -c "select config->>'mark', config_version from public.emr_monitoring_room_configs where room_id=40")" "existing|3"
check "existing room: normal CAS save still works (3 -> 4)" "$(save $SA2 40 3)" "4"
check "second save on a fresh room uses CAS (1 -> 2)" "$(save $SA1 24 0; save $SA1 24 1)" "$(printf '1\n2')"
check "non super admin still forbidden" "$(save 00000000-0000-0000-0000-0000000000ff 25 0 | sed 's/ (.*//')" "ERR:forbidden"
check "missing room still room_not_found" "$(save $SA1 999 0)" "ERR:room_not_found"
check "grants: only service_role executes" "$(psql -qtAX -c "select has_function_privilege('authenticated','public.emr_monitoring_save_config(uuid,bigint,jsonb,integer)','execute')::text||','||has_function_privilege('anon','public.emr_monitoring_save_config(uuid,bigint,jsonb,integer)','execute')::text||','||has_function_privilege('service_role','public.emr_monitoring_save_config(uuid,bigint,jsonb,integer)','execute')::text")" "false,false,true"

echo "== rollback =="
psql -qtAX -c "update public.emr_monitoring_room_configs set config = config || '{\"mark\":\"existing\"}', config_version = 3 where room_id = 40" >/dev/null
psql -qtAX -v ON_ERROR_STOP=1 -f supabase/rollbacks/20261213030000_emr_monitoring_first_save_conflict_rollback.sql >/dev/null
check "rollback restores the 20261212140000 function exactly" "$(psql -qtAX -c "select md5(pg_get_functiondef('public.emr_monitoring_save_config(uuid,bigint,jsonb,integer)'::regprocedure))")" "$pre"
check "rollback keeps every saved config row" "$(psql -qtAX -c "select count(*) from public.emr_monitoring_room_configs")" "25"
r=$(held 30); case "$r" in *duplicate\ key*) echo "PASS after rollback the old 23505 behaviour is back (as expected)";; *) echo "FAIL rollback behaviour: $r"; fails=$((fails+1));; esac
psql -qtA -d postgres -c "drop database $DB" >/dev/null
echo "fails=$fails"; exit $fails
