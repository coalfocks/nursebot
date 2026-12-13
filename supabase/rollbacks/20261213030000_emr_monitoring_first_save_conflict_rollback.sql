-- Rollback of 20261213030000: restores the emr_monitoring_save_config body from 20261212140000 exactly. No data changes.
create or replace function public.emr_monitoring_save_config(p_user uuid, p_room_id bigint, p_config jsonb, p_expected_version integer)
returns integer
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare cur integer; nxt integer;
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.rooms where id = p_room_id) then raise exception 'room_not_found'; end if;
  if p_config is null or jsonb_typeof(p_config) <> 'object' then raise exception 'invalid_config' using errcode = '22023'; end if;
  select config_version into cur from public.emr_monitoring_room_configs where room_id = p_room_id for update;
  if not found then
    if coalesce(p_expected_version, 0) <> 0 then raise exception 'version_conflict'; end if;
    insert into public.emr_monitoring_room_configs (room_id, config, config_version, updated_by) values (p_room_id, p_config, 1, p_user);
    return 1;
  end if;
  if cur <> coalesce(p_expected_version, -1) then raise exception 'version_conflict'; end if;
  nxt := cur + 1;
  update public.emr_monitoring_room_configs set config = p_config, config_version = nxt, updated_by = p_user, updated_at = now() where room_id = p_room_id;
  return nxt;
end;
$$;

revoke all on function public.emr_monitoring_save_config(uuid, bigint, jsonb, integer) from public, anon, authenticated;
grant execute on function public.emr_monitoring_save_config(uuid, bigint, jsonb, integer) to service_role;
