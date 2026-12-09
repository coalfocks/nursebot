-- NOT APPLIED. Requires Cole's approval before it is run against any shared DB.
-- Rollback: supabase/rollbacks/20261209200000_learning_library_student_practice.rollback.sql
--
-- Lets STANDARD learners (profiles.role = 'student') start or resume a sandbox
-- practice attempt for a Learning Library video, through ONE server function
-- that pins the manual MAR snapshot in the same transaction as the assignment.
--
-- Purely additive:
--   * new table  learning_library_practice_rooms     (explicit video -> room approval registry; ships EMPTY)
--   * new table  learning_library_practice_attempts  (server-written practice marker)
--   * new RLS    SELECT policy on walkthrough_videos for videos inside a published student/both course
--   * new funcs  list_learning_library_practice(), start_learning_library_practice(uuid, uuid),
--                learning_library_practice_attempt(uuid), and internal learning_library_practice_room(uuid, uuid)
-- Not touched: student_room_assignments columns/policies/triggers, every existing
-- function (create_test_user_assignment_with_manual_snapshot, get_mar_eligible_case_version,
-- can_launch_configured_student_sandbox, manual_mar_snapshot_new_assignment, ...),
-- the Test Room course and its videos, walkthrough_sandbox_launches.
--
-- Nothing becomes practicable until a reviewed data script inserts ENABLED rows
-- into learning_library_practice_rooms (see supabase/scripts/).

---------------------------------------------------------------------------
-- 1. Approval registry: which room (if any) a video's practice action opens.
---------------------------------------------------------------------------
create table public.learning_library_practice_rooms (
  video_id uuid primary key,
  room_id bigint not null references public.rooms(id) on delete cascade,
  audience text not null default 'student' check (audience = 'student'),
  enabled boolean not null default false,
  approved_by text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.learning_library_practice_rooms is
  'Explicit approval: a standard learner may self-start a sandbox practice attempt in room_id from the Learning Library video video_id. Managed only by reviewed SQL (no client grants).';

alter table public.learning_library_practice_rooms enable row level security;
revoke all on table public.learning_library_practice_rooms from public, anon, authenticated;

---------------------------------------------------------------------------
-- 2. Practice marker. Written only by start_learning_library_practice().
--    student_room_assignments.is_sandbox is NOT a sufficient marker: learners
--    hold UPDATE on their own assignment rows ("Students update own
--    assignments" + table grants), so they could flip is_sandbox on a formal
--    case. This row cannot be written by any client role.
---------------------------------------------------------------------------
create table public.learning_library_practice_attempts (
  assignment_id uuid primary key references public.student_room_assignments(id) on delete cascade,
  student_id uuid not null,
  video_id uuid not null,
  room_id bigint not null,
  created_at timestamptz not null default now()
);
create index learning_library_practice_attempts_student_room_idx
  on public.learning_library_practice_attempts (student_id, room_id);
comment on table public.learning_library_practice_attempts is
  'Marks a student_room_assignments row as a Learning Library practice attempt created server-side for its own learner. Only these rows may open through the ungated /practice/:assignmentId route.';

alter table public.learning_library_practice_attempts enable row level security;
revoke all on table public.learning_library_practice_attempts from public, anon, authenticated;
grant select on table public.learning_library_practice_attempts to authenticated;
create policy "Learners read own practice markers"
  on public.learning_library_practice_attempts for select to authenticated
  using (student_id = (select auth.uid()));

---------------------------------------------------------------------------
-- 3. Standard learners can read published videos that a published
--    student/both course already lists (the "Student Learning Library Preview"
--    course references Test Room videos whose audience is 'test_room').
--    Additive policy: the test_user policy (audience = 'test_room') and the
--    videos' audience values are unchanged, so the Test Room course is untouched.
---------------------------------------------------------------------------
create policy "published course videos readable by students"
  on public.walkthrough_videos for select to authenticated
  using (
    status = 'published'
    and exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.role = 'student'
    )
    and exists (
      select 1
      from public.walkthrough_course_items item
      join public.walkthrough_courses course
        on course.id = item.course_id and course.version = item.course_version
      where item.video_id = walkthrough_videos.id
        and item.video_version = walkthrough_videos.version
        and course.status = 'published'
        and course.audience in ('student', 'both')
    )
  );

---------------------------------------------------------------------------
-- 4. Eligibility (internal). Returns the approved room for (learner, video)
--    or null. Not executable by any client role.
---------------------------------------------------------------------------
create or replace function public.learning_library_practice_room(p_actor uuid, p_video_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select room.id
  from public.profiles learner
  join public.learning_library_practice_rooms approved
    on approved.video_id = p_video_id
   and approved.enabled = true
   and approved.audience = 'student'
  join public.rooms room on room.id = approved.room_id
  join public.walkthrough_videos video on video.id = approved.video_id
  where learner.id = p_actor
    and learner.role = 'student'
    and learner.school_id is not null
    -- audience: the video is published and listed by a published student/both course
    and video.status = 'published'
    and exists (
      select 1
      from public.walkthrough_course_items item
      join public.walkthrough_courses course
        on course.id = item.course_id and course.version = item.course_version
      where item.video_id = video.id
        and item.video_version = video.version
        and course.status = 'published'
        and course.audience in ('student', 'both')
    )
    -- never Room 00, never archived rooms
    and btrim(room.room_number) <> '00'
    and room.id <> 113
    and room.is_active is not false
    -- same program; school scope as the Test Room sandbox RLS
    -- (can_create_test_room_sandbox_assignment): own school, shared to every
    -- school ('{}'), or explicitly listed. NOT mar_effective_school_allowed,
    -- which also treats available_school_ids IS NULL as shared (Room 00 is null).
    and room.learner_program = learner.learner_program
    and (
      room.school_id = learner.school_id
      or room.available_school_ids = '{}'
      or (room.available_school_ids is not null and learner.school_id = any(room.available_school_ids))
    )
    -- a published manual MAR packet exists for the room's patient
    and room.patient_id is not null
    and exists (
      select 1 from public.manual_mar_packets packet
      where packet.room_id = room.id and packet.patient_id = room.patient_id
    )
    -- never rehearse a formal case the learner currently has open in this room
    and not exists (
      select 1 from public.student_room_assignments formal
      where formal.student_id = learner.id
        and formal.room_id = room.id
        and formal.is_sandbox = false
        and formal.status is distinct from 'completed'
        and formal.completed_at is null
    );
$$;
revoke all on function public.learning_library_practice_room(uuid, uuid) from public, anon, authenticated;

---------------------------------------------------------------------------
-- 5. list_learning_library_practice(): what the caller's Learning Library can
--    show. Standard learners only; other roles get [] (test_user keeps its
--    existing Test Room path).
---------------------------------------------------------------------------
create or replace function public.list_learning_library_practice()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  result jsonb;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'PRACTICE_AUTH_REQUIRED';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'videoId', eligible.video_id,
           'roomId', eligible.room_id,
           'openAttemptId', (
             select a.id
             from public.learning_library_practice_attempts m
             join public.student_room_assignments a on a.id = m.assignment_id
             where m.student_id = actor and m.room_id = eligible.room_id
               and a.student_id = actor and a.is_sandbox = true
               and a.status is distinct from 'completed' and a.completed_at is null
             order by a.created_at desc, a.id desc
             limit 1),
           'completedAttempts', (
             select count(*)
             from public.learning_library_practice_attempts m
             join public.student_room_assignments a on a.id = m.assignment_id
             where m.student_id = actor and m.room_id = eligible.room_id
               and a.student_id = actor
               and (a.status = 'completed' or a.completed_at is not null))
         ) order by eligible.video_id), '[]'::jsonb)
    into result
  from (
    select approved.video_id, public.learning_library_practice_room(actor, approved.video_id) as room_id
    from public.learning_library_practice_rooms approved
    where approved.enabled = true
  ) eligible
  where eligible.room_id is not null;
  return result;
end;
$$;
revoke all on function public.list_learning_library_practice() from public, anon;
grant execute on function public.list_learning_library_practice() to authenticated;

---------------------------------------------------------------------------
-- 6. start_learning_library_practice(video, attempt id)
--    * replay:  p_attempt_id already exists and is the caller's practice
--               attempt for this video -> returned, nothing written.
--    * resume:  newest unfinished practice attempt in the approved room ->
--               returned, nothing written.
--    * create:  otherwise a NEW sandbox assignment (id = p_attempt_id) plus
--               its manual MAR snapshot (AFTER INSERT trigger) plus the
--               practice marker, all in this transaction. If the snapshot is
--               not materialized the whole call raises and rolls back.
--    Never updates or deletes an existing assignment, grade, feedback or snapshot.
---------------------------------------------------------------------------
create or replace function public.start_learning_library_practice(p_video_id uuid, p_attempt_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  learner public.profiles%rowtype;
  target_room bigint;
  room_patient uuid;
  existing public.student_room_assignments%rowtype;
  marker public.learning_library_practice_attempts%rowtype;
  open_id uuid;
  packet public.manual_mar_packets%rowtype;
  snapshot public.manual_mar_assignment_snapshots%rowtype;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'PRACTICE_AUTH_REQUIRED';
  end if;
  if p_video_id is null or p_attempt_id is null then
    raise exception using errcode = '22023', message = 'PRACTICE_REQUEST_INVALID';
  end if;
  select * into learner from public.profiles where id = actor;
  if not found or learner.role <> 'student' then
    raise exception using errcode = '42501', message = 'PRACTICE_STUDENT_REQUIRED';
  end if;

  -- One start per learner+video at a time (double clicks, two tabs).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('llp:' || actor::text || ':' || p_video_id::text, 0));

  -- Replay of a previous (possibly lost-response) call with the same id.
  select * into existing from public.student_room_assignments where id = p_attempt_id;
  if found then
    select * into marker from public.learning_library_practice_attempts where assignment_id = p_attempt_id;
    if existing.student_id is distinct from actor or not found
       or marker.student_id is distinct from actor or marker.video_id is distinct from p_video_id then
      -- Same message whether the id belongs to someone else or is a formal case: leaks nothing.
      raise exception using errcode = '42501', message = 'PRACTICE_ATTEMPT_MISMATCH';
    end if;
    return jsonb_build_object('assignmentId', existing.id, 'roomId', existing.room_id,
      'created', false, 'resumed', false, 'replayed', true);
  end if;

  target_room := public.learning_library_practice_room(actor, p_video_id);
  if target_room is null then
    raise exception using errcode = '42501', message = 'PRACTICE_NOT_AVAILABLE';
  end if;

  -- Resume the newest unfinished practice attempt in this room.
  select a.id into open_id
  from public.learning_library_practice_attempts m
  join public.student_room_assignments a on a.id = m.assignment_id
  where m.student_id = actor and m.room_id = target_room
    and a.student_id = actor and a.is_sandbox = true
    and a.status is distinct from 'completed' and a.completed_at is null
  order by a.created_at desc, a.id desc
  limit 1;
  if open_id is not null then
    return jsonb_build_object('assignmentId', open_id, 'roomId', target_room,
      'created', false, 'resumed', true, 'replayed', false);
  end if;

  -- New attempt: pin the same packet get_mar_eligible_case_version would pick.
  select patient_id into room_patient from public.rooms where id = target_room for share;
  select * into packet
  from public.manual_mar_packets
  where room_id = target_room and patient_id = room_patient
  order by updated_at desc, revision desc
  limit 1;
  if not found then
    raise exception using errcode = '42501', message = 'PRACTICE_NOT_AVAILABLE';
  end if;

  -- effective_date / window_start stay null: sandbox attempts are always open
  -- (assignmentWindow.ts) and process-effective-assignments only notifies rows
  -- with a recent effective_date, so no SMS is sent for practice.
  insert into public.student_room_assignments(
    id, student_id, room_id, assigned_by, status, is_sandbox, school_id,
    learner_program, case_key_version
  ) values (
    p_attempt_id, actor, target_room::integer, actor, 'assigned', true, learner.school_id,
    learner.learner_program, packet.case_version
  );

  select * into snapshot from public.manual_mar_assignment_snapshots where assignment_id = p_attempt_id;
  if not found
     or snapshot.patient_id is distinct from room_patient
     or snapshot.room_id is distinct from target_room::integer
     or snapshot.case_version is distinct from packet.case_version
     or snapshot.source_packet_id is distinct from packet.id
     or snapshot.packet_revision is distinct from packet.revision
     or snapshot.events is distinct from packet.events then
    raise exception using errcode = 'P0001', message = 'PRACTICE_SNAPSHOT_NOT_MATERIALIZED';
  end if;

  insert into public.learning_library_practice_attempts(assignment_id, student_id, video_id, room_id)
  values (p_attempt_id, actor, p_video_id, target_room);

  return jsonb_build_object('assignmentId', p_attempt_id, 'roomId', target_room,
    'created', true, 'resumed', false, 'replayed', false,
    'caseVersion', snapshot.case_version, 'packetRevision', snapshot.packet_revision);
end;
$$;
revoke all on function public.start_learning_library_practice(uuid, uuid) from public, anon;
grant execute on function public.start_learning_library_practice(uuid, uuid) to authenticated;

---------------------------------------------------------------------------
-- 7. learning_library_practice_attempt(id): used by the /practice route guard.
--    True only for the caller's own, marked, sandbox attempt whose room still
--    matches the marker. Formal assignments always return false.
---------------------------------------------------------------------------
create or replace function public.learning_library_practice_attempt(p_assignment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.learning_library_practice_attempts m
    join public.student_room_assignments a on a.id = m.assignment_id
    where m.assignment_id = p_assignment_id
      and m.student_id = (select auth.uid())
      and a.student_id = (select auth.uid())
      and a.is_sandbox = true
      and a.room_id = m.room_id
  );
$$;
revoke all on function public.learning_library_practice_attempt(uuid) from public, anon;
grant execute on function public.learning_library_practice_attempt(uuid) to authenticated;
