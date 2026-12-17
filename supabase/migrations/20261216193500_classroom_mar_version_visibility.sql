-- Limit the classroom version lookup to rooms visible in the patient directory.
-- The shared test-room helper and existing assignment readers keep their contracts.
begin;

create or replace function public.get_mar_published_case_version(p_room_id integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  actor_school uuid;
  room_school uuid;
  available_schools uuid[];
  result jsonb;
begin
  if actor is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select p.role, p.school_id into actor_role, actor_school
    from public.profiles p where p.id = actor;
  if actor_role is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  if actor_role not in ('school_admin', 'super_admin') then
    raise exception 'MAR_ADMIN_REQUIRED';
  end if;

  select r.school_id, r.available_school_ids into room_school, available_schools
    from public.rooms r where r.id = p_room_id;
  if room_school is null then raise exception 'MAR_ROOM_NOT_FOUND'; end if;

  -- NULL is private to the owner. An empty array means all schools.
  if actor_role = 'school_admin' and public.admin_patients_room_visible_to_school(
    room_school, available_schools, actor_school
  ) is not true then
    raise exception 'MAR_SCHOOL_SCOPE_MISMATCH';
  end if;

  select jsonb_build_object(
    'caseVersion', v.case_version,
    'contentHash', v.content_hash,
    'orderCount', jsonb_array_length(v.order_snapshot),
    'eventCount', jsonb_array_length(v.event_snapshot)
  ) into result
  from public.mar_authored_case_versions v
  where v.room_id = p_room_id
  order by v.created_at desc, v.case_version desc
  limit 1;
  return coalesce(result, '{}'::jsonb);
end;
$$;

revoke all on function public.get_mar_published_case_version(integer) from public, anon;
grant execute on function public.get_mar_published_case_version(integer) to authenticated;
commit;
