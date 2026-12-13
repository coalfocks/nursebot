-- Rollback for 20261212140000_emr_monitoring_server_state.sql (kept out of the migrations folder on purpose).
drop function if exists public.emr_monitoring_harness_cas_fetal(uuid, uuid, jsonb, jsonb);
drop function if exists public.emr_monitoring_harness_list(uuid);
drop function if exists public.emr_monitoring_harness_state(uuid, uuid);
drop function if exists public.emr_monitoring_save_config(uuid, bigint, jsonb, integer);
drop function if exists public.emr_monitoring_get_config(uuid, bigint);
drop function if exists public.emr_monitoring_list_rooms(uuid);
drop function if exists public.emr_monitoring_open_attempt(uuid, uuid);
drop function if exists public.emr_monitoring_settle(uuid);
drop function if exists public.emr_monitoring_is_super_admin(uuid);
drop table if exists public.emr_monitoring_attempts;
drop table if exists public.emr_monitoring_room_configs;
