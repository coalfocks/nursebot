. "$(dirname "$0")/env.sh"; db=new
X=$(psql -d $db -qtAX -c "select id from student_room_assignments where student_id='$A' and room_id=2006 and completed_at is null order by created_at desc limit 1")
IFS='|' read ed ws we <<<"$(psql -d $db -qtAX -F'|' -c "select coalesce(quote_literal(effective_date),'null'), coalesce(quote_literal(window_start),'null'), coalesce(quote_literal(window_end),'null') from student_room_assignments where id='$X'")"
REP="select $FN('$X', 2006, 'syn-mar-v1', $ed::timestamptz, $ws::timestamptz, $we::timestamptz)->>'replayed'"
hold() { printf "set lock_timeout='10s'; begin; set local role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$A\",\"role\":\"authenticated\"}', true) \\\\g /dev/null\n%s;\nselect pg_sleep(2); %s;\n" "$1" "$2" | psql -d $db -qtAX 2>&1 | grep -v '^$' | tr '\n' ' '; }
for order in replay-first update-first; do
  if [ $order = replay-first ]; then hold "$REP" rollback > /tmp/p85ser/dl/1 & else printf "set lock_timeout='10s'; begin; update student_room_assignments set status='in_progress' where id='$X'; select pg_sleep(2); rollback;\n" | psql -d $db -qtAX > /tmp/p85ser/dl/1 2>&1 & fi
  sleep 0.4; s=$(date +%s.%N)
  printf "set lock_timeout='10s'; begin; update student_room_assignments set status='in_progress' where id='$X'; rollback;\n" | psql -d $db -qtAX > /tmp/p85ser/dl/2 2>&1 &
  psql -d $db -qtAX -c "set lock_timeout='10s'; select (public.emr_monitoring_open_attempt('$A', '$X'))::text" 2>&1 > /tmp/p85ser/dl/3 &
  callas $db $A "select md5(public.get_mar_assignment_reader('$X')::text)" > /tmp/p85ser/dl/4 &
  callas $db $A "$REP" > /tmp/p85ser/dl/5 &
  wait; echo "deadlock[$order] on $X: holder=$(cat /tmp/p85ser/dl/1 | tr '\n' ' ') case-start-update=$(grep -c ERROR /tmp/p85ser/dl/2)err open_attempt=$(cut -c1-30 /tmp/p85ser/dl/3) reader=$(cat /tmp/p85ser/dl/4) replay=$(cat /tmp/p85ser/dl/5) elapsed=$(echo "$(date +%s.%N)-$s" | bc | cut -c1-4)s deadlocks=$(grep -il deadlock /tmp/p85ser/dl/* | wc -l)"
done
