. "$(dirname "$0")/env.sh"; db=${1:-new}; iters=${2:-50}; bad=0; tot=0
for it in $(seq 1 $iters); do n=$((4 + it % 5)); id=$(printf "${3:-a7200000}-0000-4000-8000-%012d" $it)
  burst $db $n $id > /tmp/p85ser/burst.out
  retry=$(callas $db $A "$(start x $id)")
  c=$(grep -c '"replayed": false' /tmp/p85ser/burst.out); r=$(grep -cF "$retry" /tmp/p85ser/burst.out); e=$(grep -c '^ERR' /tmp/p85ser/burst.out)
  rows=$(psql -d $db -qtAX -c "select (select count(*) from student_room_assignments where id='$id')||'/'||(select count(*) from manual_mar_assignment_snapshots where assignment_id='$id')")
  tot=$((tot+n)); if [ "$c" != 1 ] || [ "$r" != $((n-1)) ] || [ "$e" != 0 ] || [ "$rows" != 1/1 ] || ! grep -q '"replayed": true' <<<"$retry"; then bad=$((bad+1)); echo "iter $it n=$n create=$c replay_eq_retry=$r err=$e rows=$rows"; fi
done
echo "a: $iters bursts ($tot calls, 4-8 per burst): $bad bad iterations; locks left: $(psql -d $db -qtAX -c "select count(*) from pg_locks where locktype='advisory'")"
