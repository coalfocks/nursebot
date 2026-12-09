-- Room lifecycle: atomic delete for unused rooms, archive/restore for rooms with history.
-- Reviewed against the shared schema (FKs/triggers on public.rooms and
-- public.student_room_assignments) on 2026-12-09. Local proof:
-- supabase/tests/room-lifecycle.integration.sql with
-- supabase/tests/fixtures/room-lifecycle-schema.sql.
--
-- The existing AFTER DELETE trigger used to clear the linked patient's room
-- even when that patient had moved to a different room in the same case chain.
create or replace function public.clear_patient_room_id()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.patients
  set room_id = null
  where id = old.patient_id and room_id = old.id;
  return old;
end;
$$;

create or replace function public.manage_room_lifecycle(p_room_id bigint, p_action text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  dependency record;
  has_linked_rows boolean;
begin
  if not exists (
    select 1
    from public.profiles
    where id = auth.uid() and role = 'super_admin'
  ) then
    raise exception using errcode = '42501', message = 'Super Admin access is required to manage room lifecycle.';
  end if;

  if p_action is null or p_action not in ('delete', 'archive', 'restore') then
    raise exception using errcode = '22023', message = 'Invalid room lifecycle action.';
  end if;

  -- Serialize lifecycle operations with FK writes and new assignment checks.
  perform 1
  from public.rooms
  where id = p_room_id
  for update;

  if not found then
    return 'not_found';
  end if;

  if p_action = 'restore' then
    update public.rooms set is_active = true where id = p_room_id;
    return 'restored';
  end if;

  if exists (
    select 1 from public.walkthrough_sandbox_launches where room_id = p_room_id
  ) then
    return 'protected_practice_room';
  end if;

  if p_action = 'archive' then
    if exists (
      select 1
      from public.student_room_assignments
      where room_id = p_room_id
        and (status is null or status not in ('completed', 'cancelled'))
    ) then
      return 'active_assignments';
    end if;

    update public.rooms set is_active = false where id = p_room_id;
    return 'archived';
  end if;

  -- Keep every dependent record. The existing patient-to-room SET NULL link
  -- is the only relationship the delete may clear. The patient chart remains.
  for dependency in
    select source_schema.nspname as schema_name, source_table.relname as table_name,
           pg_catalog.string_agg(
             pg_catalog.format('linked.%I = target.%I', source_column.attname, target_column.attname),
             ' and ' order by key_pair.position
           ) as join_condition
    from pg_catalog.pg_constraint fk
    join pg_catalog.pg_class source_table on source_table.oid = fk.conrelid
    join pg_catalog.pg_namespace source_schema on source_schema.oid = source_table.relnamespace
    cross join lateral unnest(fk.conkey, fk.confkey) with ordinality
      as key_pair(source_number, target_number, position)
    join pg_catalog.pg_attribute source_column
      on source_column.attrelid = fk.conrelid and source_column.attnum = key_pair.source_number
    join pg_catalog.pg_attribute target_column
      on target_column.attrelid = fk.confrelid and target_column.attnum = key_pair.target_number
    where fk.contype = 'f' and fk.confrelid = 'public.rooms'::regclass
    group by fk.oid, fk.conrelid, fk.confdeltype, source_schema.nspname, source_table.relname
    having not (
      fk.conrelid = 'public.patients'::regclass
      and fk.confdeltype = 'n'
      and count(*) = 1
      and bool_and(source_column.attname = 'room_id' and target_column.attname = 'id')
    )
  loop
    execute pg_catalog.format(
      'select exists (
        select 1 from %I.%I linked
        join public.rooms target on %s
        where target.id = $1
      )',
      dependency.schema_name, dependency.table_name, dependency.join_condition
    ) into has_linked_rows using p_room_id;
    if has_linked_rows then
      return 'has_history';
    end if;
  end loop;

  delete from public.rooms where id = p_room_id;
  return 'deleted';
end;
$$;

revoke all on function public.manage_room_lifecycle(bigint, text) from public, anon;
grant execute on function public.manage_room_lifecycle(bigint, text) to authenticated;

create or replace function public.check_room_accepts_new_assignments()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  room_is_active boolean;
begin
  if tg_op = 'UPDATE' and new.room_id is not distinct from old.room_id then
    return new;
  end if;

  select is_active into room_is_active
  from public.rooms
  where id = new.room_id
  for share;

  if room_is_active is false then
    raise exception using errcode = '23514', message = 'Archived rooms cannot receive new assignments.';
  end if;

  -- The existing foreign key checks whether the room exists.
  return new;
end;
$$;

revoke all on function public.check_room_accepts_new_assignments() from public, anon, authenticated;

drop trigger if exists check_room_accepts_new_assignments on public.student_room_assignments;
create trigger check_room_accepts_new_assignments
before insert or update of room_id on public.student_room_assignments
for each row execute function public.check_room_accepts_new_assignments();
