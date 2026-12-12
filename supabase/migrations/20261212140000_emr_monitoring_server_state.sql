-- EMR Monitoring: server-held authoring, frozen per-attempt settings and the attempt clock.
--
-- Additive only: two new tables and service-role-only functions. Nothing here changes an existing table, policy or function.
-- Learners never read these tables. They talk to the monitoring API, which authenticates the user and then calls the
-- functions below with the verified user id; every function re-checks role, school and assignment itself.
--
--   emr_monitoring_room_configs  one authored config per room (Super Admin edits it through the API)
--   emr_monitoring_attempts      one row per assignment, created the first time the learner opens Monitoring:
--                                the config as it was at that moment (frozen) and the server clock start.
--
-- Lifecycle (an attempt follows its assignment):
--   * no attempt is created before the assignment is open (sandbox assignments are always open; others need window_start
--     and effective_date to have passed) or once it is completed, and only for assigned / in_progress / bedside;
--   * when the assignment is completed the clock stops at its completed_at (never later than "now", never before the start),
--     the history up to that second stays readable, and fetal test events are refused.
--
-- Run on a disposable database first. Not applied to any shared database by this change.

create table if not exists public.emr_monitoring_room_configs (
  room_id bigint primary key references public.rooms(id) on delete cascade,
  config jsonb not null check (jsonb_typeof(config) = 'object'),
  config_version integer not null default 1 check (config_version >= 1),
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

create table if not exists public.emr_monitoring_attempts (
  assignment_id uuid primary key references public.student_room_assignments(id) on delete cascade,
  student_id uuid not null references public.profiles(id),
  school_id uuid not null,
  room_id bigint not null references public.rooms(id) on delete cascade,
  -- The settings this attempt runs on. Copied once; later edits to the room config never reach it.
  frozen_config jsonb not null check (jsonb_typeof(frozen_config) = 'object'),
  frozen_config_version integer not null,
  -- Server clock. Set once, never client-supplied, never rewritten.
  started_at timestamptz not null default now(),
  -- Set once, when the assignment is found completed: the clock stops here and never moves again. The trace up to this
  -- point stays readable; nothing after it is ever produced.
  ended_at timestamptz,
  -- What has happened in this attempt that can start the fetal strip (test harness events; see the API).
  fetal_state jsonb not null default '{"prerequisiteAtSec": null, "orderAtSec": null, "connectedAtSec": null}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.emr_monitoring_room_configs enable row level security;
alter table public.emr_monitoring_attempts enable row level security;
-- No policies: no client role reads or writes these tables directly.
revoke all on public.emr_monitoring_room_configs from public, anon, authenticated;
revoke all on public.emr_monitoring_attempts from public, anon, authenticated;

create or replace function public.emr_monitoring_is_super_admin(p_user uuid)
returns boolean
language sql stable security definer set search_path = pg_catalog, public
as $$ select exists (select 1 from public.profiles where id = p_user and role = 'super_admin') $$;

-- Stops an attempt's clock when its assignment is completed. Idempotent: once ended_at is set it never changes. Internal helper.
create or replace function public.emr_monitoring_settle(p_assignment uuid)
returns public.emr_monitoring_attempts
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare att public.emr_monitoring_attempts;
begin
  update public.emr_monitoring_attempts t
     set ended_at = least(clock_timestamp(), greatest(t.started_at, coalesce(a.completed_at, clock_timestamp())))
    from public.student_room_assignments a
   where a.id = t.assignment_id and t.assignment_id = p_assignment and t.ended_at is null and a.status = 'completed';
  select * into att from public.emr_monitoring_attempts where assignment_id = p_assignment;
  return att;
end;
$$;

-- Learner entry point. Returns the frozen settings and the server-side elapsed seconds, creating the attempt on first use.
-- A learner can only open an assignment that is theirs, in the school on their profile. Anything else is the same
-- "forbidden", so a caller cannot tell whether another school's assignment exists.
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

-- Super Admin authoring.
create or replace function public.emr_monitoring_list_rooms(p_user uuid)
returns table (room_id bigint, room_number text, has_config boolean, config_version integer, enabled boolean)
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  return query
    select r.id, r.room_number::text, c.room_id is not null, c.config_version, coalesce((c.config ->> 'enabled')::boolean, false)
    from public.rooms r left join public.emr_monitoring_room_configs c on c.room_id = r.id
    order by r.id;
end;
$$;

create or replace function public.emr_monitoring_get_config(p_user uuid, p_room_id bigint)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
declare c record;
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  select config, config_version into c from public.emr_monitoring_room_configs where room_id = p_room_id;
  if not found then return jsonb_build_object('config', null, 'version', 0); end if;
  return jsonb_build_object('config', c.config, 'version', c.config_version);
end;
$$;

-- Optimistic save: the caller says which version it edited. Existing attempts keep their frozen copy.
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

-- Test harness (Super Admin only): read and compare-and-set the fetal event state of one attempt.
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

-- Test harness (Super Admin only): which attempts exist, to pick one to send synthetic fetal events to.
create or replace function public.emr_monitoring_harness_list(p_user uuid)
returns table (assignment_id uuid, learner_name text, school_name text, room_id bigint, room_number text, assignment_status text, started_at timestamptz, ended boolean, elapsed_sec double precision, fetal_start text, fetal_enabled boolean, fetal_state jsonb)
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare r record;
begin
  if not public.emr_monitoring_is_super_admin(p_user) then raise exception 'forbidden' using errcode = '42501'; end if;
  for r in select t.assignment_id as id from public.emr_monitoring_attempts t loop perform public.emr_monitoring_settle(r.id); end loop;
  return query
    select t.assignment_id, pr.full_name, sc.name, t.room_id, rm.room_number::text, asg.status::text, t.started_at, t.ended_at is not null,
           greatest(0, extract(epoch from (coalesce(t.ended_at, clock_timestamp()) - t.started_at)))::double precision,
           coalesce(t.frozen_config ->> 'fetalStart', 'connected'),
           coalesce((t.frozen_config ->> 'fetalChannelsEnabled')::boolean, false),
           t.fetal_state
    from public.emr_monitoring_attempts t
    join public.profiles pr on pr.id = t.student_id
    left join public.schools sc on sc.id = t.school_id
    join public.rooms rm on rm.id = t.room_id
    join public.student_room_assignments asg on asg.id = t.assignment_id
    order by t.started_at desc;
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
  foreach f in array array[
    'emr_monitoring_is_super_admin(uuid)', 'emr_monitoring_settle(uuid)', 'emr_monitoring_open_attempt(uuid, uuid)', 'emr_monitoring_list_rooms(uuid)',
    'emr_monitoring_get_config(uuid, bigint)', 'emr_monitoring_save_config(uuid, bigint, jsonb, integer)',
    'emr_monitoring_harness_state(uuid, uuid)', 'emr_monitoring_harness_list(uuid)', 'emr_monitoring_harness_cas_fetal(uuid, uuid, jsonb, jsonb)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
