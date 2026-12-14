-- ============================================================================
-- Admin > Patients: shared default-case visibility (Nurse Althea item 11)
--
-- STATUS: DRAFT FOR REVIEW. NOT APPLIED to the shared project. Release needs
-- Cole's express approval; apply this migration BEFORE deploying the frontend
-- that calls it. Read-only function: no table, policy, ownership or link changes.
--
-- public.admin_list_school_patients(p_school_id uuid default null)
--
-- Server-side scope (derived from the caller's profile, never from the client):
--   super_admin, p_school_id null   -> unchanged legacy list: every live patient
--                                      (deleted_at is null), editable as today.
--   super_admin, p_school_id = S    -> school S view (below).
--   school_admin                    -> school S = profiles.school_id. Passing any
--                                      other school id is REFUSED (42501).
--   anyone else / anonymous         -> REFUSED (42501).
--
-- School S view = (a) owned rows  + (b) added shared rows, one row per chart:
--   (a) patients.school_id = S and deleted_at is null           (unchanged)
--   (b) DISTINCT live charts forward-linked by rooms.patient_id from rooms that
--       are visible to S and eligible for default sharing.
--
-- Room visibility to S (same rule as the rooms RLS policy "Admins manage rooms"
-- and the Learning Library practice RPCs):
--       rooms.school_id = S                                  (primary school)
--    or rooms.available_school_ids = '{}'                    (EMPTY list = ALL schools,
--                                                             incl. schools created later)
--    or S = any(rooms.available_school_ids)                  (primary + listed schools)
--   A NULL available_school_ids list means primary school ONLY.
--
-- Added sharing never includes: archived rooms (is_active = false; NULL = active,
-- as in Room Management), Room 00 (room_number '00' or id 113), room '0101',
-- QA rooms (room_number starting 'QA', or a primary school named as QA), charts
-- owned by a QA school, deleted charts, rooms without a chart. Charts are never
-- inferred via reverse links (patients.room_id); only rooms.patient_id counts.
-- A chart owned by S is returned once, as owned (editable rules unchanged);
-- every other chart (other school or ownerless) is read-only.
-- ============================================================================

create or replace function public.admin_patients_room_visible_to_school(
  p_room_school uuid,
  p_available_schools uuid[],
  p_school uuid
) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_school is not null and (
    p_room_school = p_school
    or p_available_schools = '{}'::uuid[]
    or (p_available_schools is not null and p_school = any(p_available_schools))
  ), false)
$$;

comment on function public.admin_patients_room_visible_to_school(uuid, uuid[], uuid) is
  'Room school scope: primary school, EMPTY list = all schools, listed schools; NULL list = primary only.';

create or replace function public.admin_patients_is_qa_school_name(p_name text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_name ~* '(^|[^a-z0-9])qa([^a-z0-9]|$)', false)
$$;

-- Shared naming rule (also used by the class-assignment eligibility rule in
-- 20261215010000): Room 00 (room_number '00' or id 113), room '0101', QA rooms
-- (room_number starting 'QA'), rooms whose primary school is named as QA.
create or replace function public.case_room_is_reserved_or_qa(
  p_room_id bigint,
  p_room_number text,
  p_room_school_name text
) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(btrim(p_room_number) in ('00', '0101'), false)
      or coalesce(p_room_id = 113, false)
      or coalesce(btrim(p_room_number) ~* '^qa', false)
      or public.admin_patients_is_qa_school_name(p_room_school_name)
$$;

comment on function public.case_room_is_reserved_or_qa(bigint, text, text) is
  'Reserved/QA case rooms by naming convention: Room 00 (or id 113), 0101, room_number starting QA, QA-named primary school.';

create or replace function public.admin_list_school_patients(p_school_id uuid default null)
returns table (
  id uuid,
  first_name text,
  last_name text,
  mrn text,
  date_of_birth date,
  gender text,
  allergies text[],
  school_id uuid,
  access text,                -- 'owned' | 'shared' | 'all' (legacy unscoped super admin view)
  editable boolean,           -- server-computed; shared rows are always false
  default_all_schools boolean,-- at least one visible linking room is shared with ALL schools
  room_labels text[]          -- visible, eligible linking rooms (sorted, distinct)
)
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
    raise exception using errcode = '42501', message = 'ADMIN_PATIENTS_AUTH_REQUIRED';
  end if;

  select p.role, p.school_id into actor_role, actor_school
  from public.profiles p where p.id = actor;

  if actor_role = 'super_admin' then
    target := p_school_id;
  elsif actor_role = 'school_admin' then
    if actor_school is null then
      raise exception using errcode = '42501', message = 'ADMIN_PATIENTS_NO_SCHOOL_SCOPE';
    end if;
    if p_school_id is not null and p_school_id <> actor_school then
      raise exception using errcode = '42501', message = 'ADMIN_PATIENTS_SCHOOL_FORBIDDEN';
    end if;
    target := actor_school;
  else
    raise exception using errcode = '42501', message = 'ADMIN_PATIENTS_FORBIDDEN';
  end if;

  if target is not null and not exists (select 1 from public.schools s where s.id = target) then
    raise exception using errcode = '22023', message = 'ADMIN_PATIENTS_SCHOOL_NOT_FOUND';
  end if;

  return query
  with eligible_rooms as (
    select r.id as room_id,
           btrim(r.room_number) as label,
           r.patient_id,
           (r.available_school_ids = '{}'::uuid[]) as all_schools
    from public.rooms r
    left join public.schools rs on rs.id = r.school_id
    where r.patient_id is not null
      and r.is_active is not false
      and not public.case_room_is_reserved_or_qa(r.id, r.room_number, rs.name)
      and (target is null
           or public.admin_patients_room_visible_to_school(r.school_id, r.available_school_ids, target))
  ),
  links as (
    select e.patient_id,
           array_agg(distinct e.label order by e.label) as labels,
           bool_or(e.all_schools) as any_all
    from eligible_rooms e
    group by e.patient_id
  ),
  scoped as (
    select pt.*, l.labels, l.any_all,
           case
             when target is null then 'all'
             when pt.school_id = target then 'owned'
             else 'shared'
           end as row_access
    from public.patients pt
    left join links l on l.patient_id = pt.id
    left join public.schools ps on ps.id = pt.school_id
    where pt.deleted_at is null
      and (
        target is null
        or pt.school_id = target
        or (l.patient_id is not null and not public.admin_patients_is_qa_school_name(ps.name))
      )
  )
  select s.id, s.first_name, s.last_name, s.mrn, s.date_of_birth::date, s.gender, s.allergies, s.school_id,
         s.row_access,
         (s.row_access <> 'shared' and actor_role = 'super_admin'),
         coalesce(s.any_all, false),
         coalesce(s.labels, '{}'::text[])
  from scoped s
  order by s.last_name, s.first_name, s.id;
end;
$$;

comment on function public.admin_list_school_patients(uuid) is
  'Admin > Patients list. Server-side school scope from the caller profile; owned rows + read-only charts shared by visible rooms. Read-only.';

revoke all on function public.admin_patients_room_visible_to_school(uuid, uuid[], uuid) from public, anon;
revoke all on function public.admin_patients_is_qa_school_name(text) from public, anon;
revoke all on function public.case_room_is_reserved_or_qa(bigint, text, text) from public, anon;
revoke all on function public.admin_list_school_patients(uuid) from public, anon;
grant execute on function public.admin_patients_room_visible_to_school(uuid, uuid[], uuid) to authenticated, service_role;
grant execute on function public.admin_patients_is_qa_school_name(text) to authenticated, service_role;
grant execute on function public.case_room_is_reserved_or_qa(bigint, text, text) to authenticated, service_role;
grant execute on function public.admin_list_school_patients(uuid) to authenticated, service_role;
