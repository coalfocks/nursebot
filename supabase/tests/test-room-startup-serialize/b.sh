# Winner rollback / winner error mid-function (scratch only). Injects a temporary trigger that fails only for sessions with
# p85ser.fail=1 after a 2 s sleep (i.e. after the winner took the advisory lock and inserted); dropped at the end.
. "$(dirname "$0")/env.sh"; db=${1:-new}; mkdir -p /tmp/p85ser/lr
psql -d $db -qX -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
create or replace function public._p85ser_fail_trg() returns trigger language plpgsql as $$
begin if current_setting('p85ser.fail', true) = '1' then perform pg_sleep(2); raise exception 'P85SER_INJECTED_MIDFUNCTION_FAILURE'; end if; return new; end $$;
drop trigger if exists _p85ser_fail on public.student_room_assignments;
create trigger _p85ser_fail before insert on public.student_room_assignments for each row execute function public._p85ser_fail_trg();
SQL
for mode in rollback midfunction; do for k in 1 2 3; do
  id=$(printf 'a7400000-0000-4000-8000-%04d%08d' $([ $mode = rollback ] && echo 3 || echo 4) $k)
  if [ $mode = rollback ]; then w="$(start x $id) \\g /dev/null
select pg_sleep(2.5); rollback"; pre="begin;"; else w="$(start x $id)"; pre="set p85ser.fail='1';"; fi
  printf "\\\\set VERBOSITY terse\nset lock_timeout='15s'; set statement_timeout='20s'; %s\nset role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$A\",\"role\":\"authenticated\"}', false) \\\\g /dev/null\n%s;\n" "$pre" "$w" | psql -d $db -qtAX > /tmp/p85ser/winner.out 2>&1 &
  sleep 0.5; held=$(psql -d $db -qtAX -c "select count(*) from pg_locks where locktype='advisory' and granted")
  rm -f /tmp/p85ser/lr/*; for i in 1 2 3 4; do callas $db $A "$(start x $id)" > /tmp/p85ser/lr/$i & done
  sleep 1; waiters=$(psql -d $db -qtAX -c "select count(*) from pg_locks where locktype='advisory' and not granted")
  wait
  rows=$(psql -d $db -qtAX -c "select (select count(*) from student_room_assignments where id='$id')||'/'||(select count(*) from manual_mar_assignment_snapshots where assignment_id='$id')||'/'||(select count(*) from manual_mar_assignment_snapshots s where not exists (select 1 from student_room_assignments a where a.id=s.assignment_id))")
  echo "b[$mode #$k] winner: $(grep -o 'P85SER[A-Z_]*' /tmp/p85ser/winner.out | head -1)$(grep -q . /tmp/p85ser/winner.out || echo rolled-back) | advisory held=$held, waiters while held=$waiters | losers: $(cat /tmp/p85ser/lr/* | summ) | assignment/snapshot/orphan snapshots=$rows | advisory locks left=$(psql -d $db -qtAX -c "select count(*) from pg_locks where locktype='advisory'")"
done; done
psql -d $db -qX -c "drop trigger _p85ser_fail on public.student_room_assignments; drop function public._p85ser_fail_trg()" >/dev/null
