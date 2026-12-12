#!/bin/bash
# Feedback prompt revisions (20261211170000) on a THROWAWAY Postgres 15. Never point at the shared project.
#   docker run -d --name fp-scratch-pg --tmpfs /var/lib/postgresql/data -e POSTGRES_HOST_AUTH_METHOD=trust \
#     -p 127.0.0.1:55461:5432 postgres:15.3-alpine
#   PGHOST=127.0.0.1 PGPORT=55461 PGUSER=postgres supabase/tests/run-feedback-prompts.sh
set -euo pipefail
case "${PGHOST:-}" in 127.0.0.1|localhost|/tmp*) ;; *) echo "refusing: PGHOST must be a local scratch server" >&2; exit 1;; esac
cd "$(dirname "$0")/../.."
psql -qtA -d postgres -c "drop database if exists fp_scratch" -c "create database fp_scratch" >/dev/null
export PGDATABASE=fp_scratch
MIG=supabase/migrations/20261211170000_feedback_prompt_revisions.sql
RB=supabase/rollbacks/20261211170000_feedback_prompt_revisions.rollback.sql
run() { psql -qtA -v ON_ERROR_STOP=1 -f "$1"; }
q() { psql -qtA -v ON_ERROR_STOP=1 -c "$1"; }
aeq() { [ "$(as authenticated "$SA" "$1")" = "$2" ] || { echo "FAIL (super admin): $1 => $(as authenticated "$SA" "$1") (wanted $2)" >&2; exit 1; }; }
eq() { [ "$(q "$1")" = "$2" ] || { echo "FAIL: $1 => $(q "$1") (wanted $2)" >&2; exit 1; }; }
SA=00000000-0000-0000-0000-0000000000a1; SCH=00000000-0000-0000-0000-0000000000a2; STU=00000000-0000-0000-0000-0000000000b1; TST=00000000-0000-0000-0000-0000000000c1
# as ROLE SUB SQL -> output (one session: set role, set sub, run)
as() { psql -qtA -v ON_ERROR_STOP=1 -c "set role $1" -c "select set_config('request.jwt.claim.sub','$2',false)" -c "select set_config('request.jwt.claim.role','$1',false)" -c "$3" 2>&1 | tail -n +3; }
expect_err() { local out; out=$(as "$1" "$2" "$3" || true); grep -q "$4" <<<"$out" || { echo "FAIL [$1/$2] $3 -> expected '$4', got: $out" >&2; exit 1; }; }
good() { local out; out=$(as "$1" "$2" "$3"); grep -q "ERROR" <<<"$out" && { echo "FAIL [$1/$2] $3 -> $out" >&2; exit 1; }; echo "$out"; }

run supabase/tests/fixtures/learning-library-practice-schema.sql
q "alter table public.profiles add column full_name text" >/dev/null
q "insert into public.profiles(id, role, school_id, full_name) values ('$SA','super_admin',null,'Connor Super'),('$SCH','school_admin','14122901-c0f8-4b4e-adc7-6d385f3bba76','Pat SchoolAdmin'),('$STU','student','14122901-c0f8-4b4e-adc7-6d385f3bba76','Sam Student'),('$TST','test_user','14122901-c0f8-4b4e-adc7-6d385f3bba76','Tess Tester')" >/dev/null
if psql -qtA -v ON_ERROR_STOP=1 -f supabase/scripts/20261211_seed_feedback_prompts_from_live.sql >/dev/null 2>&1; then echo "FAIL: seed ran before migration" >&2; exit 1; fi
echo "seed script refuses before the migration: ok"
run "$MIG"; run "$MIG" 2>/dev/null   # re-apply is harmless

# Seed with the real data script (refuses before the migration exists, idempotent, hash-verified).
SEED=supabase/scripts/20261211_seed_feedback_prompts_from_live.sql
SEEDDOWN=supabase/scripts/20261211_seed_feedback_prompts_from_live.down.sql
run "$SEED"; run "$SEED"
eq "select count(*) from public.feedback_prompt_revisions" 4
eq "select count(*) from public.feedback_prompt_revisions where revision = 1 and created_by is null and content_hash = encode(sha256(convert_to(body,'UTF8')),'hex')" 4
eq "select length(body) from public.feedback_prompt_revisions where prompt_key='shared_evaluation'" "$(deno eval 'const m = await import(new URL("supabase/functions/_shared/feedback-prompt-defaults.ts", `file://${Deno.cwd()}/`).href); console.log(m.FEEDBACK_PROMPT_DEFAULTS.shared_evaluation.length)')"
echo "seed script: 4 revisions, hash-verified, idempotent, length equals the code text: ok"

# --- Access control on every client RPC -------------------------------------------------
CALLS=("select public.get_feedback_prompts()" "select public.list_feedback_prompt_revisions('communication')" "select public.get_feedback_prompt_revision('communication',1)" "select public.save_feedback_prompt(gen_random_uuid(),'communication',1,'x communication_breakdown focused_information_gathering closed_loop_team_communication efficiency_deduction','n')")
for call in "${CALLS[@]}"; do
  expect_err anon "" "$call" "permission denied"
  expect_err authenticated "" "$call" "FEEDBACK_PROMPTS_AUTH_REQUIRED"
  for who in "$SCH" "$STU" "$TST"; do expect_err authenticated "$who" "$call" "FEEDBACK_PROMPTS_SUPER_ADMIN_REQUIRED"; done
  case "$call" in *save_feedback_prompt*) ;; *) good authenticated "$SA" "$call" >/dev/null ;; esac
done
echo "every RPC: anon denied, no-session refused, school admin / student / test user refused, super admin allowed: ok"
# Unknown user id with a forged sub is not a super admin
expect_err authenticated 99999999-9999-9999-9999-999999999999 "select public.get_feedback_prompts()" "FEEDBACK_PROMPTS_SUPER_ADMIN_REQUIRED"
# Direct table access and the service-only RPC
for r in anon authenticated; do expect_err $r "$SA" "select * from public.feedback_prompt_revisions" "permission denied"; expect_err $r "$SA" "insert into public.feedback_prompt_revisions(prompt_key,revision,body,content_hash) values ('communication',9,'x','x')" "permission denied"; done
expect_err authenticated "$SA" "select public.get_active_feedback_prompts()" "permission denied"
eq "select count(*) from (select 1) s where (select count(*) from public.feedback_prompt_revisions) = 4" 1
[ "$(as service_role "" "select jsonb_object_keys(public.get_active_feedback_prompts())" | sort | paste -sd,)" = "communication,medical_decision_making,shared_evaluation,written_feedback" ] || { echo "FAIL service role read" >&2; exit 1; }
echo "table has no client access; get_active_feedback_prompts is service-role only: ok"

# --- Reads -------------------------------------------------------------------------------
aeq "select jsonb_array_length(public.get_feedback_prompts())" 4
out=$(as authenticated "$SA" "select string_agg((e->>'key')||':'||(e->>'revision'), ',' order by ord) from jsonb_array_elements(public.get_feedback_prompts()) with ordinality t(e, ord)")
[ "$out" = "shared_evaluation:1,communication:1,medical_decision_making:1,written_feedback:1" ] || { echo "FAIL get order: $out" >&2; exit 1; }

# --- Save --------------------------------------------------------------------------------
COMM='NEW communication_breakdown focused_information_gathering closed_loop_team_communication efficiency_deduction'
R1=10000000-0000-0000-0000-000000000001
out=$(as authenticated "$SA" "select public.save_feedback_prompt('$R1','communication',1,'$COMM','tighten closed loop')")
grep -q '"revision": 2' <<<"$out" && grep -q '"reused": false' <<<"$out" || { echo "FAIL save: $out" >&2; exit 1; }
eq "select revision||':'||created_by||':'||coalesce(note,'') from public.feedback_prompt_revisions where prompt_key='communication' and revision=2" "2:$SA:tighten closed loop"
eq "select content_hash = encode(sha256(convert_to(body,'UTF8')),'hex') from public.feedback_prompt_revisions where prompt_key='communication' and revision=2" t
[ "$(as service_role "" "select public.get_active_feedback_prompts()->'communication'->>'revision'")" = "2" ] || { echo "FAIL service role sees revision 2" >&2; exit 1; }
[ "$(as service_role "" "select public.get_active_feedback_prompts()->'communication'->>'body'")" = "$COMM" ] || { echo "FAIL service role sees new body" >&2; exit 1; }
[ "$(as service_role "" "select public.get_active_feedback_prompts()->'written_feedback'->>'revision'")" = "1" ] || { echo "FAIL other keys changed" >&2; exit 1; }
# retry with the same request id is a no-op; with a different body it is refused
out=$(as authenticated "$SA" "select public.save_feedback_prompt('$R1','communication',1,'$COMM','again')"); grep -q '"reused": true' <<<"$out" || { echo "FAIL idempotent: $out" >&2; exit 1; }
expect_err authenticated "$SA" "select public.save_feedback_prompt('$R1','communication',1,'$COMM changed','x')" FEEDBACK_PROMPT_RETRY_PAYLOAD_MISMATCH
eq "select count(*) from public.feedback_prompt_revisions where prompt_key='communication'" 2
# validation
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'communication',1,'$COMM','x')" FEEDBACK_PROMPT_REVISION_CONFLICT
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'communication',2,'$COMM','x')" FEEDBACK_PROMPT_UNCHANGED
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'communication',2,'   ','x')" FEEDBACK_PROMPT_EMPTY
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'communication',2,repeat('a',60001),'x')" FEEDBACK_PROMPT_TOO_LONG
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'nope',0,'x','x')" FEEDBACK_PROMPT_UNKNOWN_KEY
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'communication',2,'no fields here','x')" "FEEDBACK_PROMPT_MISSING_REQUIRED_FIELD: communication_breakdown"
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'medical_decision_making',1,'clinical_reasoning_breakdown orders_monitoring_quality clinical_reasoning_documentation safety_deduction','x')" "FEEDBACK_PROMPT_MISSING_REQUIRED_FIELD: safety_result"
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'written_feedback',1,'strengths improvements evidence_event_ids','x')" "FEEDBACK_PROMPT_MISSING_REQUIRED_FIELD: insufficient_evidence"
expect_err authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'communication',2,'$COMM',repeat('n',501))" FEEDBACK_PROMPT_NOTE_TOO_LONG
good authenticated "$SA" "select public.save_feedback_prompt(gen_random_uuid(),'shared_evaluation',1,'any non-empty shared text',null)" >/dev/null   # no required fields for the shared text
eq "select count(*) from public.feedback_prompt_revisions" 6
echo "save: revision, hash, author, note, idempotent retry, conflict, unchanged, empty, too long, unknown key, missing required fields: ok"

# Real concurrency: two super admins save the same expected revision at once; exactly one wins.
( psql -qtA -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$SA',false)" -c "begin" \
    -c "select public.save_feedback_prompt('20000000-0000-0000-0000-00000000000a','written_feedback',1,'A strengths improvements evidence_event_ids insufficient_evidence','a')->>'revision'" \
    -c "select pg_sleep(2)" -c "commit" > /tmp/fp-a.out 2>&1 ) &
sleep 0.7
psql -qtA -c "set role authenticated" -c "select set_config('request.jwt.claim.sub','$SA',false)" \
  -c "select public.save_feedback_prompt('20000000-0000-0000-0000-00000000000b','written_feedback',1,'B strengths improvements evidence_event_ids insufficient_evidence','b')->>'revision'" > /tmp/fp-b.out 2>&1 || true
wait
{ grep -q "^2$" /tmp/fp-a.out && grep -q "FEEDBACK_PROMPT_REVISION_CONFLICT" /tmp/fp-b.out; } || { echo "FAIL concurrency: A=$(cat /tmp/fp-a.out) B=$(cat /tmp/fp-b.out)" >&2; exit 1; }
rm -f /tmp/fp-a.out /tmp/fp-b.out
eq "select count(*) from public.feedback_prompt_revisions where prompt_key='written_feedback'" 2
echo "two simultaneous saves of the same revision: one wins, one gets a conflict: ok"

# --- History -----------------------------------------------------------------------------
aeq "select jsonb_array_length(public.list_feedback_prompt_revisions('communication'))" 2
out=$(as authenticated "$SA" "select public.get_feedback_prompt_revision('communication',1)->>'body'")
[ "$out" = "$(q "select body from public.feedback_prompt_revisions where prompt_key='communication' and revision=1")" ] || { echo "FAIL get revision" >&2; exit 1; }
expect_err authenticated "$SA" "select public.get_feedback_prompt_revision('communication',99)" FEEDBACK_PROMPT_REVISION_NOT_FOUND
echo "history list and revision read: ok"

# --- Append-only -------------------------------------------------------------------------
for stmt in "update public.feedback_prompt_revisions set body='x' where revision=1" "delete from public.feedback_prompt_revisions" "truncate public.feedback_prompt_revisions"; do
  out=$(psql -qtA -c "$stmt" 2>&1 || true); grep -q FEEDBACK_PROMPT_REVISIONS_APPEND_ONLY <<<"$out" || { echo "FAIL append-only: $stmt -> $out" >&2; exit 1; }
done
eq "select count(*) from public.feedback_prompt_revisions" 7
echo "append-only (update/delete/truncate refused even for the owner): ok"

# --- Seed undo removes only untouched seed revisions ---------------------------------------------
run "$SEEDDOWN"; run "$SEEDDOWN"
eq "select count(*) from public.feedback_prompt_revisions where prompt_key='medical_decision_making'" 0
eq "select count(*) from public.feedback_prompt_revisions where prompt_key in ('shared_evaluation','communication','written_feedback')" 6
out=$(psql -qtA -c "delete from public.feedback_prompt_revisions" 2>&1 || true); grep -q FEEDBACK_PROMPT_REVISIONS_APPEND_ONLY <<<"$out" || { echo "FAIL: guard trigger not re-enabled" >&2; exit 1; }
echo "seed undo: removes only the untouched seed revision, keeps edited keys, guard trigger re-enabled: ok"

# --- Rollback (twice) ----------------------------------------------------------------------
run "$RB"; run "$RB" 2>/dev/null
eq "select to_regclass('public.feedback_prompt_revisions') is null" t
eq "select count(*) from pg_proc where proname in ('get_feedback_prompts','save_feedback_prompt','get_active_feedback_prompts','list_feedback_prompt_revisions','get_feedback_prompt_revision','feedback_prompts_require_super_admin','feedback_prompt_required_tokens','feedback_prompt_revisions_append_only')" 0
run "$MIG"   # re-apply after rollback is clean
psql -qtA -d postgres -c "drop database fp_scratch" >/dev/null
echo "rollback (twice) removes everything; re-apply is clean: ok"
echo "ALL PASSED"
