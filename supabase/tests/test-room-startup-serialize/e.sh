export PGHOST=127.0.0.1 PGPORT=55721 PGUSER=postgres; db=$1
st() { printf "\\\\set VERBOSITY terse\nset lock_timeout='15s'; set statement_timeout='20s';\nselect set_config('request.jwt.claim.sub', '%s', false) \\\\g /dev/null\nset role authenticated;\nselect pg_sleep_until('%s') \\\\g /dev/null\nselect public.start_learning_library_test_room_practice('%s')::text;\n" "$1" "$2" "$3" | psql -d $db -qtAX 2>&1 | grep -v '^$' | tail -1 | sed 's/^ERROR: */ERR:/; s/"assignmentId": "[^"]*", //'; }
sm() { sed -E 's/ "(caseVersion|packetRevision)": [^,}]*,?//g' | sort | uniq -c | tr '\n' ';' | tr -s ' '; }
T3=00000000-0000-0000-0000-0000000000e6; T5=00000000-0000-0000-0000-0000000000e8
T=$(date -u -d '+1 sec' '+%F %T.%N+00'); for i in 1 2 3 4; do st $T3 "$T" e6000000-0000-0000-0000-0000000000a1 > /tmp/p85ser/er/r.$i & done; wait
echo "e[$db] gated T3 x4 same id: $(cat /tmp/p85ser/er/r.* | sm) rows=$(psql -d $db -qtAX -c "select count(*) from student_room_assignments where student_id='$T3'")"
T=$(date -u -d '+1 sec' '+%F %T.%N+00'); for i in 1 2 3 4; do st $T5 "$T" e8000000-0000-0000-0000-0000000000a1 > /tmp/p85ser/er/r.$i & done; wait
echo "e[$db] allowed T5 x4 same id: $(cat /tmp/p85ser/er/r.* | sm)"
T=$(date -u -d '+1 sec' '+%F %T.%N+00'); for i in 1 2 3 4; do st $T5 "$T" e8000000-0000-0000-0000-0000000000b$i > /tmp/p85ser/er/r.$i & done; wait
echo "e[$db] allowed T5 x4 different ids: $(cat /tmp/p85ser/er/r.* | sm) assignments/markers/snapshots=$(psql -d $db -qtAX -c "select (select count(*) from student_room_assignments where student_id='$T5')||'/'||(select count(*) from learning_library_test_room_attempts where test_user_id='$T5')||'/'||(select count(*) from manual_mar_assignment_snapshots s join student_room_assignments a on a.id=s.assignment_id where a.student_id='$T5')")"
