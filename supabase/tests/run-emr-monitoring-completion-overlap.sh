#!/bin/bash
# EMR Monitoring: reads that overlap an uncommitted completion (20261213010000) on a THROWAWAY Postgres 15, with real sessions.
# Never point this at a shared project.
#   docker run -d --name emo-scratch --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55731:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55731 PGUSER=postgres supabase/tests/run-emr-monitoring-completion-overlap.sh
#   docker rm -f emo-scratch
# OVERLAP_BASE=1        stop at 20261212230000 (the code before the fix: reproduces the race, expected to FAIL)
# OVERLAP_EXTRA=<file>  apply extra SQL after the migrations (mutation runs)
# VERBOSE=1              print every check, not only failures
# Every session runs with lock_timeout / statement_timeout, so a hang fails instead of blocking.
set -uo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
ROOT=$PWD
DB=emo_scratch
W=$(mktemp -d); trap 'rm -rf "$W"' EXIT
export PGOPTIONS="-c lock_timeout=6s -c statement_timeout=20s -c client_min_messages=warning"
psql -qtAX -d postgres -c "drop database if exists $DB" -c "create database $DB" >/dev/null
export PGDATABASE=$DB
P() { psql -qtAX -v ON_ERROR_STOP=1 "$@"; }

P >/dev/null <<SQL
create schema if not exists auth;
do \$\$ begin create role anon nologin; exception when duplicate_object then null; end \$\$;
do \$\$ begin create role authenticated nologin; exception when duplicate_object then null; end \$\$;
do \$\$ begin create role service_role nologin; exception when duplicate_object then null; end \$\$;
create table public.profiles (id uuid primary key, role text not null, school_id uuid);
create table public.rooms (id bigint primary key, room_number text);
create table public.schools (id uuid primary key, name text);
create table public.student_room_assignments (id uuid primary key, student_id uuid not null references public.profiles(id), room_id bigint not null references public.rooms(id), school_id uuid not null,
  status text default 'assigned' check (status in ('assigned', 'in_progress', 'bedside', 'completed')), is_sandbox boolean default false, window_start timestamptz, effective_date timestamptz, completed_at timestamptz);
\ir $ROOT/supabase/migrations/20261016190000_enforce_assignment_window_activation.sql
\ir $ROOT/supabase/migrations/20261120090000_case_started_at.sql
\ir $ROOT/supabase/migrations/20261212140000_emr_monitoring_server_state.sql
\ir $ROOT/supabase/migrations/20261212230000_emr_monitoring_freeze_at_case_start.sql
SQL
[ "${OVERLAP_BASE:-}" = 1 ] || P -f supabase/migrations/20261213010000_emr_monitoring_read_waits_for_completion.sql >/dev/null
[ -n "${OVERLAP_EXTRA:-}" ] && P -f "$OVERLAP_EXTRA" >/dev/null

P >/dev/null <<'SQL'
-- a1 owner, a2 same-school learner, b1 other school, ca school admin, sa super admin
insert into public.profiles values
  ('00000000-0000-0000-0000-0000000000a1', 'student', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000a2', 'student', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000b1', 'student', '00000000-0000-0000-0000-00000000000b'),
  ('00000000-0000-0000-0000-0000000000ca', 'school_admin', '00000000-0000-0000-0000-00000000000a'),
  ('00000000-0000-0000-0000-0000000000d1', 'super_admin', '00000000-0000-0000-0000-00000000000a');
insert into public.rooms values (1, 'R1');
select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, '{"enabled":true,"marker":"v1"}', 0);
create schema t;
create table t.log (tag text primary key, res text, err text, waited double precision, t0 timestamptz, t1 timestamptz);
-- Runs one statement, records its result / error and how long it took (including any lock wait).
create function t.timed(p_tag text, p_sql text) returns void language plpgsql as $$
declare t0 timestamptz := clock_timestamp(); r text; e text;
begin
  begin execute p_sql into r; exception when others then e := sqlstate || ' ' || sqlerrm; end;
  insert into t.log values (p_tag, r, e, extract(epoch from clock_timestamp() - t0), t0, clock_timestamp());
end $$;
create function t.wait_sleeping(p_app text) returns void language plpgsql as $$
declare i int := 0;
begin
  while not exists (select 1 from pg_stat_activity where application_name = p_app and wait_event = 'PgSleep') loop
    i := i + 1; if i > 1000 then raise exception 'session % never reached its hold', p_app; end if; perform pg_sleep(0.01);
  end loop;
end $$;
create function t.open(p_a uuid, p_u uuid default '00000000-0000-0000-0000-0000000000a1') returns jsonb language sql as $$ select public.emr_monitoring_open_attempt(p_u, p_a) $$;
create function t.sa_save(p_marker text) returns integer language sql as $$
  select public.emr_monitoring_save_config('00000000-0000-0000-0000-0000000000d1', 1, jsonb_build_object('enabled', true, 'marker', p_marker), (select config_version from public.emr_monitoring_room_configs where room_id = 1)) $$;
create function t.mk(p_a uuid, p_start boolean default true) returns void language plpgsql as $$ begin
  insert into public.student_room_assignments (id, student_id, room_id, school_id) values (p_a, '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-00000000000a');
  if p_start then update public.student_room_assignments set status = 'in_progress' where id = p_a; end if; end $$;
create function t.ok(p_name text, p_cond boolean, p_detail text default '') returns void language plpgsql as $$ begin
  if p_cond is true then raise notice 'ok %', p_name; else raise notice 'FAIL % %', p_name, p_detail; end if; end $$;
create function t.r(p_tag text) returns jsonb language sql as $$ select res::jsonb from t.log where tag = p_tag $$;
create function t.settled(p_a uuid) returns double precision language sql as $$ select extract(epoch from completed_at - case_started_at)::double precision from public.student_room_assignments where id = p_a $$;
create function t.n(p_a uuid) returns bigint language sql as $$ select count(*) from public.emr_monitoring_attempts where assignment_id = p_a $$;
SQL
DL0=$(P -c "select deadlocks from pg_stat_database where datname = current_database()")

uuid() { P -c "select gen_random_uuid()"; }
# hold APP "SQL..." SECONDS END: run SQL in a transaction on its own session, keep it open SECONDS, then END (commit|rollback).
hold() { PGAPPNAME=$1 psql -qtAX -v ON_ERROR_STOP=1 -c "begin; $2; select pg_sleep($3); $4;" >/dev/null 2>"$W/$1.err" & }
# after APP OFFSET TAG "SQL": once APP is holding, wait OFFSET more seconds, then run SQL timed as TAG on a new session.
after() { psql -qtAX -c "select t.wait_sleeping('$1')" -c "select pg_sleep($2)" -c "select t.timed('$3', \$q\$$4\$q\$)" >/dev/null 2>"$W/$3.err" & }
check() { P -c "set client_min_messages = notice" -c "$1" 2>&1 | sed -n 's/.*NOTICE:  //p' >> "$W/results"; }
clean_errs() { ! grep -q . "$W"/${1:-*}.err 2>/dev/null; } # clean_errs [SESSION]: no stderr from that session (default: any)
OWNER=00000000-0000-0000-0000-0000000000a1; SA=00000000-0000-0000-0000-0000000000d1
COMPLETE() { echo "update public.student_room_assignments set status = 'completed' where id = '$1' returning status"; }

# ---------- 1: held completion + concurrent read: blocks, then the post-commit view; hold / offset sweep ----------
for H in 0.3 1.1 2.0; do
  for F in 0 0.5 0.85; do
    a=$(uuid); P -c "select t.mk('$a')" >/dev/null; off=$(awk "BEGIN{print $H*$F}"); tag="held_${H}_${F}"
    hold "c_$tag" "$(COMPLETE "$a")" "$H" commit
    after "c_$tag" "$off" "$tag" "select t.open('$a')::text"
    wait
    check "select t.ok('1 hold ${H}s read +${off}s: no error', (select err is null from t.log where tag = '$tag'), (select err from t.log where tag = '$tag'));
           select t.ok('1 hold ${H}s read +${off}s: served the completed view', (t.r('$tag') ->> 'ended')::boolean, t.r('$tag')::text);
           select t.ok('1 hold ${H}s read +${off}s: identical to the post-commit re-read', t.r('$tag') = t.open('$a'), t.r('$tag')::text || ' vs ' || t.open('$a')::text);
           select t.ok('1 hold ${H}s read +${off}s: trace ends exactly at completed_at', (t.r('$tag') ->> 'elapsedSec')::double precision = t.settled('$a'), (t.r('$tag') ->> 'elapsedSec') || ' vs ' || t.settled('$a'));
           select t.ok('1 hold ${H}s read +${off}s: blocked until commit', (select waited >= greatest(0, $H - $off - 0.15) from t.log where tag = '$tag'), (select waited::text from t.log where tag = '$tag'));"
  done
done

# ---------- 2: held completion rolled back: reader proceeds live; a later real completion settles ----------
for H in 0.3 1.1; do
  a=$(uuid); P -c "select t.mk('$a')" >/dev/null; tag="rb_$H"
  hold "c_$tag" "$(COMPLETE "$a")" "$H" rollback
  after "c_$tag" 0.1 "$tag" "select t.open('$a')::text"
  wait
  check "select t.ok('2 rollback ${H}s: reader not ended', (t.r('$tag') ->> 'ended')::boolean = false and (t.r('$tag') ->> 'enabled')::boolean, coalesce(t.r('$tag')::text, (select err from t.log where tag = '$tag')));
         select t.ok('2 rollback ${H}s: live clock read after the rollback', (select (t.r('$tag') ->> 'elapsedSec')::double precision between extract(epoch from t0 - a.case_started_at) + greatest(0, $H - 0.25) and extract(epoch from t1 - a.case_started_at)
            from t.log, public.student_room_assignments a where tag = '$tag' and a.id = '$a'), t.r('$tag')::text);
         select t.ok('2 rollback ${H}s: assignment still in_progress, attempt not ended', (select a.status = 'in_progress' and a.completed_at is null and x.ended_at is null from public.student_room_assignments a join public.emr_monitoring_attempts x on x.assignment_id = a.id where a.id = '$a'));"
  P -c "$(COMPLETE "$a")" >/dev/null
  check "select t.ok('2 rollback ${H}s: later real completion settles at completed_at', (t.open('$a') ->> 'ended')::boolean and (t.open('$a') ->> 'elapsedSec')::double precision = t.settled('$a'), t.open('$a')::text);"
done

# ---------- 3: ordering both ways ----------
a=$(uuid); P -c "select t.mk('$a')" >/dev/null
P -c "select t.timed('ord_read_first', \$q\$select t.open('$a')::text\$q\$)" -c "$(COMPLETE "$a")" >/dev/null
check "select t.ok('3 read finished before the completion: live, never past the later completed_at', (t.r('ord_read_first') ->> 'ended')::boolean = false and (t.r('ord_read_first') ->> 'elapsedSec')::double precision <= t.settled('$a'), t.r('ord_read_first')::text || ' settled ' || t.settled('$a'));
       select t.ok('3 ...then settled', (t.open('$a') ->> 'elapsedSec')::double precision = t.settled('$a') and (t.open('$a') ->> 'ended')::boolean);"
a=$(uuid); P -c "select t.mk('$a')" -c "$(COMPLETE "$a")" >/dev/null
P -c "select t.timed('ord_complete_first', \$q\$select t.open('$a')::text\$q\$)" >/dev/null
check "select t.ok('3 completion committed, then read: settled and stable', t.r('ord_complete_first') = t.open('$a') and (t.r('ord_complete_first') ->> 'elapsedSec')::double precision = t.settled('$a'), t.r('ord_complete_first')::text);"

# ---------- 4: two readers during one held completion ----------
a=$(uuid); P -c "select t.mk('$a')" >/dev/null
hold c_dbl "$(COMPLETE "$a")" 1.1 commit
after c_dbl 0.2 dbl_1 "select t.open('$a')::text"
after c_dbl 0.3 dbl_2 "select t.open('$a')::text"
wait
check "select t.ok('4 double open: both identical to each other and to the post-commit read', t.r('dbl_1') = t.r('dbl_2') and t.r('dbl_1') = t.open('$a') and (t.r('dbl_1') ->> 'ended')::boolean, coalesce(t.r('dbl_1')::text, 'null') || ' / ' || coalesce(t.r('dbl_2')::text, 'null'));
       select t.ok('4 double open: one attempt row', t.n('$a') = 1);"

# ---------- 5: Super Admin settings save during the overlap ----------
a=$(uuid); P -c "select t.mk('$a')" >/dev/null
v0=$(P -c "select frozen_config_version from public.emr_monitoring_attempts where assignment_id = '$a'")
hold c_save "$(COMPLETE "$a")" 1.5 commit
after c_save 0.2 save_rd "select t.open('$a')::text"
after c_save 0.4 save_sv "select t.sa_save('during-overlap')::text"
wait
check "select t.ok('5 settings save during the overlap does not wait on it', (select err is null and waited < 0.3 from t.log where tag = 'save_sv'), (select coalesce(err, waited::text) from t.log where tag = 'save_sv'));
       select t.ok('5 ...reader still gets the frozen config and the post-commit view', t.r('save_rd') = t.open('$a') and (t.r('save_rd') ->> 'configVersion')::int = $v0 and t.r('save_rd') #>> '{config,marker}' <> 'during-overlap', t.r('save_rd')::text);
       select t.ok('5 ...frozen attempt config untouched, room config moved on', (select frozen_config_version = $v0 from public.emr_monitoring_attempts where assignment_id = '$a') and (select config ->> 'marker' = 'during-overlap' from public.emr_monitoring_room_configs where room_id = 1));"

# ---------- 6: deadlock matrix, each real unit held open (its locks kept) while another runs, both orders ----------
# units: complete(X), open(X), cas(X) Super Admin harness, hstate(X), save(room), start(Y) Case Start capture,
# and complete-lock-first(X): an app that locks the assignment row first, then completes (exercises the interleaving).
unit() { # unit NAME X Y -> SQL
  case $1 in
    complete) COMPLETE "$2";;
    open) echo "select t.open('$2')::text";;
    cas) echo "select public.emr_monitoring_harness_cas_fetal('$SA', '$2', (select fetal_state from public.emr_monitoring_attempts where assignment_id = '$2'), '{\"prerequisiteAtSec\": null, \"orderAtSec\": 1, \"connectedAtSec\": null}')::text";;
    hstate) echo "select public.emr_monitoring_harness_state('$SA', '$2')::text";;
    save) echo "select t.sa_save('m' || floor(random() * 1e6)::text)::text";;
    start) echo "update public.student_room_assignments set status = 'in_progress' where id = '$3' returning status";;
  esac
}
pair() { # pair HELD OTHER
  local x y tag; x=$(uuid); y=$(uuid); P -c "select t.mk('$x')" -c "select t.mk('$y', false)" >/dev/null; tag="dl_$1_$2"
  hold "h_$tag" "$(unit "$1" "$x" "$y")" 0.8 commit
  after "h_$tag" 0.2 "$tag" "$(unit "$2" "$x" "$y")"
  wait
  check "select t.ok('6 $1 held, then $2: no deadlock or timeout', (select err is null or err like 'P0001 attempt_ended%' from t.log where tag = '$tag') and $(clean_errs "h_$tag" && echo true || echo false),
           (select coalesce(err, '') from t.log where tag = '$tag') || ' $(tr -d "'\n" < "$W/h_$tag.err")');
         select t.ok('6 $1 held, then $2: coherent (at most one attempt each, ended_at = completed_at when completed)',
           t.n('$x') <= 1 and t.n('$y') <= 1 and not exists (select 1 from public.student_room_assignments a join public.emr_monitoring_attempts x on x.assignment_id = a.id
             where a.id in ('$x', '$y') and case when a.status = 'completed' then x.ended_at is distinct from a.completed_at else x.ended_at is not null end));"
}
for p in "complete open" "open complete" "complete cas" "cas complete" "complete hstate" "hstate complete" "complete save" "save complete" \
         "open save" "save open" "start save" "save start" "start complete" "complete start" "cas open" "open cas"; do pair $p; done
# Case Start held while the learner reads the same assignment: the read waits and sees the captured attempt.
y=$(uuid); P -c "select t.mk('$y', false)" >/dev/null
hold h_start_rd "update public.student_room_assignments set status = 'in_progress' where id = '$y'" 0.8 commit
after h_start_rd 0.2 start_rd "select t.open('$y')::text"
wait
check "select t.ok('6 Case Start held, then open on it: waits and sees the captured attempt', (t.r('start_rd') ->> 'enabled')::boolean and (select waited >= 0.45 from t.log where tag = 'start_rd'), coalesce(t.r('start_rd')::text, (select err from t.log where tag = 'start_rd')));"
# Completion that locks its row first, then completes, while a read comes in between (catches a reversed lock order).
x=$(uuid); P -c "select t.mk('$x')" >/dev/null
hold h_lockfirst "select 1 from public.student_room_assignments where id = '$x' for update; select pg_sleep(0.8); $(COMPLETE "$x")" 0.01 commit
after h_lockfirst 0.2 lockfirst "select t.open('$x')::text"
wait
check "select t.ok('6 lock-first completion with a read in between: no deadlock, read is the settled view', (select err is null from t.log where tag = 'lockfirst') and $(clean_errs h_lockfirst && echo true || echo false) and t.r('lockfirst') = t.open('$x'),
         coalesce((select err from t.log where tag = 'lockfirst'), '') || ' $(tr -d "'\n" < "$W/h_lockfirst.err")');"
# Everything at once: completion held; reader, double reader, settings save, Case Start of another assignment, harness state and CAS.
x=$(uuid); y=$(uuid); P -c "select t.mk('$x')" -c "select t.mk('$y', false)" >/dev/null
hold h_all "$(COMPLETE "$x")" 1.2 commit
after h_all 0.1 all_open "$(unit open "$x" "$y")"
after h_all 0.2 all_save "$(unit save "$x" "$y")"
after h_all 0.3 all_start "$(unit start "$x" "$y")"
after h_all 0.4 all_cas "$(unit cas "$x" "$y")"
after h_all 0.5 all_hstate "$(unit hstate "$x" "$y")"
after h_all 0.6 all_open2 "$(unit open "$x" "$y")"
wait
check "select t.ok('6 all at once: every session finished without deadlock/timeout', (select count(*) = 6 and bool_and(err is null or err like 'P0001 attempt_ended%') from t.log where tag like 'all\_%') and $(clean_errs && echo true || echo false),
         (select string_agg(tag || '=' || coalesce(err, 'ok'), ', ') from t.log where tag like 'all\_%'));
       select t.ok('6 all at once: readers got the settled view, late harness event refused, Case Start captured', t.r('all_open') = t.open('$x') and t.r('all_open2') = t.open('$x')
         and (select err like 'P0001 attempt_ended%' from t.log where tag = 'all_cas') and (t.r('all_hstate') ->> 'ended')::boolean and t.n('$y') = 1
         and (select fetal_state ->> 'orderAtSec' is null from public.emr_monitoring_attempts where assignment_id = '$x'),
         (select string_agg(tag || '=' || coalesce(err, res), ' | ') from t.log where tag like 'all\_%'));"
# Reader holding its share lock while the completion, a save and a Case Start come in.
x=$(uuid); y=$(uuid); P -c "select t.mk('$x')" -c "select t.mk('$y', false)" >/dev/null
hold h_rdall "$(unit open "$x" "$y")" 0.8 commit
after h_rdall 0.1 rdall_complete "$(COMPLETE "$x")"
after h_rdall 0.2 rdall_save "$(unit save "$x" "$y")"
after h_rdall 0.3 rdall_start "$(unit start "$x" "$y")"
wait
check "select t.ok('6 reader held, then completion + save + Case Start: no deadlock, completion waited for the reader, settled after', (select count(*) = 3 and bool_and(err is null) from t.log where tag like 'rdall\_%') and $(clean_errs && echo true || echo false)
         and (select waited >= 0.45 from t.log where tag = 'rdall_complete') and (t.open('$x') ->> 'elapsedSec')::double precision = t.settled('$x'),
         (select string_agg(tag || '=' || coalesce(err, waited::text), ', ') from t.log where tag like 'rdall\_%'));"

# ---------- 7: isolation while the owner's completion is held: same 'forbidden', immediately, nothing locked ----------
x=$(uuid); P -c "select t.mk('$x')" >/dev/null
hold h_iso "$(COMPLETE "$x")" 1.2 commit
after h_iso 0.1 iso_a2 "select t.open('$x', '00000000-0000-0000-0000-0000000000a2')::text"
after h_iso 0.1 iso_b1 "select t.open('$x', '00000000-0000-0000-0000-0000000000b1')::text"
after h_iso 0.1 iso_ca "select t.open('$x', '00000000-0000-0000-0000-0000000000ca')::text"
after h_iso 0.1 iso_sa "select t.open('$x', '$SA')::text"
after h_iso 0.1 iso_none "select t.open(gen_random_uuid(), '00000000-0000-0000-0000-0000000000a2')::text"
after h_iso 0.1 iso_nouser "select t.open('$x', gen_random_uuid())::text"
wait
check "select t.ok('7 every non-owner (same school, other school, admin, super admin, unknown user) and an unknown id: forbidden', (select count(*) = 6 and bool_and(err = '42501 forbidden') from t.log where tag like 'iso\_%'), (select string_agg(tag || '=' || coalesce(err, res), ', ') from t.log where tag like 'iso\_%'));
       select t.ok('7 ...and none of them waited on the owner''s pending completion', (select bool_and(waited < 0.2) from t.log where tag like 'iso\_%'), (select string_agg(tag || '=' || round(waited::numeric, 3), ', ') from t.log where tag like 'iso\_%'));"
check "select t.ok('7 owner after commit: settled', (t.open('$x') ->> 'elapsedSec')::double precision = t.settled('$x'));"

sleep 1.2 # cumulative stats are flushed by each backend shortly after it goes idle
check "select t.ok('6 pg_stat_database deadlocks unchanged ($DL0)', deadlocks = $DL0, deadlocks::text) from pg_stat_database where datname = current_database();"
if grep -l -E '40P01|deadlock' "$W"/*.err >/dev/null 2>&1; then echo "FAIL a session hit a deadlock: $(grep -h -E '40P01|deadlock' "$W"/*.err | head -3)" | tee -a "$W/results"; fi

if [ "${VERBOSE:-}" = 1 ]; then cat "$W/results"; else grep '^FAIL' "$W/results"; fi
n_ok=$(grep -c '^ok ' "$W/results"); n_fail=$(grep -c '^FAIL' "$W/results")
psql -qtAX -d postgres -c "drop database $DB" >/dev/null
echo "completion overlap: $n_ok ok, $n_fail failed"
[ "$n_fail" = 0 ]
