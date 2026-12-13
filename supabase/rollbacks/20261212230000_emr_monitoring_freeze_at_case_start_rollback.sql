-- Rollback for 20261212230000_emr_monitoring_freeze_at_case_start.sql (kept out of the migrations folder on purpose).
-- Drops the Case Start capture trigger and restores the 20261212140000 emr_monitoring_open_attempt (capture on first open).
-- Attempt rows already captured are kept.
drop trigger if exists emr_monitoring_capture_at_case_start on public.student_room_assignments;
drop function if exists public.emr_monitoring_capture_at_case_start();
create or replace function public.emr_monitoring_open_attempt(p_user uuid, p_assignment uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  a record; p record; cfg record; att public.emr_monitoring_attempts; elapsed double precision;
begin
  select id, student_id, school_id, room_id, case_started_at, status, is_sandbox, window_start, effective_date, completed_at
    into a from public.student_room_assignments where id = p_assignment;
  select role, school_id into p from public.profiles where id = p_user;
  if a.id is null or p.role is null or p.school_id is null
     or a.student_id is distinct from p_user or a.school_id is distinct from p.school_id
     or p.role not in ('student', 'test_user') then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  att := public.emr_monitoring_settle(p_assignment);
  if att.assignment_id is null then
    -- A new attempt starts only while the assignment is live: not completed, not before it opens.
    if a.status is null or a.status not in ('assigned', 'in_progress', 'bedside') then
      return jsonb_build_object('enabled', false);
    end if;
    if coalesce(a.is_sandbox, false) is not true
       and ((a.window_start is not null and a.window_start > clock_timestamp()) or (a.effective_date is not null and a.effective_date > clock_timestamp())) then
      return jsonb_build_object('enabled', false);
    end if;
    select * into cfg from public.emr_monitoring_room_configs where room_id = a.room_id;
    if cfg.room_id is null or coalesce((cfg.config ->> 'enabled')::boolean, false) is not true then
      return jsonb_build_object('enabled', false);
    end if;
    insert into public.emr_monitoring_attempts (assignment_id, student_id, school_id, room_id, frozen_config, frozen_config_version, started_at)
    values (a.id, a.student_id, a.school_id, a.room_id, cfg.config, cfg.config_version, coalesce(a.case_started_at, clock_timestamp()))
    on conflict (assignment_id) do nothing;
    att := public.emr_monitoring_settle(p_assignment);
  end if;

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
