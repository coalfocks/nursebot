-- ============================================================================
-- NOT APPLIED. FOR REVIEW ONLY. Needs Cole's express approval before it is
-- applied to any shared or production database. Verified only on a throwaway
-- local Postgres and on the isolated p91adm preview database.
-- Requires (apply first, same release): 20261214213000_admin_list_school_patients
-- (shared helpers) and 20261214230000_rooms_super_admin_only_writes.
-- ============================================================================
--
-- Ordinary class assignment eligibility (Nurse Althea item 15).
--
-- Only ELIGIBLE ACTIVE TEACHING CASES may be assigned to a class through the
-- ordinary assignment path (Assignment Manager: school admins and Super Admin).
-- A room is eligible for school S when ALL of:
--   * it exists and is active (is_active is not false; NULL = active);
--   * it is not Room 00 / 0101 / a QA room / a room of a QA-named school
--     (public.case_room_is_reserved_or_qa: the SAME naming rule as the
--     Admin > Patients default-sharing filter in 20261214213000);
--   * it is not the Learning Library room: room_number '101', or the room
--     configured in public.learning_library_practice_card (when that table
--     exists). The Library room stays reachable ONLY through its own gated
--     path (start_learning_library_practice_card / Test Room library start);
--   * it has a linked chart (rooms.patient_id), the chart exists, is not
--     deleted (deleted_at is null) and is not owned by a QA-named school;
--   * it is visible to S (public.admin_patients_room_visible_to_school:
--     primary school; EMPTY list = all schools; listed schools; NULL list =
--     primary school only).
--
-- Adds (purely additive; no policy, trigger or row of another feature changes):
--   1. public.case_room_is_library(bigint, text)
--   2. public.class_assignment_room_ineligibility(bigint, uuid) -> reason | null
--   3. public.list_class_assignable_rooms(uuid) -> room ids for the picker
--      (scope derived from the caller: school admin = own school only;
--       Super Admin = selected school, or every school when null).
--   4. BEFORE INSERT/UPDATE trigger zz_guard_teaching_case_eligibility on
--      student_room_assignments, for school_admin and super_admin actors only:
--        INSERT, or UPDATE that changes room_id/student_id/school_id:
--          - Super Admin: learner must have a school and the row's school_id
--            must equal it (school admins: already enforced by 20261214230000);
--          - the room must be eligible for the learner's school (above).
--        UPDATEs that keep room/student/school (windows, status, grades,
--        feedback) are untouched, so existing rows, attempts and grades are
--        never re-validated.
--      Not affected: the service role (edge functions such as
--      process-effective-assignments), sessions without an end-user JWT,
--      students (learner launches, Library practice card RPC), test users
--      (Test Rooms, create_test_user_assignment_with_manual_snapshot, Library
--      Test Room start), educators and every other role. Case Builder publish
--      writes rooms/patients, not assignments.
--
-- Rollback (nothing is rewritten; no data to restore):
--   drop trigger if exists zz_guard_teaching_case_eligibility on public.student_room_assignments;
--   drop function if exists public.guard_teaching_case_eligibility();
--   drop function if exists public.list_class_assignable_rooms(uuid);
--   drop function if exists public.class_assignment_room_ineligibility(bigint, uuid);
--   drop function if exists public.case_room_is_library(bigint, text);
-- ============================================================================

create or replace function public.case_room_is_library(p_room_id bigint, p_room_number text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  configured boolean := false;
begin
  if coalesce(btrim(p_room_number) = '101', false) then
    return true;
  end if;
  -- The Library card table ships in 20261209230000 (may not exist yet).
  if to_regclass('public.learning_library_practice_card') is not null then
    execute 'select exists (select 1 from public.learning_library_practice_card c where c.room_id = $1)'
      into configured using p_room_id;
  end if;
  return coalesce(configured, false);
end;
$$;

comment on function public.case_room_is_library(bigint, text) is
  'Learning Library room: room_number 101 or the room configured on the Library practice card. Reachable only through the gated Library path.';

create or replace function public.class_assignment_room_ineligibility(p_room_id bigint, p_school uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  room record;
  room_school_name text;
  chart_deleted timestamptz;
  chart_school uuid;
  chart_found boolean;
begin
  select r.id, r.room_number, r.school_id, r.available_school_ids, r.is_active, r.patient_id
    into room
  from public.rooms r where r.id = p_room_id;
  if not found then
    return 'ROOM_NOT_FOUND';
  end if;

  select s.name into room_school_name from public.schools s where s.id = room.school_id;
  if public.case_room_is_reserved_or_qa(room.id, room.room_number, room_school_name) then
    return 'ROOM_RESERVED_OR_QA';
  end if;
  if public.case_room_is_library(room.id, room.room_number) then
    return 'ROOM_LIBRARY_ONLY';
  end if;
  if room.is_active is false then
    return 'ROOM_ARCHIVED';
  end if;
  if room.patient_id is null then
    return 'ROOM_NO_CHART';
  end if;

  select p.deleted_at, p.school_id, true into chart_deleted, chart_school, chart_found
  from public.patients p where p.id = room.patient_id;
  if not coalesce(chart_found, false) or chart_deleted is not null then
    return 'ROOM_CHART_DELETED';
  end if;
  if public.admin_patients_is_qa_school_name((select s.name from public.schools s where s.id = chart_school)) then
    return 'ROOM_RESERVED_OR_QA';
  end if;

  if p_school is not null
     and not public.admin_patients_room_visible_to_school(room.school_id, room.available_school_ids, p_school) then
    return 'ROOM_NOT_VISIBLE';
  end if;
  return null;
end;
$$;

comment on function public.class_assignment_room_ineligibility(bigint, uuid) is
  'Ordinary class assignment eligibility. NULL = eligible for the school (visibility skipped when the school is NULL); otherwise a reason code.';

create or replace function public.list_class_assignable_rooms(p_school_id uuid default null)
returns table (room_id bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
declare
  actor uuid := auth.uid();
  actor_role text;
  actor_school uuid;
  target uuid;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'CLASS_ASSIGNMENT_AUTH_REQUIRED';
  end if;
  select p.role, p.school_id into actor_role, actor_school from public.profiles p where p.id = actor;

  if actor_role = 'super_admin' then
    target := p_school_id;
  elsif actor_role = 'school_admin' then
    if actor_school is null then
      raise exception using errcode = '42501', message = 'CLASS_ASSIGNMENT_NO_SCHOOL_SCOPE';
    end if;
    if p_school_id is not null and p_school_id <> actor_school then
      raise exception using errcode = '42501', message = 'CLASS_ASSIGNMENT_SCHOOL_FORBIDDEN';
    end if;
    target := actor_school;
  else
    raise exception using errcode = '42501', message = 'CLASS_ASSIGNMENT_FORBIDDEN';
  end if;

  return query
  select r.id::bigint
  from public.rooms r
  where public.class_assignment_room_ineligibility(r.id, target) is null
  order by r.id;
end;
$$;

comment on function public.list_class_assignable_rooms(uuid) is
  'Room ids an admin may assign to a class through the ordinary path (scope from the caller profile). Read-only.';

create or replace function public.guard_teaching_case_eligibility()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_role text;
  actor_school uuid;
  student_school uuid;
  target uuid;
  reason text;
begin
  if coalesce(auth.role(), '') = 'service_role' or auth.uid() is null then
    return new;
  end if;

  select p.role, p.school_id into actor_role, actor_school from public.profiles p where p.id = auth.uid();
  -- Only the ordinary admin assignment path is narrowed; every other role keeps its rules.
  if actor_role is null or actor_role not in ('school_admin', 'super_admin') then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.student_id is not distinct from old.student_id
     and new.room_id is not distinct from old.room_id
     and new.school_id is not distinct from old.school_id then
    return new;
  end if;

  select p.school_id into student_school from public.profiles p where p.id = new.student_id;

  if actor_role = 'super_admin' then
    if student_school is null then
      raise exception using errcode = '42501', message = 'ASSIGNMENT_LEARNER_SCHOOL_REQUIRED: the learner has no school.';
    end if;
    if new.school_id is distinct from student_school then
      raise exception using errcode = '42501', message = 'ASSIGNMENT_SCHOOL_MISMATCH: the assignment school must be the learner''s school.';
    end if;
    target := student_school;
  else
    -- School admins: own-school learner and school_id are enforced by zz_guard_school_admin_assignment_scope.
    target := actor_school;
  end if;

  reason := public.class_assignment_room_ineligibility(new.room_id, target);
  if reason is not null then
    raise exception using
      errcode = '42501',
      message = 'ASSIGNMENT_ROOM_INELIGIBLE (' || reason || '): only active teaching cases available to the learner''s school can be assigned.',
      detail = reason;
  end if;
  return new;
end;
$$;

-- Sorts after zz_guard_school_admin_assignment_scope, so school-scope refusals
-- keep their existing messages; then eligibility is checked.
drop trigger if exists zz_guard_teaching_case_eligibility on public.student_room_assignments;
create trigger zz_guard_teaching_case_eligibility
  before insert or update on public.student_room_assignments
  for each row execute function public.guard_teaching_case_eligibility();

revoke all on function public.guard_teaching_case_eligibility() from public;
revoke all on function public.case_room_is_library(bigint, text) from public, anon;
revoke all on function public.class_assignment_room_ineligibility(bigint, uuid) from public, anon, authenticated;
revoke all on function public.list_class_assignable_rooms(uuid) from public, anon;
grant execute on function public.case_room_is_library(bigint, text) to authenticated, service_role;
grant execute on function public.class_assignment_room_ineligibility(bigint, uuid) to service_role;
grant execute on function public.list_class_assignable_rooms(uuid) to authenticated, service_role;
