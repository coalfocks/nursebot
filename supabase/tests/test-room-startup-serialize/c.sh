. "$(dirname "$0")/env.sh"; db=$1; A2=a0000000-0000-4000-8000-0000000000a2
psql -d $db -qtAX -c "create temp table _p as select * from profiles where id='$A'; update _p set id='$A2', email=email||'.2'; insert into profiles select * from _p on conflict do nothing" >/dev/null 2>&1
X=a7500000-0000-4000-8000-00000000$2
printf "set lock_timeout='15s'; begin; set local role authenticated; select set_config('request.jwt.claims', '{\"sub\":\"$A\",\"role\":\"authenticated\"}', true) \\\\g /dev/null\n%s \\\\g /dev/null\nselect pg_sleep(3); commit;\n" "$(start x ${X}01)" | psql -d $db -qtAX >/dev/null 2>&1 & hp=$!
sleep 0.5
t() { local s=$(date +%s.%N) out; out=$(callas $db $1 "select $FN('$2', $3, 'syn-mar-v1', '2026-12-13T00:00:00Z', '2026-12-13T00:00:00Z', null)->>'replayed'"); printf "%s %.2fs" "$out" $(echo "$(date +%s.%N) - $s" | bc); }
echo "c[$db] same learner+room, other UUID: $(t $A ${X}02 2005) | same learner, other room: $(t $A ${X}03 2006) | other test_user, same room: $(t $A2 ${X}04 2005) | same UUID as holder (expected to wait): $(t $A ${X}01 2005)"
wait $hp
