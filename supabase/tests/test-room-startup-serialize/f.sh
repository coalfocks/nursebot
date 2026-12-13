. "$(dirname "$0")/env.sh"; db=$1; A2=a0000000-0000-4000-8000-0000000000a2; A3=a0000000-0000-4000-8000-0000000000a3
psql -d $db -qtAX -c "insert into schools select '5c000000-0000-4000-8000-000000000009', name||' 9' from schools limit 1 on conflict do nothing; create temp table _p as select * from profiles where id='$A'; update _p set id='$A3', email=email||'.3', school_id='5c000000-0000-4000-8000-000000000009'; insert into profiles select * from _p on conflict do nothing" >/dev/null 2>&1
PRE=156c5559-ec28-4a8d-8fff-f99a09b0a9c6; NEWID=a7600000-0000-4000-8000-000000000001
c() { local who=$1; shift; echo "$1 => $(callas $db "$who" "select $FN($2)::text" | sed 's/"replayed": [a-z]*//')"; }
c "" "anon" "'$NEWID', 2005, 'syn-mar-v1', null, null, null"
c $B "student B (other learner)" "'$NEWID', 2005, 'syn-mar-v1', null, null, null"
c $Cs "student C (other school)" "'$NEWID', 2005, 'syn-mar-v1', null, null, null"
c $D1 "school admin S1" "'$NEWID', 2005, 'syn-mar-v1', null, null, null"
c $D2 "school admin S2" "'$NEWID', 2005, 'syn-mar-v1', null, null, null"
c $S "super admin" "'$NEWID', 2005, 'syn-mar-v1', null, null, null"
c $A "null uuid" "null, 2005, 'syn-mar-v1', null, null, null"
c $A "null room" "'$NEWID', null, 'syn-mar-v1', null, null, null"
c $A "blank case version" "'$NEWID', 2005, '  ', null, null, null"
c $A "room not found" "'$NEWID', 999999, 'syn-mar-v1', null, null, null"
c $A3 "test_user other school (room not shared)" "'$NEWID', 2005, 'syn-mar-v1', null, null, null"
c $A "ineligible/unpublished case version" "'$NEWID', 2005, 'syn-mar-v9', null, null, null"
c $A "pre-migration UUID, different effective_date" "'$PRE', 2005, 'syn-mar-v1', '2027-01-01', null, null"
c $A "pre-migration UUID, different room" "'$PRE', 2006, 'syn-mar-v1', null, null, null"
c $A "pre-migration UUID, different case version" "'$PRE', 2005, 'syn-mar-v9', null, null, null"
c $A2 "pre-migration UUID, other test_user" "'$PRE', 2005, 'syn-mar-v1', null, null, null"
c $A "student B's formal assignment UUID" "'a5000000-0000-4000-8000-0000000000b1', 2005, 'syn-mar-v1', null, null, null"
echo "rows for $NEWID: $(psql -d $db -qtAX -c "select count(*) from student_room_assignments where id='$NEWID'")"
