-- Draft for an isolated preview. Apply instead of the Dec 13 local draft.
-- No data backfill and no changes to roles, existing policies or stored assessments.
begin;

do $preflight$
begin
  if pg_catalog.to_regprocedure('public.delete_simulation_patient(uuid,uuid,timestamp with time zone)') is not null then
    raise exception 'An earlier deletion RPC exists. Reconcile it before installing this version.';
  end if;
end;
$preflight$;

create or replace function public.delete_simulation_patient(
  p_patient_id uuid,
  p_expected_school_id uuid,
  p_confirmation text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  patient public.patients%rowtype;
  linked_rooms bigint[];
  direct_rooms bigint[];
  link_names text[];
  confirmation text;
  affected int;
  history_table regclass;
  has_history boolean;
begin
  if not exists (
    select 1 from public.profiles profile
    where profile.id = auth.uid() and profile.role = 'super_admin'
  ) then
    raise exception using errcode = '42501', message = 'Super Admin access is required to delete patients.';
  end if;

  select * into patient
  from public.patients
  where id = p_patient_id
  for update;

  if not found then
    return pg_catalog.jsonb_build_object('result', 'not_found');
  end if;
  if patient.deleted_at is not null then
    return pg_catalog.jsonb_build_object('result', 'already_deleted');
  end if;

  -- Compare the exact record shown to the administrator under the patient lock.
  if patient.school_id is distinct from p_expected_school_id then
    return pg_catalog.jsonb_build_object('result', 'stale');
  end if;

  -- Lock both directions of the legacy room linkage. Assignment creation
  -- locks its room, so the history check and unlink are serialized with it.
  select pg_catalog.array_agg(room_id order by room_id),
         coalesce(pg_catalog.array_agg(room_id order by room_id) filter (where direct_link), '{}'::bigint[]),
         pg_catalog.array_agg(label order by room_id)
    into linked_rooms, direct_rooms, link_names
  from (
    select room.id::bigint as room_id, room.patient_id = patient.id as direct_link,
           room.room_number as label
    from public.rooms room
    where room.patient_id = patient.id or room.id = patient.room_id
    order by room.id
    for update
  ) locked;

  if exists (
    select 1 from public.student_room_assignments assignment
    where assignment.room_id = any(linked_rooms)
  ) then
    return pg_catalog.jsonb_build_object('result', 'has_history');
  end if;

  -- A legacy chart may already have lost its room link. Check each table
  -- that references the patient directly and carries assignment-scoped data.
  for history_table in
    select distinct fk.conrelid::regclass
    from pg_catalog.pg_constraint fk
    join pg_catalog.pg_class history on history.oid = fk.conrelid
      and history.relnamespace = 'public'::regnamespace
    join pg_catalog.pg_attribute patient_column
      on patient_column.attrelid = fk.conrelid and patient_column.attnum = fk.conkey[1]
    join pg_catalog.pg_attribute assignment_column on assignment_column.attrelid = fk.conrelid
    where fk.contype = 'f' and fk.confrelid = 'public.patients'::regclass
      and pg_catalog.cardinality(fk.conkey) = 1
      and patient_column.attname = 'patient_id'
      and assignment_column.attname = 'assignment_id' and not assignment_column.attisdropped
  loop
    execute pg_catalog.format(
      'select exists (select 1 from %s where patient_id = $1 and assignment_id is not null)',
      history_table
    ) into has_history using patient.id;
    if has_history then
      return pg_catalog.jsonb_build_object('result', 'has_history');
    end if;
  end loop;

  if exists (
      select 1 from public.rooms r where r.id = any(linked_rooms)
        and (r.id = 113 or pg_catalog.btrim(r.room_number) in ('00','0101','101'))
    ) or exists (select 1 from public.case_blueprints where source_patient_id = patient.id)
    or exists (
      select 1 from public.learning_library_practice_card
      where room_id = any(linked_rooms)
    )
    or exists (
      select 1 from public.learning_library_practice_rooms
      where room_id = any(linked_rooms)
    )
    or exists (
      select 1 from public.walkthrough_sandbox_launches
      where room_id = any(linked_rooms)
    )
  then
    return pg_catalog.jsonb_build_object('result', 'protected_reference');
  end if;

  -- Bind both the chart revision and the actual link set. An independent
  -- room edit does not update patients.updated_at. A null token only previews.
  confirmation := pg_catalog.md5(pg_catalog.jsonb_build_array(
    patient.id, patient.school_id, patient.mrn, patient.first_name, patient.last_name,
    patient.room_id, patient.updated_at, linked_rooms, direct_rooms, link_names
  )::text);
  if p_confirmation is null then
    return pg_catalog.jsonb_build_object(
      'result', 'eligible', 'confirmation', confirmation, 'id', patient.id,
      'mrn', patient.mrn, 'first_name', patient.first_name, 'last_name', patient.last_name,
      'room_count', pg_catalog.cardinality(direct_rooms)
    );
  end if;
  if p_confirmation is distinct from confirmation then
    return pg_catalog.jsonb_build_object('result', 'stale');
  end if;

  update public.rooms set patient_id = null where patient_id = patient.id;
  get diagnostics affected = row_count;
  if affected <> pg_catalog.cardinality(direct_rooms)
     or exists (select 1 from public.rooms where patient_id = patient.id) then
    raise exception 'Patient links changed. No changes saved.';
  end if;
  update public.patients set room_id = null, deleted_at = pg_catalog.now() where id = patient.id;
  if not found or not exists (
    select 1 from public.patients where id = patient.id and deleted_at is not null and room_id is null
  ) then
    raise exception 'Patient was not archived. No changes saved.';
  end if;
  return pg_catalog.jsonb_build_object('result', 'deleted');
end;
$$;

revoke all on function public.delete_simulation_patient(uuid, uuid, text) from public, anon;
grant execute on function public.delete_simulation_patient(uuid, uuid, text) to authenticated;

create or replace function public.check_room_patient_is_available()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.patient_id is null or (tg_op = 'UPDATE' and new.patient_id is not distinct from old.patient_id) then
    return new;
  end if;

  perform 1 from public.patients
    where id = new.patient_id and deleted_at is null
    for key share;
  if not found then
    raise exception using errcode = '23503', message = 'This patient is unavailable to link to a room.';
  end if;
  return new;
end;
$$;

revoke all on function public.check_room_patient_is_available() from public, anon, authenticated;

drop trigger if exists check_room_patient_is_available on public.rooms;
create trigger check_room_patient_is_available
before insert or update of patient_id on public.rooms
for each row execute function public.check_room_patient_is_available();

commit;
