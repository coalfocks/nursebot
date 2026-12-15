-- ============================================================================================================
-- NOT APPLIED. PENDING POLICY REVIEW (PR 93 item 17). Do not apply to the shared/production project until Cole
-- approves (see the policy-review note). Verified only on a throwaway local Postgres and the isolated p91adm
-- preview database. Apply order: 20261214213000, 20261214230000, 20261215010000, 20261215020000, then this file.
--
-- TEACHING CHART = a public.patients row that is the forward-linked patient (rooms.patient_id) of ANY room:
-- active or archived, any school, including one chart shared by several stage rooms (L&D 04 A/B/C). If at least
-- one room links the patient, the chart is protected, whichever room the caller is looking at.
--
-- A teaching chart is READ-ONLY for everyone except Super Admin, including school admins of the owning school:
--   * UPDATE (demographics, allergies, soft delete via deleted_at, any column) and DELETE are refused with
--     42501 TEACHING_CHART_READ_ONLY for school admins, educators, learners, test users and anon.
--   * Allowed: profiles.role = 'super_admin', the service role (edge functions / scripts with the service key),
--     and sessions without an end-user JWT (migrations, seeds, cron, maintenance). Same actor rule as the rooms
--     guard: public.rooms_write_actor_allowed() from 20261214230000.
-- Replacement is already covered by 20261214230000 and is NOT changed here:
--   * rooms.patient_id change / unlink / room delete: zz_guard_rooms_super_admin_only (every rooms column).
--   * patients.room_id pointer (INSERT claiming a room, UPDATE of room_id): zz_guard_patient_room_link.
-- Patients NOT linked by any room keep today's behaviour (the existing "allow authenticated write" RLS policy
-- is untouched; no policy is dropped or rewritten, no rows are changed).
--
-- Learner simulation does not write public.patients (attempt data lives in assignment-scoped rows of the chart
-- tables and MAR tables), so it is unaffected. SECURITY DEFINER triggers/RPCs that touch patients
-- (sync_patient_room_id, clear_patient_room_id, manage_room_lifecycle) only run on Super Admin / service writes
-- to rooms, and auth.uid() inside them is still the caller, so they pass the same check.
--
-- Also adds public.patient_teaching_chart_ids(uuid[]) (read-only) so the admin UI can label teaching charts.
-- Requires 20261214230000 (public.rooms_write_actor_allowed). Idempotent (create or replace / drop if exists).
-- Rollback: see the policy-review note (drop the trigger, then the three functions).
-- ============================================================================================================

do $$
begin
  if to_regprocedure('public.rooms_write_actor_allowed()') is null then
    raise exception 'apply 20261214230000_rooms_super_admin_only_writes.sql first';
  end if;
end $$;

-- Linked by ANY room (archived included, any school). SECURITY DEFINER so rooms RLS cannot hide a link.
create or replace function public.patient_is_teaching_chart(p_patient_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_patient_id is not null
     and exists (select 1 from public.rooms r where r.patient_id = p_patient_id);
$$;

comment on function public.patient_is_teaching_chart(uuid) is
  'TEACHING CHART: the patient is rooms.patient_id of at least one room (active or archived, any school).';

create or replace function public.guard_teaching_chart_patient()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.patient_is_teaching_chart(old.id) then
    return coalesce(new, old);  -- not linked to any room: unchanged behaviour
  end if;
  if public.rooms_write_actor_allowed() then
    return coalesce(new, old);  -- Super Admin, service role, no end-user JWT
  end if;
  raise exception using
    errcode = '42501',
    message = 'TEACHING_CHART_READ_ONLY: this patient is a teaching chart linked to a case room; only a Super Admin can edit or delete it.';
end;
$$;

drop trigger if exists zz_guard_teaching_chart_patient on public.patients;
create trigger zz_guard_teaching_chart_patient
  before update or delete on public.patients
  for each row execute function public.guard_teaching_chart_patient();

-- UI label helper: which of the given patient ids are teaching charts. Read-only; signed-in callers only.
create or replace function public.patient_teaching_chart_ids(p_patient_ids uuid[])
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  select distinct r.patient_id
  from public.rooms r
  where auth.uid() is not null
    and r.patient_id = any(coalesce(p_patient_ids, '{}'::uuid[]));
$$;

comment on function public.patient_teaching_chart_ids(uuid[]) is
  'Subset of the given patient ids that are teaching charts (linked by any room). Used to label read-only rows.';

revoke all on function public.guard_teaching_chart_patient() from public;
revoke all on function public.patient_is_teaching_chart(uuid) from public, anon;
revoke all on function public.patient_teaching_chart_ids(uuid[]) from public, anon;
grant execute on function public.patient_is_teaching_chart(uuid) to authenticated, service_role;
grant execute on function public.patient_teaching_chart_ids(uuid[]) to authenticated, service_role;
