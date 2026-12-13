# capture db label -> replay envelope + MAR reader + packet md5 for every pre-existing assignment of its own student
. "$(dirname "$0")/env.sh"; db=$1
psql -d $db -qtAX -c "select id||'|'||student_id||'|'||room_id||'|'||coalesce(case_key_version,'-')||'|'||is_sandbox||'|'||coalesce(assigned_by::text,'-')||'|'||coalesce(effective_date::text,'null')||'|'||coalesce(window_start::text,'null')||'|'||coalesce(window_end::text,'null') from public.student_room_assignments order by id" </dev/null |
while IFS='|' read id sid room cv sb by ed ws we; do
  q() { [ "$1" = null ] && echo null || echo "'$1'"; }
  echo "$id reader $(callas $db $sid "select md5(public.get_mar_assignment_reader('$id')::text)")"
  [ "$sb" = true ] && [ "$cv" != - ] && echo "$id replay $(callas $db $sid "select $FN('$id', $room, '$cv', $(q "$ed"), $(q "$ws"), $(q "$we"))::text")"
done
