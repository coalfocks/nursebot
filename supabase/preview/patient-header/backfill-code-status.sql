-- ISOLATED p90hdr PREVIEW ONLY. Body of the code-status backfill; run through backfill-code-status.sh, which prepends
-- `create temp table plan as <code-status-plan.sql>` and appends COMMIT (apply) or ROLLBACK (dry-run).
-- Rules (same as src/features/emr/lib/codeStatus.ts):
--   * only LINKED charts with a blank/absent code_status AND no explicit conflicting language get 'Full Code';
--   * present statuses are never changed (including 'present_disagrees_with_text': reported only);
--   * missing + conflict ('flag_conflict') is never defaulted: listed for a human.
-- psql variables: run_id, mode.
\set ON_ERROR_STOP 1
create schema if not exists preview_backfill;
create table if not exists preview_backfill.code_status_receipts (
  run_id text not null, mode text not null, patient_id uuid not null, rooms text, classification text not null,
  action text not null, before_code_status text, after_code_status text, evidence jsonb, recorded_at timestamptz not null default now(),
  primary key (run_id, patient_id)
);
insert into preview_backfill.code_status_receipts (run_id, mode, patient_id, rooms, classification, action, before_code_status, after_code_status, evidence)
select :'run_id', :'mode', patient_id, rooms, classification, action, current_code_status,
       case when action = 'set_full_code' then 'Full Code' else current_code_status end, evidence
from plan;
-- The only write: guarded so a status set since the plan was computed is never overwritten.
with updated as (
  update public.patients p set code_status = 'Full Code'
  from plan
  where plan.patient_id = p.id and plan.action = 'set_full_code' and nullif(btrim(coalesce(p.code_status, '')), '') is null
  returning p.id
)
select count(*) as rows_updated from updated \gset
select count(*) as rows_planned from plan where action = 'set_full_code' \gset
select (:rows_updated = :rows_planned) as counts_match \gset
\if :counts_match
\else
  \echo 'ABORT: rows_updated <> rows_planned'
  rollback;
  \quit 4
\endif
\echo '== RECEIPT' :run_id '(' :mode ') rows_planned=' :rows_planned ' rows_updated=' :rows_updated
select classification, action, count(*) as charts from plan group by 1, 2 order by 1, 2;
\echo '== set to Full Code'
select rooms, patient_id, coalesce(current_code_status, '<null>') as before from plan where action = 'set_full_code' order by rooms;
\echo '== CONFLICTS (untouched, for human review)'
select rooms, patient_id, coalesce(current_code_status, '<null>') as stored, classification,
       (select string_agg(e->>'kind' || ': ' || (e->>'excerpt'), ' | ') from jsonb_array_elements(evidence) e where e->>'kind' <> 'full_code') as evidence
from plan where classification in ('missing_conflict', 'present_disagrees_with_text') order by rooms;
\echo '== after (in-transaction)'
select r.room_number, coalesce(p.code_status, '<null>') as code_status
from public.rooms r join public.patients p on p.id = r.patient_id where p.deleted_at is null order by 1;
