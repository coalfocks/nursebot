-- ============================================================================
-- NOT APPLIED. FOR REVIEW ONLY. Needs Cole's policy review/approval before it
-- is applied to any shared or production database (Connor: coordinate the
-- policy review with Cole). Verified only on a throwaway local Postgres and on
-- the isolated p91adm preview database.
-- ============================================================================
--
-- Rooms are read-only for everyone except Super Admin; school admins assign
-- only inside their own school.
--
-- Before this migration (read from pg_policies, 2026-12-14):
--   rooms  "Admins manage rooms"  FOR ALL: service_role, super_admin, and
--     school_admin for rooms owned by their school OR shared with it ('{}' =
--     all schools, or listed). A school admin could INSERT/UPDATE/DELETE owned
--     AND shared rooms by direct API, including patient_id, nurse context,
--     hospital timeline and available_school_ids.
--   student_room_assignments "Admins manage assignments" FOR ALL: school_admin
--     where row.school_id = admin school. set_assignment_school_id only fills
--     a NULL school_id, so an admin could insert another school's student with
--     their own school_id, and any room id (no room visibility check).
--   patients: any authenticated user may write (separate Cole-owned review;
--     this migration only guards the room-patient link column).
--
-- This migration (additive; no policy is dropped or rewritten, no rows change):
--   1. public.rooms_write_actor_allowed(): true for the service role, for
--      sessions without an end-user JWT (migrations, maintenance, cron), and
--      for Super Admin. False for every other signed-in user.
--   2. BEFORE INSERT/UPDATE/DELETE trigger on rooms: refuse unless (1).
--      Triggers also fire inside SECURITY DEFINER functions and FK actions,
--      so RPCs cannot be used to bypass it.
--   3. BEFORE INSERT/UPDATE OF room_id trigger on patients: linking or
--      unlinking a patient and a room requires (1). Other patient columns are
--      untouched (broader patients write permission: separate review).
--   4. BEFORE INSERT/UPDATE trigger on student_room_assignments, school_admin
--      actors only: the learner must belong to the admin's school, the row's
--      school_id must equal that school, and the room must be visible to that
--      school (owned; available_school_ids = '{}' = all schools; or listed;
--      NULL list = primary school only). Updates that do not change
--      student_id/room_id/school_id (window edits) are unaffected. Students,
--      test users, Super Admin and the service role keep today's behaviour.
--
-- Rollback (no data to restore; nothing is rewritten):
--   drop trigger if exists zz_guard_rooms_super_admin_only on public.rooms;
--   drop trigger if exists zz_guard_patient_room_link on public.patients;
--   drop trigger if exists zz_guard_school_admin_assignment_scope on public.student_room_assignments;
--   drop function if exists public.guard_rooms_super_admin_only();
--   drop function if exists public.guard_patient_room_link();
--   drop function if exists public.guard_school_admin_assignment_scope();
--   drop function if exists public.rooms_write_actor_allowed();
-- ============================================================================

create or replace function public.rooms_write_actor_allowed()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when coalesce(auth.role(), '') = 'service_role' then true
    -- No end-user identity: direct database sessions (migrations, maintenance, cron).
    when auth.uid() is null then coalesce(auth.role(), '') not in ('anon', 'authenticated')
    else exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.role = 'super_admin'
    )
  end;
$$;

comment on function public.rooms_write_actor_allowed() is
  'Case content (rooms, room-patient link) may be changed only by Super Admin, the service role, or sessions without an end-user JWT.';

create or replace function public.guard_rooms_super_admin_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.rooms_write_actor_allowed() then
    return coalesce(new, old);
  end if;
  raise exception using
    errcode = '42501',
    message = 'CASE_READ_ONLY: only a Super Admin can create, change or delete rooms (cases).';
end;
$$;

drop trigger if exists zz_guard_rooms_super_admin_only on public.rooms;
create trigger zz_guard_rooms_super_admin_only
  before insert or update or delete on public.rooms
  for each row execute function public.guard_rooms_super_admin_only();

create or replace function public.guard_patient_room_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.room_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.room_id is not distinct from old.room_id then
    return new;
  end if;
  if public.rooms_write_actor_allowed() then
    return new;
  end if;
  raise exception using
    errcode = '42501',
    message = 'CASE_READ_ONLY: only a Super Admin can link or unlink a patient and a room.';
end;
$$;

drop trigger if exists zz_guard_patient_room_link on public.patients;
create trigger zz_guard_patient_room_link
  before insert or update of room_id on public.patients
  for each row execute function public.guard_patient_room_link();

create or replace function public.guard_school_admin_assignment_scope()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_role text;
  actor_school uuid;
  student_school uuid;
  room_school uuid;
  room_list uuid[];
begin
  if coalesce(auth.role(), '') = 'service_role' or auth.uid() is null then
    return new;
  end if;

  select p.role, p.school_id into actor_role, actor_school
  from public.profiles p where p.id = auth.uid();

  -- Only school admins are narrowed here; every other role keeps its existing rules.
  if actor_role is distinct from 'school_admin' then
    return new;
  end if;

  if tg_op = 'UPDATE'
     and new.student_id is not distinct from old.student_id
     and new.room_id is not distinct from old.room_id
     and new.school_id is not distinct from old.school_id then
    return new;
  end if;

  if actor_school is null then
    raise exception using errcode = '42501', message = 'ASSIGNMENT_ADMIN_SCHOOL_REQUIRED: a school admin without a school cannot assign cases.';
  end if;

  select p.school_id into student_school from public.profiles p where p.id = new.student_id;
  if student_school is distinct from actor_school then
    raise exception using errcode = '42501', message = 'ASSIGNMENT_CROSS_SCHOOL: school admins can assign cases only to learners at their own school.';
  end if;

  if new.school_id is distinct from actor_school then
    raise exception using errcode = '42501', message = 'ASSIGNMENT_SCHOOL_MISMATCH: the assignment school must be the learner''s and admin''s school.';
  end if;

  select r.school_id, r.available_school_ids into room_school, room_list
  from public.rooms r where r.id = new.room_id;
  if not found or not (
    room_school = actor_school
    or (room_list is not null and (room_list = '{}'::uuid[] or actor_school = any(room_list)))
  ) then
    raise exception using errcode = '42501', message = 'ASSIGNMENT_ROOM_NOT_VISIBLE: this case is not available to your school.';
  end if;

  return new;
end;
$$;

-- "zz_" sorts after assignments_set_school_id, so a NULL school_id has already
-- been filled from the learner's profile when this check runs.
drop trigger if exists zz_guard_school_admin_assignment_scope on public.student_room_assignments;
create trigger zz_guard_school_admin_assignment_scope
  before insert or update on public.student_room_assignments
  for each row execute function public.guard_school_admin_assignment_scope();

revoke all on function public.guard_rooms_super_admin_only() from public;
revoke all on function public.guard_patient_room_link() from public;
revoke all on function public.guard_school_admin_assignment_scope() from public;
