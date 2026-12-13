#!/usr/bin/env bash
# SQL mutation checks against the disposable vit-db ONLY. Each mutation must make api-checks fail; migration re-applied after each.
set -uo pipefail
R=$1; MIG=$R/supabase/migrations/20261213040000_emr_vitals_flowsheet.sql
run_checks() { bash $R/supabase/preview/vitals-flowsheet/reset.sh >/dev/null 2>&1; ACCOUNTS=~/p87vit-backend/accounts.json LIB=~/p87vit-backend/lib BASE=http://127.0.0.1:55723 ANON=$(cat ~/p87vit-backend/anon.key) node $R/supabase/preview/vitals-flowsheet/api-checks.mjs 2>&1 | grep -c '^FAIL'; }
mut() { # name, python-replace old, new
  python3 -I -c 'import sys;s=open(sys.argv[1]).read();o=sys.argv[2];assert o in s,"no match";sys.stdout.write(s.replace(o,sys.argv[3],1))' "$MIG" "$2" "$3" > ${TMPDIR:-/tmp}/vit-mut-mig.sql || { echo "$1 NOT-APPLIED"; return; }
  docker exec -i vit-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < ${TMPDIR:-/tmp}/vit-mut-mig.sql >/dev/null 2>&1 || { echo "$1 APPLY-FAILED"; return; }
  [ -n "${4:-}" ] && docker exec vit-db psql -q -U postgres -c "$4" >/dev/null 2>&1
  f=$(run_checks); [ "$f" -gt 0 ] && echo "$1 KILLED ($f fails)" || echo "$1 SURVIVED"
  bash $R/supabase/preview/vitals-flowsheet/reset.sh >/dev/null 2>&1
  docker exec -i vit-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$MIG" >/dev/null 2>&1 || echo "RESTORE FAILED after $1"
}
bash $R/supabase/preview/vitals-flowsheet/reset.sh >/dev/null 2>&1; docker exec -i vit-db psql -q -v ON_ERROR_STOP=1 -U postgres -1 < "$MIG" >/dev/null 2>&1 || echo "INITIAL RESTORE FAILED"
mut no-super-admin-check "if not public.emr_vitals_flowsheet_is_super_admin() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where id = p_room_id)" "if not exists (select 1 from public.rooms where id = p_room_id)"
mut no-cas-version-only "if orig.version <> coalesce(p_base_version, -1)
     or exists" "if exists"
mut no-cas-at-all "if orig.version <> coalesce(p_base_version, -1)
     or exists" "if false and exists" "drop index if exists public.vital_signs_correction_head_uidx"
mut not-prospective "nxt.corrects_vital_id := orig.id;
  nxt.effective_from := clock_timestamp();" "nxt.corrects_vital_id := orig.id;
  nxt.effective_from := null;"
mut not-exact-room "nxt.flowsheet_exact_room := true;" "nxt.flowsheet_exact_room := false;"
# chart isolation + attempt cutoff guards (2026-12-13 isolation fix)
mut add-no-patient-room-check "patient_not_found' using errcode = 'P0002'; end if;
  if not public.emr_vitals_flowsheet_patient_in_room(p_patient_id, p_room_id) then" "patient_not_found' using errcode = 'P0002'; end if;
  if false then"
mut correct-no-patient-room-check "if not public.emr_vitals_flowsheet_patient_in_room(p_patient_id, p_room_id) then" "if false then"
mut correct-no-row-in-chart-check "if not public.emr_vitals_flowsheet_row_in_chart(orig, p_patient_id, p_room_id) then" "if false then"
mut read-no-cutoff "and (v.effective_from is null or (att.case_started_at is not null and v.effective_from <= att.case_started_at))" "and true"
mut read-null-start-uses-now "(att.case_started_at is not null and v.effective_from <= att.case_started_at)" "(v.effective_from <= coalesce(att.case_started_at, now()))"
mut read-no-ownership-check "if not found or (att.student_id is distinct from auth.uid() and not is_sa) then" "if not found then"
mut read-no-attempt-room-check "if p_room_id is not null and p_room_id is distinct from att.room_id then" "if false then"
mut no-restrictive-rls "using (effective_from is null or (select public.emr_vitals_flowsheet_is_super_admin()))" "using (true)"
echo "restored: $(run_checks) fails after restore"
