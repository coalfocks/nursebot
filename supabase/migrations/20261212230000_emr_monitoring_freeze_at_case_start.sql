-- EMR Monitoring: freeze the settings at the real Case Start, not at the first EMR open.
--
-- Before: emr_monitoring_open_attempt (a read, called when the learner first opened the EMR / monitor) copied the room
-- config into a new attempt. A config saved between Case Start and that first open leaked into the attempt, and a room
-- switched ON mid-case started monitoring mid-case.
--
-- After:
--   * The attempt is captured by an AFTER trigger on student_room_assignments in the same statement that first sets
--     case_started_at (20261120090000_case_started_at: the first transition to in_progress, server clock, set once).
--     It copies the room config only if that config is enabled at that moment; started_at = case_started_at.
--   * Capture happens once: case_started_at is immutable after the first start, and assignment_id is the primary key
--     (insert ... on conflict do nothing), so pause/resume, repeated or concurrent starts never re-capture.
--   * emr_monitoring_open_attempt never creates anything. No captured attempt = "not enabled" for the whole attempt,
--     even if a Super Admin turns the room ON later.
--   * Completion settles the attempt in the same statement (ended_at = completed_at, clamped to [started_at, now]).
--     The lazy settle stays as a backstop for attempts captured before this migration.
--   * Existing attempt rows are kept as they are. No backfill for assignments that never captured.
--
-- Run on a disposable database first. Not applied to any shared database by this change.

do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.student_room_assignments'::regclass
                  and tgname = 'student_room_assignments_case_timestamps' and not tgisinternal) then
    raise exception 'emr monitoring freeze-at-start needs the case_started_at trigger (20261120090000_case_started_at)';
  end if;
end $$;

create or replace function public.emr_monitoring_capture_at_case_start()
returns trigger
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare cfg record;
begin
  -- Case Start: the statement that first sets case_started_at (the case timestamps trigger keeps it set-once).
  if new.case_started_at is not null and (tg_op = 'INSERT' or old.case_started_at is null) then
    select config, config_version into cfg from public.emr_monitoring_room_configs where room_id = new.room_id;
    if found and coalesce((cfg.config ->> 'enabled')::boolean, false) is true then
      insert into public.emr_monitoring_attempts (assignment_id, student_id, school_id, room_id, frozen_config, frozen_config_version, started_at)
      values (new.id, new.student_id, new.school_id, new.room_id, cfg.config, cfg.config_version, new.case_started_at)
      on conflict (assignment_id) do nothing;
    end if;
  end if;

  -- Completion: stop the clock at completed_at.
  if tg_op = 'UPDATE' and new.status = 'completed' and old.status is distinct from 'completed' then
    update public.emr_monitoring_attempts t
       set ended_at = least(clock_timestamp(), greatest(t.started_at, coalesce(new.completed_at, clock_timestamp())))
     where t.assignment_id = new.id and t.ended_at is null;
  end if;
  return null;
end;
$$;

revoke all on function public.emr_monitoring_capture_at_case_start() from public, anon, authenticated;

drop trigger if exists emr_monitoring_capture_at_case_start on public.student_room_assignments;
create trigger emr_monitoring_capture_at_case_start
  after insert or update on public.student_room_assignments
  for each row execute function public.emr_monitoring_capture_at_case_start();

-- Learner entry point, now read-only: returns the attempt captured at Case Start, or "not enabled".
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
