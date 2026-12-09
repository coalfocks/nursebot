-- Minimal disposable fixture for 20261209200000_learning_library_student_practice.sql.
-- Not a production schema. It mirrors, as read (read-only, Management API) from
-- the shared project on 2026-12-09 (Postgres 15.8):
--   * student_room_assignments: the columns the paths touch, table grants
--     (anon/authenticated ALL, as on the shared project), all 8 RLS policies,
--     and the INSERT/UPDATE triggers that fire on creation (program
--     consistency, set school, archived-room check, scenario baseline pin,
--     case timestamps, manual MAR snapshot materialization).
--   * manual_mar_packets / manual_mar_assignment_snapshots (constraints, no
--     client grants), walkthrough videos/courses/items and their student and
--     test_user SELECT policies, walkthrough_sandbox_launches.
--   * function bodies copied from pg_get_functiondef: mar_effective_school_allowed,
--     manual_mar_snapshot_new_assignment, check_room_accepts_new_assignments,
--     enforce_program_track_consistency, set_assignment_school_id,
--     pin_assignment_scenario_baseline, student_room_assignments_case_timestamps,
--     get_mar_eligible_case_version, create_test_user_assignment_with_manual_snapshot,
--     can_create_test_room_sandbox_assignment, can_launch_configured_student_sandbox.
-- Never run this against a shared or production database.
\set ON_ERROR_STOP on

create schema if not exists auth;
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
do $$ begin create role service_role nologin; exception when duplicate_object then null; end $$;
create or replace function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
$$;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;

create table public.profiles (
  id uuid primary key,
  role text not null,
  school_id uuid,
  learner_program text
);
create table public.patients (id uuid primary key);
create table public.rooms (
  id bigint primary key,
  room_number text not null,
  is_active boolean default true,
  school_id uuid not null,
  available_school_ids uuid[],
  learner_program text not null default 'medical',
  patient_id uuid references public.patients(id),
  updated_at timestamptz default now()
);
create table public.student_room_assignments (
  id uuid primary key default gen_random_uuid(),
  student_id uuid not null,
  room_id integer not null references public.rooms(id),
  assigned_by uuid not null,
  status text default 'assigned',
  feedback text,
  grade numeric,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  effective_date timestamptz,
  notification_sent boolean,
  completed_at timestamptz,
  school_id uuid not null default '14122901-c0f8-4b4e-adc7-6d385f3bba76',
  window_start timestamptz,
  window_end timestamptz,
  scenario_baseline jsonb,
  scenario_baseline_version integer,
  learner_program text not null default 'medical',
  case_key_version text,
  is_sandbox boolean not null default false,
  case_started_at timestamptz
);
create table public.manual_mar_packets (
  id uuid primary key default gen_random_uuid(),
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  case_version text not null,
  revision integer not null,
  events jsonb not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.manual_mar_assignment_snapshots (
  id uuid primary key default gen_random_uuid(),
  assignment_id uuid not null unique references public.student_room_assignments(id) on delete cascade,
  source_packet_id uuid,
  patient_id uuid not null references public.patients(id) on delete cascade,
  room_id integer not null references public.rooms(id) on delete cascade,
  case_version text not null,
  packet_revision integer not null check (packet_revision >= 1),
  events jsonb not null check (jsonb_typeof(events) = 'array'),
  content_hash text not null,
  created_by uuid not null,
  created_at timestamptz not null default now()
);
create table public.walkthrough_videos (
  id uuid not null, version integer not null default 1, title text not null default '',
  status text not null, audience text not null, onboarding_eligible boolean not null default true,
  primary key (id, version)
);
create table public.walkthrough_courses (
  id uuid not null, version integer not null default 1, title text not null default '',
  status text not null, audience text not null, is_mandatory boolean not null default false,
  primary key (id, version)
);
create table public.walkthrough_course_items (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null, course_version integer not null,
  video_id uuid not null, video_version integer not null,
  position integer not null, required boolean not null default true
);
create table public.walkthrough_sandbox_launches (
  slug text primary key, room_id bigint references public.rooms(id) on delete restrict,
  enabled boolean not null default false
);

-- Grants as on the shared project.
grant all on public.profiles, public.rooms, public.student_room_assignments, public.walkthrough_videos,
  public.walkthrough_courses, public.walkthrough_course_items, public.walkthrough_sandbox_launches
  to anon, authenticated, service_role;
revoke all on public.manual_mar_assignment_snapshots, public.manual_mar_packets from anon, authenticated;
grant all on public.manual_mar_assignment_snapshots, public.manual_mar_packets to service_role;

-- Function bodies copied verbatim from the shared project (pg_get_functiondef).
CREATE OR REPLACE FUNCTION public.can_create_test_room_sandbox_assignment(requested_student_id uuid, requested_room_id bigint, requested_school_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists (
    select 1
    from public.profiles learner
    join public.rooms room on room.id = requested_room_id
    where learner.id = (select auth.uid())
      and requested_student_id = learner.id
      and learner.role = 'test_user'
      and requested_school_id = learner.school_id
      and coalesce(room.is_active, true) = true
      and (
        room.school_id = learner.school_id
        or room.available_school_ids = '{}'
        or (room.available_school_ids is not null and learner.school_id = any(room.available_school_ids))
      )
      and room.learner_program = learner.learner_program
  );
$function$
;
CREATE OR REPLACE FUNCTION public.can_launch_configured_student_sandbox(requested_student_id uuid, requested_room_id bigint, requested_school_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select exists (
    select 1
    from public.profiles learner
    join public.walkthrough_sandbox_launches launch
      on launch.room_id = requested_room_id
     and launch.slug = 'practice-room-00'
     and launch.enabled = true
    join public.rooms room on room.id = launch.room_id
    where learner.id = (select auth.uid())
      and requested_student_id = learner.id
      and learner.role = 'student'
      and requested_school_id = learner.school_id
      and coalesce(room.is_active, true) = true
      and room.learner_program = learner.learner_program
  );
$function$
;
CREATE OR REPLACE FUNCTION public.check_room_accepts_new_assignments()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  room_is_active boolean;
begin
  if tg_op = 'UPDATE' and new.room_id is not distinct from old.room_id then
    return new;
  end if;

  select is_active into room_is_active
  from public.rooms
  where id = new.room_id
  for share;

  if room_is_active is false then
    raise exception using errcode = '23514', message = 'Archived rooms cannot receive new assignments.';
  end if;

  -- The existing foreign key checks whether the room exists.
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.create_test_user_assignment_with_manual_snapshot(p_assignment_id uuid, p_room_id integer, p_case_version text, p_effective_date timestamp with time zone, p_window_start timestamp with time zone, p_window_end timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor uuid := auth.uid();
  actor_role text;
  actor_school uuid;
  room_school uuid;
  available_schools uuid[];
  room_patient uuid;
  packet public.manual_mar_packets%rowtype;
  existing public.student_room_assignments%rowtype;
  snapshot public.manual_mar_assignment_snapshots%rowtype;
begin
  if actor is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select role, school_id into actor_role, actor_school from public.profiles where id = actor;
  if actor_role <> 'test_user' then raise exception 'MAR_TEST_USER_REQUIRED'; end if;
  if p_assignment_id is null or p_room_id is null or nullif(btrim(p_case_version), '') is null then
    raise exception 'MAR_ASSIGNMENT_ENVELOPE_INVALID';
  end if;
  select patient_id, school_id, available_school_ids
    into room_patient, room_school, available_schools
    from public.rooms where id = p_room_id for share;
  if room_patient is null then raise exception 'MAR_ROOM_NOT_FOUND'; end if;
  if not public.mar_effective_school_allowed(room_school, available_schools, actor_school) then
    raise exception 'MAR_TEST_ROOM_SCOPE_MISMATCH';
  end if;
  select * into existing from public.student_room_assignments where id = p_assignment_id for update;
  if found then
    if existing.student_id is distinct from actor
      or existing.assigned_by is distinct from actor
      or existing.room_id is distinct from p_room_id
      or existing.school_id is distinct from actor_school
      or existing.case_key_version is distinct from p_case_version
      or existing.is_sandbox is not true
      or existing.effective_date is distinct from p_effective_date
      or existing.window_start is distinct from p_window_start
      or existing.window_end is distinct from p_window_end then
      raise exception 'MAR_TEST_ASSIGNMENT_RETRY_MISMATCH';
    end if;

    -- Replay is anchored to the assignment's immutable snapshot. The manual
    -- packet is mutable authoring state and may legitimately have advanced
    -- since this assignment was created. Do not compare a frozen assignment
    -- to the current packet revision on retry.
    select * into snapshot from public.manual_mar_assignment_snapshots where assignment_id = p_assignment_id;
    if not found then raise exception 'MAR_MANUAL_SNAPSHOT_NOT_MATERIALIZED'; end if;
    if snapshot.patient_id is distinct from room_patient
      or snapshot.room_id is distinct from p_room_id
      or snapshot.case_version is distinct from p_case_version then
      raise exception 'MAR_MANUAL_SNAPSHOT_SCOPE_MISMATCH';
    end if;
    return jsonb_build_object(
      'assignmentId', p_assignment_id,
      'caseVersion', snapshot.case_version,
      'source', 'manual_packet',
      'packetRevision', snapshot.packet_revision,
      'eventCount', jsonb_array_length(snapshot.events),
      'contentHash', snapshot.content_hash,
      'replayed', true
    );
  else
    -- Only genuinely new creation reads the current packet revision.
    select * into packet from public.manual_mar_packets
     where patient_id = room_patient and room_id = p_room_id and case_version = p_case_version;
    if not found then raise exception 'MAR_MANUAL_PACKET_NOT_PUBLISHED'; end if;
    insert into public.student_room_assignments(
      id, student_id, room_id, assigned_by, status, effective_date,
      window_start, window_end, is_sandbox, school_id, case_key_version
    ) values (
      p_assignment_id, actor, p_room_id, actor, 'assigned', p_effective_date,
      p_window_start, p_window_end, true, actor_school, p_case_version
    );
  end if;

  select * into snapshot from public.manual_mar_assignment_snapshots where assignment_id = p_assignment_id;
  if not found then raise exception 'MAR_MANUAL_SNAPSHOT_NOT_MATERIALIZED'; end if;
  if snapshot.patient_id is distinct from room_patient
    or snapshot.room_id is distinct from p_room_id
    or snapshot.case_version is distinct from p_case_version
    or snapshot.source_packet_id is distinct from packet.id
    or snapshot.packet_revision is distinct from packet.revision
    or snapshot.events is distinct from packet.events then
    raise exception 'MAR_MANUAL_SNAPSHOT_SCOPE_MISMATCH';
  end if;
  return jsonb_build_object(
    'assignmentId', p_assignment_id,
    'caseVersion', snapshot.case_version,
    'source', 'manual_packet',
    'packetRevision', snapshot.packet_revision,
    'eventCount', jsonb_array_length(snapshot.events),
    'contentHash', snapshot.content_hash,
    'replayed', existing.id is not null
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.enforce_program_track_consistency()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  room_program text;
  student_program text;
begin
  select learner_program into room_program from public.rooms where id = new.room_id;
  select learner_program into student_program from public.profiles where id = new.student_id;
  if room_program is null or student_program is null or room_program <> student_program then
    raise exception 'Assignment program must match both the room and learner program';
  end if;
  new.learner_program := room_program;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.get_mar_eligible_case_version(p_room_id integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  actor uuid := auth.uid();
  actor_role text;
  actor_school uuid;
  room_school uuid;
  available_schools uuid[];
  room_patient uuid;
  version_name text;
  packet_revision integer;
  event_count integer;
begin
  if actor is null then raise exception 'MAR_AUTH_REQUIRED'; end if;
  select role, school_id into actor_role, actor_school from public.profiles where id = actor;
  if actor_role <> 'test_user' then raise exception 'MAR_TEST_USER_REQUIRED'; end if;
  select patient_id, school_id, available_school_ids
    into room_patient, room_school, available_schools
    from public.rooms where id = p_room_id;
  if room_patient is null then raise exception 'MAR_ROOM_NOT_FOUND'; end if;
  if not public.mar_effective_school_allowed(room_school, available_schools, actor_school) then
    raise exception 'MAR_TEST_ROOM_SCOPE_MISMATCH';
  end if;

  -- The sandbox reader is deliberately sourced from the accepted manual
  -- packet. It must not require the admin-only authored-version publication
  -- RPC and it must not fall back to mutable room authoring.
  select case_version, revision, jsonb_array_length(events)
    into version_name, packet_revision, event_count
    from public.manual_mar_packets
   where room_id = p_room_id and patient_id = room_patient
   order by updated_at desc, revision desc
   limit 1;
  if version_name is null then
    raise exception 'MAR_MANUAL_PACKET_NOT_PUBLISHED';
  end if;
  return jsonb_build_object(
    'caseVersion', version_name,
    'source', 'manual_packet',
    'packetRevision', packet_revision,
    'eventCount', event_count
  );
end;
$function$
;
CREATE OR REPLACE FUNCTION public.manual_mar_snapshot_new_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  packet public.manual_mar_packets%rowtype;
  assignment_case_version text := new.case_key_version;
  room_patient uuid;
begin
  -- Never reinterpret scenario_baseline_version as a manual MAR case key.
  if assignment_case_version is null or btrim(assignment_case_version) = '' then
    return new;
  end if;
  select patient_id into room_patient from public.rooms where id = new.room_id;
  if room_patient is null then return new; end if;
  select * into packet
    from public.manual_mar_packets
   where patient_id = room_patient
     and room_id = new.room_id
     and case_version = assignment_case_version;
  if not found then return new; end if;
  insert into public.manual_mar_assignment_snapshots(
    assignment_id, source_packet_id, patient_id, room_id, case_version,
    packet_revision, events, content_hash, created_by
  ) values (
    new.id, packet.id, room_patient, new.room_id, assignment_case_version,
    packet.revision, packet.events,
    md5(packet.patient_id::text || '|' || packet.room_id::text || '|' || packet.case_version || '|' || packet.revision::text || '|' || packet.events::text),
    packet.created_by
  ) on conflict (assignment_id) do nothing;
  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.mar_effective_school_allowed(p_primary_school uuid, p_available_schools uuid[], p_school uuid)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
AS $function$
  select p_school is not null and (
    p_primary_school = p_school
    or p_available_schools is null
    or cardinality(p_available_schools) = 0
    or p_school = any(p_available_schools)
  )
$function$
;
CREATE OR REPLACE FUNCTION public.pin_assignment_scenario_baseline()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  select to_jsonb(r) - 'updated_at'
    into new.scenario_baseline
  from public.rooms r
  where r.id = new.room_id;

  if new.scenario_baseline is not null and new.scenario_baseline_version is null then
    new.scenario_baseline_version := 1;
  end if;

  return new;
end;
$function$
;
CREATE OR REPLACE FUNCTION public.set_assignment_school_id()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.school_id IS NULL THEN
    SELECT school_id INTO NEW.school_id
    FROM profiles
    WHERE id = NEW.student_id;
  END IF;
  RETURN NEW;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.student_room_assignments_case_timestamps()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  if tg_op = 'INSERT' then
    -- Never trust a client-supplied start.
    new.case_started_at := case when new.status = 'in_progress' then now() else null end;
    return new;
  end if;

  -- Case Start: once set it is immutable; otherwise only the first transition into in_progress sets it (server clock).
  if old.case_started_at is not null then
    new.case_started_at := old.case_started_at;
  elsif new.status = 'in_progress' and old.status is distinct from 'in_progress' then
    new.case_started_at := now();
  else
    new.case_started_at := null;
  end if;

  -- Complete is stamped by the server clock on the first transition into completed. Until now the browser
  -- wrote completed_at from its own clock (ChatInterface.completeAssignment), so Start (server) and Complete
  -- (client) could disagree by clock skew; a client-supplied value is ignored on that transition. This also covers
  -- paths that complete an assignment without sending completed_at at all.
  if new.status = 'completed' and old.status is distinct from 'completed' then
    new.completed_at := now();
  -- Original completion time is preserved: reruns, feedback regeneration, or a repeated completion write
  -- on an already-completed assignment cannot move or clear it. (On prod, 15 completed rows had their
  -- completed_at moved by a second completion on the same row; this stops that.)
  elsif old.status = 'completed' and old.completed_at is not null and new.status = 'completed' then
    new.completed_at := old.completed_at;
  end if;

  return new;
end;
$function$
;

alter table public.student_room_assignments enable row level security;
alter table public.manual_mar_assignment_snapshots enable row level security;
alter table public.walkthrough_videos enable row level security;
alter table public.walkthrough_courses enable row level security;
alter table public.walkthrough_course_items enable row level security;
alter table public.profiles enable row level security;
create policy "fixture profiles readable" on public.profiles for select using (true);

-- student_room_assignments policies (verbatim from pg_policies).
create policy "Admins manage assignments" on public.student_room_assignments for all to public
  using ((auth.role() = 'service_role'::text) OR (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = ANY (ARRAY['school_admin'::text, 'super_admin'::text])) AND ((p.role = 'super_admin'::text) OR (p.school_id = student_room_assignments.school_id))))))
  with check ((auth.role() = 'service_role'::text) OR (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = ANY (ARRAY['school_admin'::text, 'super_admin'::text])) AND ((p.role = 'super_admin'::text) OR (p.school_id = student_room_assignments.school_id))))));
create policy "Students launch configured sandbox assignments" on public.student_room_assignments for insert to authenticated
  with check ((is_sandbox = true) AND public.can_launch_configured_student_sandbox(student_id, (room_id)::bigint, school_id));
create policy "Students update own assignments" on public.student_room_assignments for update to public
  using ((student_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = ANY (ARRAY['student'::text, 'test_user'::text])) AND ((p.school_id = student_room_assignments.school_id) OR (student_room_assignments.school_id IS NULL))))))
  with check ((student_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = ANY (ARRAY['student'::text, 'test_user'::text])) AND ((p.school_id = student_room_assignments.school_id) OR (student_room_assignments.school_id IS NULL))))));
create policy "Students view own assignments" on public.student_room_assignments for select to public
  using (student_id = auth.uid());
create policy "Test users create assignments" on public.student_room_assignments for insert to public
  with check ((student_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = 'test_user'::text) AND ((p.school_id = student_room_assignments.school_id) OR (student_room_assignments.school_id IS NULL))))));
create policy "Test users create sandbox assignments" on public.student_room_assignments for insert to authenticated
  with check ((is_sandbox = true) AND public.can_create_test_room_sandbox_assignment(student_id, (room_id)::bigint, school_id));
create policy "Test users delete own assignments" on public.student_room_assignments for delete to public
  using ((student_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = 'test_user'::text) AND ((p.school_id = student_room_assignments.school_id) OR (student_room_assignments.school_id IS NULL))))));
create policy "Test users update own assignments" on public.student_room_assignments for update to public
  using ((student_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = 'test_user'::text) AND ((p.school_id = student_room_assignments.school_id) OR (student_room_assignments.school_id IS NULL))))))
  with check ((student_id = auth.uid()) AND (EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = auth.uid()) AND (p.role = 'test_user'::text) AND ((p.school_id = student_room_assignments.school_id) OR (student_room_assignments.school_id IS NULL))))));

-- walkthrough_videos student / test_user policies (verbatim).
create policy "published walkthrough videos readable by students" on public.walkthrough_videos for select to authenticated
  using ((EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.role = 'student'::text)))) AND (status = 'published'::text) AND (audience = ANY (ARRAY['student'::text, 'both'::text])));
create policy "published walkthrough videos readable by test users" on public.walkthrough_videos for select to authenticated
  using ((EXISTS ( SELECT 1 FROM profiles p WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND (p.role = 'test_user'::text)))) AND (status = 'published'::text) AND (audience = 'test_room'::text));
create policy "fixture courses readable" on public.walkthrough_courses for select using (true);
create policy "fixture course items readable" on public.walkthrough_course_items for select using (true);


-- Triggers (verbatim from pg_get_triggerdef).
CREATE TRIGGER assignments_program_consistency BEFORE INSERT OR UPDATE OF room_id, student_id, learner_program ON public.student_room_assignments FOR EACH ROW EXECUTE FUNCTION enforce_program_track_consistency();
CREATE TRIGGER assignments_set_school_id BEFORE INSERT OR UPDATE ON public.student_room_assignments FOR EACH ROW WHEN ((new.school_id IS NULL)) EXECUTE FUNCTION set_assignment_school_id();
CREATE TRIGGER check_room_accepts_new_assignments BEFORE INSERT OR UPDATE OF room_id ON public.student_room_assignments FOR EACH ROW EXECUTE FUNCTION check_room_accepts_new_assignments();
CREATE TRIGGER manual_mar_snapshot_assignment_insert AFTER INSERT ON public.student_room_assignments FOR EACH ROW EXECUTE FUNCTION manual_mar_snapshot_new_assignment();
CREATE TRIGGER pin_assignment_scenario_baseline BEFORE INSERT ON public.student_room_assignments FOR EACH ROW EXECUTE FUNCTION pin_assignment_scenario_baseline();
CREATE TRIGGER student_room_assignments_case_timestamps BEFORE INSERT OR UPDATE ON public.student_room_assignments FOR EACH ROW EXECUTE FUNCTION student_room_assignments_case_timestamps();
