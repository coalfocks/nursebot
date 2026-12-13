#!/usr/bin/env bash
# ISOLATED p88notes PREVIEW ONLY. SQL mutation checks against the disposable notes-db: each mutation breaks one server guard
# in the migration, api-checks.mjs must then FAIL (KILLED). The real migration is re-applied (and data reset) after each.
# usage: bash sql-mutation-checks.sh   (stack must be up; prints one line per mutation + first failing checks)
set -uo pipefail
D=$(cd "$(dirname "$0")" && pwd); R=$(cd "$D/../../.." && pwd); MIG=$R/supabase/migrations/20261213180000_emr_opening_notes.sql
B=${B:-$HOME/p88notes-backend}; T=${TMPDIR:-/tmp}/p88notes-mut; mkdir -p "$T"
q() { docker exec -i notes-db psql -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
restore() { q -1 < "$MIG" > /dev/null 2>&1 || echo "RESTORE FAILED"; q -c "notify pgrst, 'reload schema'" > /dev/null; }
run_checks() {
  BARE=1 bash "$D/reset.sh" > /dev/null 2>&1
  ACCOUNTS=$B/accounts.json BASE=http://127.0.0.1:55743 ANON=$(cat "$B/anon.key") OUT=$T/out.json node "$D/api-checks.mjs" > "$T/log" 2>&1
  python3 -I -c 'import json,sys;r=json.load(open(sys.argv[1]));f=[x for x in r if not x["pass"]];print(len(f), "|", "; ".join("[%s] %s"%(x["group"],x["name"]) for x in f[:2]))' "$T/out.json" 2>/dev/null || echo "99 | api-checks crashed"
}
mut() { # name, old, new, [extra sql]
  python3 -I -c 'import sys;s=open(sys.argv[1]).read();o=sys.argv[2];assert o in s,"no match";sys.stdout.write(s.replace(o,sys.argv[3],1))' "$MIG" "$2" "$3" > "$T/mig.sql" || { echo "$1 NO-MATCH"; return; }
  q -1 < "$T/mig.sql" > /dev/null 2>&1 || { echo "$1 APPLY-FAILED"; restore; return; }
  [ -n "${4:-}" ] && q -c "$4" > /dev/null 2>&1
  q -c "notify pgrst, 'reload schema'" > /dev/null; sleep 0.5
  out=$(run_checks); n=${out%% |*}
  if [ "$n" -gt 0 ]; then echo "$1 KILLED ($out)"; else echo "$1 SURVIVED"; fi
  restore
}
restore
base=$(run_checks); echo "baseline (real migration): ${base%% |*} failing"
SA="if not public.emr_opening_notes_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;"
mut get-no-super-admin "$SA
  perform public.emr_opening_notes_check_scope(p_school_id, p_room_id, p_patient_id);
  select * into s" "perform public.emr_opening_notes_check_scope(p_school_id, p_room_id, p_patient_id);
  select * into s"
mut save-no-super-admin "$SA
  if p_request_id is null" "if p_request_id is null"
mut attempt-read-not-own "or a.student_id is distinct from auth.uid() or a.school_id" "or a.school_id"
mut attempt-read-any-role "or p.role not in ('student', 'test_user')" ""
mut attempt-read-anon-granted "grant execute on function public.emr_opening_notes_for_attempt(uuid) to authenticated;" "grant execute on function public.emr_opening_notes_for_attempt(uuid) to authenticated, anon;"
mut scope-no-patient-room-check "if public.emr_opening_notes_room_patient(p_room_id) is distinct from p_patient_id then" "if false then"
mut scope-no-school-room-check "or not (r.school_id = p_school_id or p_school_id = any (coalesce(r.available_school_ids, '{}'::uuid[]))) then" "then"
mut save-no-cas "if s.version <> p_base_version then raise exception 'version_conflict' using errcode = 'PT409'; end if;" ""
mut save-no-idempotent-replay "if rev.set_id is not null then" "if false then"
mut save-key-reuse-not-checked "or rev.saved_by is distinct from auth.uid() or rev.entries_sha256 <> sha or rev.base_version <> p_base_version then" "then"
mut validate-planonly-not-boolean "if jsonb_typeof(v_plan) is distinct from 'boolean' then" "if false then"
mut validate-opening-anywhere "if i <> 0 or v_disc <> 'Nursing' then" "if false then"
mut freeze-recapture-on-every-update "if new.case_started_at is not null and (tg_op = 'INSERT' or old.case_started_at is null) and new.room_id is not null then" "if new.case_started_at is not null and new.room_id is not null then" "drop trigger emr_opening_note_attempts_frozen on public.emr_opening_note_attempts; delete from public.emr_opening_note_attempts"
mut freeze-live-set-overwrites "on conflict (assignment_id) do nothing;" "on conflict (assignment_id) do update set entries = excluded.entries, set_version = excluded.set_version, entries_sha256 = excluded.entries_sha256;" "drop trigger emr_opening_note_attempts_frozen on public.emr_opening_note_attempts"
mut freeze-ignores-stage "where school_id = new.school_id and room_id = new.room_id and patient_id = pid;" "where school_id = new.school_id and patient_id = pid order by updated_at desc limit 1;"
mut freeze-ignores-school "where school_id = new.school_id and room_id = new.room_id and patient_id = pid;" "where room_id = new.room_id and patient_id = pid order by updated_at desc limit 1;"
mut no-frozen-guard "before update on public.emr_opening_note_attempts" "before delete on public.emr_opening_note_attempts"
mut tables-readable "revoke all on public.emr_opening_note_sets from public, anon, authenticated;" "grant select on public.emr_opening_note_sets to anon, authenticated;" "alter table public.emr_opening_note_sets disable row level security"
restore; BARE=1 bash "$D/reset.sh" > /dev/null 2>&1; echo "restored real migration"
