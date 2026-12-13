-- EMR Monitoring: a read that overlaps an uncommitted completion waits for it, then serves the committed view.
--
-- Before: emr_monitoring_open_attempt (behind /meta and /window) read the assignment and the attempt without any row lock.
-- While a completion UPDATE (status -> completed, completed_at, and the 20261212230000 trigger setting ended_at) was still
-- uncommitted, a concurrent read saw the old in_progress state, served the live clock and so one or more samples past the
-- completed_at that became visible a moment later. The next read (after commit) was settled and shorter.
--
-- After: before settling, open_attempt takes FOR SHARE on the caller's own assignment row
-- (where id = p_assignment and student_id = p_user). FOR SHARE conflicts with the UPDATE's row lock, so:
--   * a read that starts while a completion (or a Case Start) is uncommitted waits for it; once it commits, the read sees
--     the committed row (ended_at = completed_at) and serves exactly what any later read serves;
--   * if that completion rolls back, the read proceeds against the still in_progress assignment (live clock, no settle);
--   * a read that finished before the completion UPDATE took its row lock can only have served data up to its own
--     clock_timestamp(), which is earlier than that lock. (completed_at is the completing transaction's now(), i.e. its
--     start, so a read inside that transaction's lifetime but before its UPDATE may have shown up to the read's own clock.
--     That read was correct for the moment it ran and is inherent; every read after the UPDATE is settled.)
-- The Super Admin harness reads (harness_state, harness_cas_fetal) take the same lock for the same reason.
--
-- Isolation: role and school are checked from the caller's profile first; the lock is only attempted for an allowed role, and
-- only on a row whose student_id is the caller, so nobody can wait on (or time) someone else's assignment. Every denial is
-- still the same 'forbidden' (42501) with no lock taken.
--
-- LOCK ORDER (everywhere): assignment row (student_room_assignments) -> attempt row (emr_monitoring_attempts).
--   * completion / Case Start: the UPDATE locks the assignment row, then its AFTER trigger updates/inserts the attempt row;
--   * open_attempt / harness_state / harness_cas_fetal: FOR SHARE on the assignment row, then settle/CAS on the attempt row;
--   * emr_monitoring_settle (and harness_list, which only calls it) locks the attempt row only and never waits on an
--     assignment row lock (UPDATE ... FROM does not lock the joined row), so it cannot close a cycle;
--   * emr_monitoring_save_config locks only the room config row; the Case Start trigger reads that row without a lock.
-- Never lock an attempt row and then the assignment row in one transaction.
--
-- The lock needs a read-write transaction (row locks are refused in read-only ones): call these over POST /rpc, as the
-- monitoring gateway does, not GET.
--
-- Run on a disposable database first. Not applied to any shared database by this change.

create or replace function public.emr_monitoring_open_attempt(p_user uuid, p_assignment uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare
  a record; p record; att public.emr_monitoring_attempts; elapsed double precision;
begin
  select role, school_id into p from public.profiles where id = p_user;
  if p.role is null or p.school_id is null or p.role not in ('student', 'test_user') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Only the caller's own row is ever locked. Waits for an uncommitted completion / Case Start on it, then sees the result.
  select id, student_id, school_id into a from public.student_room_assignments
   where id = p_assignment and student_id = p_user
     for share;
  if a.id is null or a.school_id is distinct from p.school_id then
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

-- Test harness (Super Admin only): same lock first, so a pending completion is never reported as still running.
create or replace function public.emr_monitoring_harness_state(p_user uuid, p_assignment uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare att public.emr_monitoring_attempts;
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  perform 1 from public.student_room_assignments where id = p_assignment for share;
  att := public.emr_monitoring_settle(p_assignment);
  if att.assignment_id is null then return null; end if;
  return jsonb_build_object('config', att.frozen_config, 'fetalState', att.fetal_state, 'ended', att.ended_at is not null,
    'elapsedSec', greatest(0, extract(epoch from (coalesce(att.ended_at, clock_timestamp()) - att.started_at))));
end;
$$;

-- Compare-and-set. An attempt that has ended takes no more events: the late event is refused, the saved state is untouched.
create or replace function public.emr_monitoring_harness_cas_fetal(p_user uuid, p_assignment uuid, p_from jsonb, p_to jsonb)
returns boolean
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare att public.emr_monitoring_attempts; n integer;
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  perform 1 from public.student_room_assignments where id = p_assignment for share;
  att := public.emr_monitoring_settle(p_assignment);
  if att.assignment_id is not null and att.ended_at is not null then raise exception 'attempt_ended'; end if;
  update public.emr_monitoring_attempts set fetal_state = p_to where assignment_id = p_assignment and ended_at is null and fetal_state = p_from;
  get diagnostics n = row_count;
  return n = 1;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['emr_monitoring_open_attempt(uuid, uuid)', 'emr_monitoring_harness_state(uuid, uuid)', 'emr_monitoring_harness_cas_fetal(uuid, uuid, jsonb, jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
