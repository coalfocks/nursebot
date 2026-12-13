-- Rollback for 20261213010000_emr_monitoring_read_waits_for_completion.sql (kept out of the migrations folder on purpose).
-- Restores emr_monitoring_open_attempt as of 20261212230000 and emr_monitoring_harness_state / emr_monitoring_harness_cas_fetal
-- as of 20261212140000 (no assignment row lock; reads can again overlap an uncommitted completion).
-- Data is untouched: captured attempt rows, frozen settings and ended_at values are kept.
create or replace function public.emr_monitoring_open_attempt(p_user uuid, p_assignment uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  a record; p record; att public.emr_monitoring_attempts; elapsed double precision;
begin
  select id, student_id, school_id into a from public.student_room_assignments where id = p_assignment;
  select role, school_id into p from public.profiles where id = p_user;
  if a.id is null or p.role is null or p.school_id is null
     or a.student_id is distinct from p_user or a.school_id is distinct from p.school_id
     or p.role not in ('student', 'test_user') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Backstop settle for attempts captured before the completion trigger existed. Never creates a row.
  att := public.emr_monitoring_settle(p_assignment);
  if att.assignment_id is null then
    return jsonb_build_object('enabled', false);
  end if;

  -- Clock origin is Case Start; never negative (nothing before Case Start), never past completion.
  elapsed := greatest(0, extract(epoch from (coalesce(att.ended_at, clock_timestamp()) - att.started_at)));
  return jsonb_build_object(
    'enabled', true,
    'config', att.frozen_config,
    'configVersion', att.frozen_config_version,
    'fetalState', att.fetal_state,
    'elapsedSec', elapsed,
    'ended', att.ended_at is not null
  );
end;
$$;

revoke all on function public.emr_monitoring_open_attempt(uuid, uuid) from public, anon, authenticated;
grant execute on function public.emr_monitoring_open_attempt(uuid, uuid) to service_role;

create or replace function public.emr_monitoring_harness_state(p_user uuid, p_assignment uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare att public.emr_monitoring_attempts;
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  att := public.emr_monitoring_settle(p_assignment);
  if att.assignment_id is null then return null; end if;
  return jsonb_build_object('config', att.frozen_config, 'fetalState', att.fetal_state, 'ended', att.ended_at is not null,
    'elapsedSec', greatest(0, extract(epoch from (coalesce(att.ended_at, clock_timestamp()) - att.started_at))));
end;
$$;

create or replace function public.emr_monitoring_harness_cas_fetal(p_user uuid, p_assignment uuid, p_from jsonb, p_to jsonb)
returns boolean
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare att public.emr_monitoring_attempts; n integer;
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  att := public.emr_monitoring_settle(p_assignment);
  if att.assignment_id is not null and att.ended_at is not null then raise exception 'attempt_ended'; end if;
  update public.emr_monitoring_attempts set fetal_state = p_to where assignment_id = p_assignment and ended_at is null and fetal_state = p_from;
  get diagnostics n = row_count;
  return n = 1;
end;
$$;
revoke all on function public.emr_monitoring_harness_state(uuid, uuid) from public, anon, authenticated;
grant execute on function public.emr_monitoring_harness_state(uuid, uuid) to service_role;
revoke all on function public.emr_monitoring_harness_cas_fetal(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.emr_monitoring_harness_cas_fetal(uuid, uuid, jsonb, jsonb) to service_role;
