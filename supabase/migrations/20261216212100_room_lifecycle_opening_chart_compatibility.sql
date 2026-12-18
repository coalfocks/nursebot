-- Extend the shipped room lifecycle rules to cover optional room-level opening
-- nurse notes and lab histories. Keep the released migration immutable.
-- An unregistered room with no learner history can remove its own authored
-- opening records while shared patients and other rooms remain intact.
create or replace function public.manage_room_lifecycle(p_room_id bigint, p_action text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  dependency record;
  has_rows boolean;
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

  -- The shared Learning Library uses a separate registry. Keep room
  -- management available if the Library migration has been rolled back.
  if pg_catalog.to_regclass('public.learning_library_practice_card') is not null then
    if exists (
      select 1 from public.learning_library_practice_card
      where room_id = p_room_id and enabled
    ) then
      return 'protected_practice_room';
    end if;
  end if;

  if p_action = 'archive' then
    -- Existing assignments, open or completed, keep working.
    update public.rooms set is_active = false where id = p_room_id;
    return 'archived';
  end if;

  ---------------------------------------------------------------------------
  -- Delete. 1) Learner activity keeps the room (archive-only).
  ---------------------------------------------------------------------------
  if exists (
    select 1 from public.student_room_assignments where room_id = p_room_id
  ) then
    return 'has_history';
  end if;

  -- Any row keyed to this room that belongs to an assignment (even one in a
  -- different room) is learner activity.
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
      and exists (
        select 1 from pg_catalog.pg_attribute assignment_column
        where assignment_column.attrelid = fk.conrelid
          and assignment_column.attname = 'assignment_id'
          and not assignment_column.attisdropped
      )
    group by fk.oid, source_schema.nspname, source_table.relname
  loop
    execute pg_catalog.format(
      'select exists (
        select 1 from %I.%I linked
        join public.rooms target on %s
        where target.id = $1 and linked.assignment_id is not null
      )',
      dependency.schema_name, dependency.table_name, dependency.join_condition
    ) into has_rows using p_room_id;
    if has_rows then
      return 'has_history';
    end if;
  end loop;

  ---------------------------------------------------------------------------
  -- 2) Structural dependents and rows that are not clearly room-scoped.
  ---------------------------------------------------------------------------
  if exists (select 1 from public.rooms where continues_from = p_room_id and id <> p_room_id)
     or exists (select 1 from public.case_blueprints where continues_from_room_id = p_room_id)
     or exists (select 1 from public.clinical_notes where room_id = p_room_id and override_scope <> 'room')
     or exists (select 1 from public.imaging_studies where room_id = p_room_id and override_scope <> 'room')
     or exists (select 1 from public.lab_results where room_id = p_room_id and override_scope <> 'room')
     or exists (select 1 from public.vital_signs where room_id = p_room_id and override_scope <> 'room')
     or exists (select 1 from public.medical_orders where room_id = p_room_id and override_scope <> 'room')
  then
    return 'has_dependents';
  end if;

  ---------------------------------------------------------------------------
  -- 3) Remove the room-scoped authored rows and the room atomically. Any
  --    surprise rolls back this block only and leaves everything unchanged.
  ---------------------------------------------------------------------------
  begin
    -- Rows outside the delete set must not point at rows inside it (that would
    -- cascade, null out, or block a row we promised to keep). The two owned
    -- child tables cascade with their parent and are part of the delete set.
    for dependency in
      with deletable(table_oid, predicate) as (
        values
          ('public.clinical_notes'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null and %1$s.override_scope = ''room'''),
          ('public.imaging_studies'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null and %1$s.override_scope = ''room'''),
          ('public.lab_results'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null and %1$s.override_scope = ''room'''),
          ('public.vital_signs'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null and %1$s.override_scope = ''room'''),
          ('public.medical_orders'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null and %1$s.override_scope = ''room'''),
          ('public.manual_mar_packets'::pg_catalog.regclass, '%1$s.room_id = $1'),
          ('public.mar_authored_case_versions'::pg_catalog.regclass, '%1$s.room_id = $1'),
          ('public.mar_administration_events'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null and %1$s.source = ''authored_scenario'''),
          ('public.mar_history_revisions'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null'),
          ('public.mar_save_operations'::pg_catalog.regclass, '%1$s.room_id = $1 and %1$s.assignment_id is null'),
          (pg_catalog.to_regclass('public.room_opening_nurse_notes'), '%1$s.room_id = $1'),
          (pg_catalog.to_regclass('public.room_opening_lab_histories'), '%1$s.room_id = $1'),
          (pg_catalog.to_regclass('public.room_opening_histories_and_physicals'), '%1$s.room_id = $1'),
          (pg_catalog.to_regclass('public.room_clinical_tags'), '%1$s.room_id = $1')
      )
      select source_schema.nspname as source_schema_name, source_table.relname as source_table_name,
             target_schema.nspname as target_schema_name, target_table.relname as target_table_name,
             target_set.predicate as target_predicate, source_set.predicate as source_predicate,
             pg_catalog.string_agg(
               pg_catalog.format('linked.%I = target.%I', source_column.attname, target_column.attname),
               ' and ' order by key_pair.position
             ) as join_condition
      from pg_catalog.pg_constraint fk
      join deletable target_set on target_set.table_oid = fk.confrelid
      left join deletable source_set on source_set.table_oid = fk.conrelid
      join pg_catalog.pg_class source_table on source_table.oid = fk.conrelid
      join pg_catalog.pg_namespace source_schema on source_schema.oid = source_table.relnamespace
      join pg_catalog.pg_class target_table on target_table.oid = fk.confrelid
      join pg_catalog.pg_namespace target_schema on target_schema.oid = target_table.relnamespace
      cross join lateral unnest(fk.conkey, fk.confkey) with ordinality
        as key_pair(source_number, target_number, position)
      join pg_catalog.pg_attribute source_column
        on source_column.attrelid = fk.conrelid and source_column.attnum = key_pair.source_number
      join pg_catalog.pg_attribute target_column
        on target_column.attrelid = fk.confrelid and target_column.attnum = key_pair.target_number
      where fk.contype = 'f'
        and not (
          fk.confdeltype = 'c'
          and (
            (fk.conrelid = 'public.imaging_study_versions'::pg_catalog.regclass and fk.confrelid = 'public.imaging_studies'::pg_catalog.regclass)
            or (fk.conrelid = 'public.manual_mar_packet_audit'::pg_catalog.regclass and fk.confrelid = 'public.manual_mar_packets'::pg_catalog.regclass)
          )
        )
      group by fk.oid, source_schema.nspname, source_table.relname, target_schema.nspname,
               target_table.relname, target_set.predicate, source_set.predicate
    loop
      execute pg_catalog.format(
        'select exists (
          select 1 from %I.%I linked
          join %I.%I target on %s
          where %s and not (%s)
        )',
        dependency.source_schema_name, dependency.source_table_name,
        dependency.target_schema_name, dependency.target_table_name,
        dependency.join_condition,
        pg_catalog.format(dependency.target_predicate, 'target'),
        coalesce(pg_catalog.format(dependency.source_predicate, 'linked'), 'false')
      ) into has_rows using p_room_id;
      if has_rows then
        raise exception using errcode = 'RL001', message = 'room_lifecycle_has_dependents';
      end if;
    end loop;

    -- Children before parents (RESTRICT / SET NULL edges inside the set).
    delete from public.mar_authored_case_versions where room_id = p_room_id;
    delete from public.mar_save_operations where room_id = p_room_id and assignment_id is null;
    delete from public.mar_history_revisions where room_id = p_room_id and assignment_id is null;
    delete from public.mar_administration_events where room_id = p_room_id and assignment_id is null and source = 'authored_scenario';
    delete from public.manual_mar_packets where room_id = p_room_id;
    delete from public.lab_results where room_id = p_room_id and assignment_id is null and override_scope = 'room';
    delete from public.imaging_studies where room_id = p_room_id and assignment_id is null and override_scope = 'room';
    delete from public.vital_signs where room_id = p_room_id and assignment_id is null and override_scope = 'room';
    delete from public.clinical_notes where room_id = p_room_id and assignment_id is null and override_scope = 'room';
    delete from public.medical_orders where room_id = p_room_id and assignment_id is null and override_scope = 'room';
    if pg_catalog.to_regclass('public.room_opening_nurse_notes') is not null then
      execute 'delete from public.room_opening_nurse_notes where room_id = $1' using p_room_id;
    end if;
    if pg_catalog.to_regclass('public.room_opening_lab_histories') is not null then
      execute 'delete from public.room_opening_lab_histories where room_id = $1' using p_room_id;
    end if;
    if pg_catalog.to_regclass('public.room_opening_histories_and_physicals') is not null then
      execute 'delete from public.room_opening_histories_and_physicals where room_id = $1' using p_room_id;
    end if;
    if pg_catalog.to_regclass('public.room_clinical_tags') is not null then
      execute 'delete from public.room_clinical_tags where room_id = $1' using p_room_id;
    end if;

    -- Fail closed: nothing else may still reference the room, except the
    -- patients.room_id SET NULL link (the patient row itself is kept).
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
      ) into has_rows using p_room_id;
      if has_rows then
        raise exception using errcode = 'RL001', message = 'room_lifecycle_has_dependents';
      end if;
    end loop;

    delete from public.rooms where id = p_room_id;
  exception
    when sqlstate 'RL001' or foreign_key_violation or restrict_violation then
      return 'has_dependents';
  end;

  return 'deleted';
end;
$$;

revoke all on function public.manage_room_lifecycle(bigint, text) from public, anon;
grant execute on function public.manage_room_lifecycle(bigint, text) to authenticated;
