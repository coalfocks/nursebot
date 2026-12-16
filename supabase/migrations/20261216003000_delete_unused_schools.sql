alter table public.admin_user_audit
  drop constraint if exists admin_user_audit_action_check;

alter table public.admin_user_audit
  add constraint admin_user_audit_action_check
  check (action in ('invite', 'scope_update', 'disable', 'enable', 'create_school', 'delete_school'));

-- School creation and its audit entry succeed together. There is no compensating
-- DELETE that could remove a newly referenced school after a network failure.
create or replace function public.admin_create_school_with_audit(p_actor_id uuid, p_name text, p_slug text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  created jsonb;
begin
  perform 1 from public.profiles where id=p_actor_id and role='super_admin' for share;
  if not found then
    raise exception 'School creation requires a super administrator' using errcode='42501';
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 2 and 120 or p_slug is null
    or char_length(p_slug)>80 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Invalid school name or slug' using errcode='22023';
  end if;
  -- Protect comparisons with legacy names whose slugs predate normalization.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('public.admin_create_school_with_audit'));
  if exists (select 1 from public.schools where slug=p_slug or lower(btrim(name))=lower(btrim(p_name))) then
    raise exception 'Duplicate school name' using errcode='23505';
  end if;
  insert into public.schools(name,slug) values (btrim(p_name),p_slug)
    returning pg_catalog.jsonb_build_object('id',id,'name',name,'slug',slug) into created;
  if not found or created is null then
    raise exception 'School creation could not be verified.' using errcode='23514';
  end if;
  insert into public.admin_user_audit(actor_user_id,email,action,school_id,after_state)
    values (p_actor_id,created->>'name','create_school',(created->>'id')::uuid,created);
  if not found then
    raise exception 'Missing school creation audit.' using errcode='23514';
  end if;
  return created;
end;
$$;
revoke all on function public.admin_create_school_with_audit(uuid,text,text) from public, authenticated, anon;
grant execute on function public.admin_create_school_with_audit(uuid,text,text) to service_role;

create or replace function public.delete_unused_school(
  p_actor_id uuid, p_school_id uuid, p_expected_name text, p_expected_slug text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_school public.schools%rowtype;
  reference_row record;
  is_referenced boolean;
begin
  perform 1 from public.profiles p where p.id = p_actor_id and p.role = 'super_admin' for share;
  if not found then
    raise exception 'School deletion requires a super administrator' using errcode = '42501';
  end if;

  -- The availability array is not a foreign key. Prevent room writes while
  -- checking it, before taking the school row lock used by foreign keys.
  lock table public.rooms in share mode;
  select * into target_school from public.schools where id = p_school_id for update;
  if not found then
    return 'not_found';
  end if;

  if target_school.name is distinct from p_expected_name or target_school.slug is distinct from p_expected_slug then
    return 'changed';
  end if;

  -- The frozen monitoring scope can outlive changes to the learner's school.
  -- Some environments have not applied the monitoring migration yet.
  if pg_catalog.to_regclass('public.emr_monitoring_attempts') is not null then
    if exists (select 1 from public.emr_monitoring_attempts where school_id=p_school_id) then
      return 'in_use';
    end if;
  end if;

  if exists (
    select 1 from public.rooms where available_school_ids @> array[p_school_id]
  ) or exists (
    select 1 from public.admin_user_audit where school_id = p_school_id and action <> 'create_school'
  ) or exists (
    select 1
    from pg_catalog.pg_attrdef defaults
    join pg_catalog.pg_attribute attributes
      on attributes.attrelid = defaults.adrelid and attributes.attnum = defaults.adnum
    where attributes.attname = 'school_id'
      and pg_catalog.pg_get_expr(defaults.adbin, defaults.adrelid) = pg_catalog.format('%L::uuid', p_school_id)
  ) then
    return 'in_use';
  end if;

  -- Check restrictive, cascading and set-null foreign keys alike. The
  -- creation audit survives with a null school FK and the ID in after_state.
  for reference_row in
    select distinct namespace.nspname as schema_name, source.relname as table_name, column_info.attname as column_name
    from pg_catalog.pg_constraint fk
    join pg_catalog.pg_class source on source.oid = fk.conrelid
    join pg_catalog.pg_namespace namespace on namespace.oid = source.relnamespace
    join pg_catalog.pg_attribute column_info
      on column_info.attrelid = fk.conrelid and column_info.attnum = any(fk.conkey)
    join pg_catalog.pg_attribute referenced_column
      on referenced_column.attrelid = fk.confrelid
      and referenced_column.attnum = fk.confkey[array_position(fk.conkey, column_info.attnum)]
    where fk.contype = 'f'
      and fk.confrelid = 'public.schools'::regclass
      and referenced_column.attname = 'id'
      and not (
        fk.conrelid = 'public.admin_user_audit'::regclass and column_info.attname = 'school_id' and fk.confdeltype = 'n'
      )
  loop
    execute pg_catalog.format(
      'select exists (select 1 from %I.%I where %I = $1)',
      reference_row.schema_name, reference_row.table_name, reference_row.column_name
    ) into is_referenced using p_school_id;
    if is_referenced then
      return 'in_use';
    end if;
  end loop;

  delete from public.schools where id = p_school_id;
  if not found or exists (select 1 from public.schools where id=p_school_id) then
    raise exception 'School removal could not be verified.' using errcode='23514';
  end if;
  insert into public.admin_user_audit (
    actor_user_id, email, action, school_id, before_state
  ) values (
    p_actor_id, target_school.name, 'delete_school', null, pg_catalog.to_jsonb(target_school)
  );
  if not found then
    raise exception 'Missing school removal audit.' using errcode='23514';
  end if;
  return 'deleted';
end;
$$;

revoke all on function public.delete_unused_school(uuid, uuid, text, text) from public, authenticated, anon;
grant execute on function public.delete_unused_school(uuid, uuid, text, text) to service_role;

revoke delete on public.schools from public, authenticated, anon;

-- A room availability list is not a foreign key. Validate newly added schools
-- so an editor with an old list cannot reintroduce a deleted school.
create or replace function public.check_room_availability_school_refs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  previous_schools uuid[];
  added_school uuid;
begin
  if tg_op = 'UPDATE' then
    previous_schools := old.available_school_ids;
  end if;

  for added_school in
    select distinct entry.school_id
    from unnest(new.available_school_ids) as entry(school_id)
    where entry.school_id is not null
      and not exists (
        select 1
        from unnest(previous_schools) as prior(school_id)
        where prior.school_id = entry.school_id
      )
    order by entry.school_id
  loop
    perform 1 from public.schools where id = added_school for key share;
    if not found then
      raise exception 'A school selected for this room no longer exists.' using errcode = '23503';
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function public.check_room_availability_school_refs() from public, anon, authenticated;
drop trigger if exists check_room_availability_school_refs on public.rooms;
create trigger check_room_availability_school_refs
  before insert or update of available_school_ids on public.rooms
  for each row execute function public.check_room_availability_school_refs();
