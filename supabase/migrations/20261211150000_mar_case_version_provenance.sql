-- MAR case version vs. grading provenance on student_room_assignments.
--
-- student_room_assignments.case_key_version is the immutable manual-MAR case
-- version: the snapshot trigger, get_manual_mar_packet and the test-user
-- retry path all compare it to manual_mar_assignment_snapshots.case_version.
-- generate-feedback also wrote the grading case-key version ('case-key-v2')
-- into the same column after every graded attempt, so the learner MAR read
-- raised MANUAL_MAR_ASSIGNMENT_SCOPE_MISMATCH / MANUAL_MAR_SNAPSHOT_SCOPE_MISMATCH
-- for any attempt whose feedback had finished (ED 22 attempt 17ed4e47, plus
-- 15 other sandbox attempts at the time of writing).
--
-- This migration (schema only, no existing MAR value is changed here):
--   1. adds assessment_case_key_version, the home for grading provenance;
--   2. copies the grading key already stored in case_key_version for graded
--      rows into it, so repairing the MAR value later loses nothing;
--   3. makes case_key_version immutable once a manual MAR snapshot exists. An
--      update that tries to change it keeps the old value and, if the writer
--      did not set assessment_case_key_version itself, records the incoming
--      value there. The currently deployed generate-feedback therefore stops
--      clobbering the MAR version even before it is redeployed;
--   4. adds an audit table used by the separate data repair script.
-- Repair of the existing mismatched rows is NOT done here; see
-- supabase/scripts/20261211_repair_mar_case_version.sql.
-- Rollback: supabase/rollbacks/20261211150000_mar_case_version_provenance.rollback.sql

alter table public.student_room_assignments
  add column if not exists assessment_case_key_version text;

-- The backfill must not touch any existing value. update_assignments_updated_at
-- would otherwise bump updated_at on every graded row (it did in the scratch
-- fixture, including official attempts), so it is disabled for this statement
-- only, and the migration proves every pre-existing column is byte-identical
-- (all rows, all columns except the new one) or it aborts and rolls back.
do $$
declare
  v_before text;
  v_after text;
begin
  select md5(coalesce(string_agg((to_jsonb(a) - 'assessment_case_key_version')::text, '|' order by a.id), '')) into v_before
    from public.student_room_assignments a;

  alter table public.student_room_assignments disable trigger update_assignments_updated_at;
  update public.student_room_assignments
     set assessment_case_key_version = case_key_version
   where assessment_case_key_version is null
     and assessment_version is not null
     and case_key_version like 'case-key-v%';
  alter table public.student_room_assignments enable trigger update_assignments_updated_at;

  select md5(coalesce(string_agg((to_jsonb(a) - 'assessment_case_key_version')::text, '|' order by a.id), '')) into v_after
    from public.student_room_assignments a;
  if v_before is distinct from v_after then
    raise exception 'aborting: backfill changed existing assignment values';
  end if;
end $$;

create table if not exists public.mar_case_version_repair_log (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null references public.student_room_assignments(id) on delete cascade,
  prior_case_key_version text not null,
  restored_case_key_version text not null,
  snapshot_id uuid not null,
  repaired_at timestamptz not null default now()
);
alter table public.mar_case_version_repair_log enable row level security;
revoke all on public.mar_case_version_repair_log from public, anon, authenticated;

create or replace function public.preserve_assignment_mar_case_version()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.case_key_version is distinct from old.case_key_version
     and exists (select 1 from public.manual_mar_assignment_snapshots s where s.assignment_id = old.id) then
    if new.assessment_case_key_version is not distinct from old.assessment_case_key_version then
      new.assessment_case_key_version := new.case_key_version;
    end if;
    new.case_key_version := old.case_key_version;
  end if;
  return new;
end;
$$;
revoke all on function public.preserve_assignment_mar_case_version() from public, anon, authenticated;

drop trigger if exists preserve_assignment_mar_case_version on public.student_room_assignments;
create trigger preserve_assignment_mar_case_version
before update of case_key_version on public.student_room_assignments
for each row execute function public.preserve_assignment_mar_case_version();
