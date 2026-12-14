#!/usr/bin/env bash
# ISOLATED p90hdr PREVIEW ONLY. Reverts ONE applied backfill run on hdr-db from its receipt rows: restores the previous
# value only where the chart still holds the value the run wrote (later human edits are kept and reported).
# Usage: RUN_ID=cs-...-apply bash rollback-code-status.sh
set -euo pipefail
: "${RUN_ID:?RUN_ID required}"
docker exec -i hdr-db psql -U postgres -v ON_ERROR_STOP=1 -v run_id="$RUN_ID" -P pager=off <<'SQL'
begin;
with reverted as (
  update public.patients p set code_status = r.before_code_status
  from preview_backfill.code_status_receipts r
  where r.run_id = :'run_id' and r.mode = 'apply' and r.action = 'set_full_code' and r.patient_id = p.id and p.code_status = r.after_code_status
  returning p.id
)
select count(*) as reverted from reverted;
select r.rooms, r.patient_id, p.code_status as kept_current_value from preview_backfill.code_status_receipts r join public.patients p on p.id = r.patient_id
where r.run_id = :'run_id' and r.action = 'set_full_code' and p.code_status is distinct from r.before_code_status;
commit;
SQL
