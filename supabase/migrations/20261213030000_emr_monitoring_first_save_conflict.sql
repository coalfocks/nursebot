-- EMR Monitoring: two Super Admins saving the FIRST-EVER config for a room at the same instant.
--
-- Before: both callers found no row (SELECT ... FOR UPDATE locks nothing when there is no row), both INSERTed, and the
-- loser failed with unique_violation 23505, which the API reported as a 500.
-- After: the first save inserts with ON CONFLICT DO NOTHING. The loser's insert waits for the winner, then inserts
-- nothing and raises the same 'version_conflict' as a stale version (API: 409, same body). If the winner rolls back, the
-- waiting insert proceeds normally. Every other path (authorization, room check, validation, update with
-- compare-and-set, return value) is unchanged. No data is read or written by this migration; it only replaces one
-- function body. Forward-only, re-runnable. Rollback: supabase/rollbacks/20261213030000_emr_monitoring_first_save_conflict_rollback.sql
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
    insert into public.emr_monitoring_room_configs (room_id, config, config_version, updated_by) values (p_room_id, p_config, 1, p_user)
      on conflict (room_id) do nothing;
    -- Someone else created the room's first config while we were deciding: our draft was based on "no config".
    if not found then raise exception 'version_conflict'; end if;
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
