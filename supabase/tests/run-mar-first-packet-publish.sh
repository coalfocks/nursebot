#!/bin/bash
# First manual MAR packet from saved history (20261210010000) on a THROWAWAY
# Postgres 15 (production is 15.8). Never point this at the shared project.
#   docker run -d --name mfp-scratch-pg --tmpfs /var/lib/postgresql/data \
#     -e POSTGRES_HOST_AUTH_METHOD=trust -p 127.0.0.1:55441:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55441 PGUSER=postgres supabase/tests/run-mar-first-packet-publish.sh
#   docker rm -f mfp-scratch-pg
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists mfp_scratch" -c "create database mfp_scratch" >/dev/null
export PGDATABASE=mfp_scratch
run() { psql -qtA -v ON_ERROR_STOP=1 -f "$1"; }
q() { psql -qtA -v ON_ERROR_STOP=1 -c "$1"; }
MIG=supabase/migrations/20261210010000_manual_mar_publish_from_saved_history.sql
RB=supabase/rollbacks/20261210010000_manual_mar_publish_from_saved_history.rollback.sql
SCRIPT=supabase/scripts/20261210_room_101_first_mar_packet.sql
DOWN=supabase/scripts/20261210_room_101_first_mar_packet.down.sql
for_room() { # $1 room id, $2 patient uuid, $3 actor literal (or null)
  sed -e "s#119 /\* ROOM_ID \*/#$1 /* ROOM_ID */#" -e "s#'cca8db99-5fff-495a-835a-3d06df56e032' /\* PATIENT_ID \*/#'$2' /* PATIENT_ID */#" \
      -e "s#null /\* ACTOR_ID \*/#$3 /* ACTOR_ID */#" -e "s#6d3f1c2a-0119-4101-9a00-000000000119#6d3f1c2a-0119-4101-9a00-00000000$1#" "$4"
}

run supabase/tests/fixtures/learning-library-practice-schema.sql
run supabase/tests/fixtures/mar-first-packet-schema.sql
run supabase/migrations/20261209200000_learning_library_student_practice.sql
run supabase/migrations/20261209230000_learning_library_practice_card.sql
run supabase/tests/mar-first-packet-publish.pre.sql
sed "s#null /\* ROOM_101_ID \*/#9119 /* ROOM_101_ID */#" supabase/scripts/20261209_enable_learning_library_practice_card_room_101.sql | psql -qtA -v ON_ERROR_STOP=1 2>&1 | grep -v "no published manual MAR packet yet" || true
q "select 1 from public.learning_library_practice_card where room_id = 9119 and enabled" | grep -q 1
run supabase/tests/mar-first-packet-publish.repro.sql
# The fallback data script must refuse cleanly while the function does not exist yet.
if for_room 9128 00000000-0000-0000-0000-000000009128 "'00000000-0000-0000-0000-0000000000a1'" "$SCRIPT" | psql -qtA -v ON_ERROR_STOP=1 >/dev/null 2>&1; then echo "FAIL: script ran before migration" >&2; exit 1; fi
echo "data script refuses before the migration: ok"

run "$MIG"
run "$MIG"   # create or replace: re-apply is harmless
run supabase/tests/mar-first-packet-publish.integration.sql

# Real concurrency: two sessions publish room 9129 at once with different request IDs.
q "select 1" >/dev/null
( psql -qtA -v ON_ERROR_STOP=1 -c "begin" -c "select mfp_test.act_as('00000000-0000-0000-0000-0000000000a1')" \
    -c "select public.publish_manual_mar_packet_from_history('70000000-0000-0000-0000-00000000000a', 9129, 1, null)->>'reused'" \
    -c "select pg_sleep(2)" -c "commit" > /tmp/mfp-conc-a.out ) &
sleep 0.7
psql -qtA -v ON_ERROR_STOP=1 -c "select mfp_test.act_as('00000000-0000-0000-0000-0000000000a2')" \
  -c "select public.publish_manual_mar_packet_from_history('70000000-0000-0000-0000-00000000000b', 9129, 1, null)->>'reused'" > /tmp/mfp-conc-b.out
wait
grep -qx false /tmp/mfp-conc-a.out && grep -qx true /tmp/mfp-conc-b.out || { echo "FAIL: concurrency A=$(cat /tmp/mfp-conc-a.out) B=$(cat /tmp/mfp-conc-b.out)" >&2; exit 1; }
[ "$(q "select mfp_test.counts(9129)")" = "packets=1 audit=1 versions=1" ] || { echo "FAIL: concurrency rows $(q "select mfp_test.counts(9129)")" >&2; exit 1; }
rm -f /tmp/mfp-conc-a.out /tmp/mfp-conc-b.out
echo "concurrent first publishes serialize: one packet, one audit row, second call reused: ok"

# Fallback data script (room/patient substituted): unset actor refused, then twice (idempotent), then guarded undo.
out=$(psql -qtA -v ON_ERROR_STOP=1 -f <(for_room 9128 00000000-0000-0000-0000-000000009128 null "$SCRIPT") 2>&1 || true)
grep -q "ACTOR_ID parameter is not set" <<<"$out" || { echo "FAIL: unset actor: $out" >&2; exit 1; }
out=$(psql -qtA -v ON_ERROR_STOP=1 -f <(for_room 9128 00000000-0000-0000-0000-000000009128 "'00000000-0000-0000-0000-0000000000b1'" "$SCRIPT") 2>&1 || true)
grep -q "expected super_admin or school_admin" <<<"$out" || { echo "FAIL: student actor: $out" >&2; exit 1; }
out=$(psql -qtA -v ON_ERROR_STOP=1 -f <(for_room 9125 00000000-0000-0000-0000-000000009125 "'00000000-0000-0000-0000-0000000000a1'" "$SCRIPT") 2>&1 || true)
grep -q "expected 101" <<<"$out" || { echo "FAIL: non-101 room: $out" >&2; exit 1; }
[ "$(q "select mfp_test.counts(9128)")" = "packets=0 audit=0 versions=0" ] || { echo "FAIL: refused script wrote rows" >&2; exit 1; }
for i in 1 2; do for_room 9128 00000000-0000-0000-0000-000000009128 "'00000000-0000-0000-0000-0000000000a1'" "$SCRIPT" | psql -qtA -v ON_ERROR_STOP=1 2>&1 | grep -q "first MAR packet" ; done
[ "$(q "select mfp_test.counts(9128)")" = "packets=1 audit=1 versions=1" ] || { echo "FAIL: script rows $(q "select mfp_test.counts(9128)")" >&2; exit 1; }
[ "$(q "select actor_id from public.manual_mar_packet_audit where room_id = 9128")" = "00000000-0000-0000-0000-0000000000a1" ] || { echo "FAIL: script audit actor" >&2; exit 1; }
echo "data script: refusals write nothing, publishes once, rerun is a no-op: ok"
h_before=$(q "select mfp_test.history_digest(9128)")
for i in 1 2; do for_room 9128 00000000-0000-0000-0000-000000009128 null "$DOWN" | psql -qtA -v ON_ERROR_STOP=1 >/dev/null 2>&1; done
[ "$(q "select mfp_test.counts(9128)")" = "packets=0 audit=0 versions=0" ] && [ "$(q "select mfp_test.history_digest(9128)")" = "$h_before" ] || { echo "FAIL: undo" >&2; exit 1; }
out=$(psql -qtA -v ON_ERROR_STOP=1 -f <(for_room 9119 00000000-0000-0000-0000-000000009119 null "$DOWN") 2>&1 || true)
grep -q "refusing" <<<"$out" || { echo "FAIL: undo on edited/used packet: $out" >&2; exit 1; }
[ "$(q "select mfp_test.counts(9119)")" = "packets=1 audit=2 versions=1" ] || { echo "FAIL: refused undo wrote" >&2; exit 1; }
echo "data undo: removes only an unused r1 packet (history kept), refuses edited/used packets: ok"

# Final: rooms outside the test set are still byte-identical.
q "do \$\$ begin if mfp_test.rows_digest_except(array[9119, 9128, 9129]) <> (select rows_except_rooms from mfp_test.before) then raise exception 'other rooms changed'; end if; end \$\$;"
echo "other rooms unchanged at end: ok"

# Schema rollback (twice: idempotent): function gone, data kept, every other object identical.
rows=$(q "select md5(string_agg(to_jsonb(p)::text, '|' order by id)) from public.manual_mar_packets p")
run "$RB"; run "$RB"
q "do \$\$ begin
  if to_regprocedure('public.publish_manual_mar_packet_from_history(uuid,integer,integer,text)') is not null then raise exception 'rollback incomplete'; end if;
  if mfp_test.schema_digest() <> (select schema_digest from mfp_test.before) then raise exception 'rollback changed other objects'; end if;
  if (select md5(string_agg(to_jsonb(p)::text, '|' order by id)) from public.manual_mar_packets p) <> '$rows' then raise exception 'rollback changed packets'; end if;
end \$\$;"
echo "rollback (twice) removes only the function, keeps data: ok"
psql -qtA -d postgres -c "drop database mfp_scratch" >/dev/null
echo "ALL PASSED"
