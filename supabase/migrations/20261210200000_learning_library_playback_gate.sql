-- NOT APPLIED. Requires Cole's approval before it is run against any shared DB.
-- Rollback: supabase/rollbacks/20261210200000_learning_library_playback_gate.rollback.sql
-- Contract: docs/learning-library-playback-gate-db.md
--
-- Room 101 Learning Library playback gate. A NEW practice-card attempt requires
-- server-recorded PLAYBACK coverage (>= 95 % AND playback reached the last 2 s)
-- of EVERY current video (required
-- and optional) of the learner's current published Library course, for both
-- standard students and test users. Acknowledgment rows in walkthrough_progress
-- are never read. Resuming an existing attempt is never gated.
-- Durations: the gate fails closed while walkthrough_videos.duration_seconds is
-- NULL. Apply supabase/scripts/20261210_set_library_video_durations.sql WITH
-- this migration.
-- Purely additive:
--   * new tables walkthrough_playback_coverage, learning_library_test_room_attempts
--                (RLS on, no client grants)
--   * new funcs  record_walkthrough_playback(uuid, integer, numeric, numeric),
--                get_walkthrough_playback_progress(),
--                start_learning_library_test_room_practice(uuid) (test_user start/resume;
--                creates through the UNCHANGED create_test_user_assignment_with_manual_snapshot),
--                internal learning_library_playback_videos(uuid),
--                internal learning_library_playback_gate(uuid)
--   * replaced   get_learning_library_practice_card(),
--                start_learning_library_practice_card(uuid) - same signatures,
--                grants and every existing key/error; adds the gate only.
-- Not touched: existing rows of any table, walkthrough_progress/enrollments,
-- student_room_assignments, snapshots, grades, feedback, room prompts,
-- learning_library_practice_attempt() (/practice/:id guard),
-- learning_library_practice_card_room(), create_test_user_assignment_with_manual_snapshot.

---------------------------------------------------------------------------
-- 1. Server-recorded playback coverage. Written only by record_walkthrough_playback().
---------------------------------------------------------------------------
create table public.walkthrough_playback_coverage (
  user_id uuid not null references public.profiles(id) on delete cascade,
  video_id uuid not null,
  video_version integer not null,
  watched_intervals jsonb not null default '[]'::jsonb check (jsonb_typeof(watched_intervals) = 'array'),
  covered_seconds numeric not null default 0 check (covered_seconds >= 0),
  duration_seconds numeric not null check (duration_seconds > 0),
  covered_at timestamptz,
  reached_end_at timestamptz,
  first_reported_at timestamptz not null default now(),
  last_reported_at timestamptz not null default now(),
  primary key (user_id, video_id, video_version)
);
comment on table public.walkthrough_playback_coverage is
  'Server-recorded real playback per learner and video version (merged [start,end] second intervals). Gates new Learning Library practice-card attempts. Written only by record_walkthrough_playback(); no client grants.';
alter table public.walkthrough_playback_coverage enable row level security;
revoke all on table public.walkthrough_playback_coverage from public, anon, authenticated;

---------------------------------------------------------------------------
-- 2. Current videos for a learner (internal). Mirrors StudentWalkthroughVideos:
--    newest published course for the role's audiences, its items at the course
--    version, joined to the published video (id, version). Test users also
--    need the video audience 'test_room' (they read videos by audience).
---------------------------------------------------------------------------
create or replace function public.learning_library_playback_videos(p_actor uuid)
returns table (course_id uuid, course_version integer, video_id uuid, video_version integer,
               item_position integer, required boolean, title text, duration_seconds integer)
language sql
stable
security definer
set search_path = ''
as $$
  with learner as (
    select p.role from public.profiles p
    where p.id = p_actor and p.role in ('student', 'test_user')
  ), course as (
    select c.id, c.version
    from public.walkthrough_courses c, learner
    where c.status = 'published'
      and c.audience = any (case when learner.role = 'test_user' then array['test_room'] else array['student', 'both'] end)
    order by c.updated_at desc, c.id desc, c.version desc
    limit 1
  )
  select course.id, course.version, item.video_id, item.video_version, item.position, item.required,
         video.title, video.duration_seconds
  from course
  cross join learner
  join public.walkthrough_course_items item
    on item.course_id = course.id and item.course_version = course.version
  join public.walkthrough_videos video
    on video.id = item.video_id and video.version = item.video_version
   and video.status = 'published'
   and (learner.role = 'student' or video.audience = 'test_room')
$$;
revoke all on function public.learning_library_playback_videos(uuid) from public, anon, authenticated;

-- {covered, total, complete}; total = 0 is never complete (fail closed).
create or replace function public.learning_library_playback_gate(p_actor uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('covered', count(*) filter (where cov.covered_at is not null),
                            'total', count(*),
                            'complete', count(*) > 0 and count(*) = count(*) filter (where cov.covered_at is not null))
  from (select distinct v.video_id, v.video_version from public.learning_library_playback_videos(p_actor) v) cur
  left join public.walkthrough_playback_coverage cov
    on cov.user_id = p_actor and cov.video_id = cur.video_id and cov.video_version = cur.video_version
$$;
revoke all on function public.learning_library_playback_gate(uuid) from public, anon, authenticated;

---------------------------------------------------------------------------
-- 3. record_walkthrough_playback: one played interval (seconds).
--    Covered = merged coverage >= 95 % of duration AND some accepted report
--    ended within the last 2 s (reached_end_at). Neither is ever unset.
--    Anti-forgery: clamp to [0, duration]; credit <= 30 s per call and
--    <= 2 x wall-clock seconds since the last accepted report (first report:
--    <= 10 s); excess is truncated. Unknown duration fails closed.
---------------------------------------------------------------------------
create or replace function public.record_walkthrough_playback(
  p_video_id uuid, p_video_version integer, p_start numeric, p_end numeric)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  dur integer;
  row_ public.walkthrough_playback_coverage%rowtype;
  allowed numeric;
  s numeric;
  e numeric;
  merged jsonb := '[]'::jsonb;
  cur_s numeric;
  cur_e numeric;
  iv record;
  total numeric := 0;
  reached boolean;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'PLAYBACK_AUTH_REQUIRED';
  end if;
  if p_video_id is null or p_video_version is null or p_start is null or p_end is null
     or p_start = 'NaN'::numeric or p_end = 'NaN'::numeric
     or p_start < 0 or p_end <= p_start or p_end > 1000000 then
    raise exception using errcode = '22023', message = 'PLAYBACK_REQUEST_INVALID';
  end if;
  select v.duration_seconds into dur
  from public.learning_library_playback_videos(actor) v
  where v.video_id = p_video_id and v.video_version = p_video_version
  limit 1;
  if not found then
    raise exception using errcode = '42501', message = 'PLAYBACK_VIDEO_NOT_AVAILABLE';
  end if;
  if dur is null or dur <= 0 then
    raise exception using errcode = 'P0001', message = 'PLAYBACK_DURATION_UNKNOWN';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    'wpc:' || actor::text || ':' || p_video_id::text || ':' || p_video_version::text, 0));
  select * into row_ from public.walkthrough_playback_coverage
  where user_id = actor and video_id = p_video_id and video_version = p_video_version
  for update;

  allowed := case when row_.user_id is null then 10
                  else least(30, greatest(0, 2 * extract(epoch from (now() - row_.last_reported_at)))) end;
  s := least(p_start, dur);
  e := least(p_end, dur, s + allowed);

  if e <= s then
    return jsonb_build_object('videoId', p_video_id, 'videoVersion', p_video_version, 'accepted', false,
      'acceptedStart', null, 'acceptedEnd', null,
      'coveredSeconds', coalesce(row_.covered_seconds, 0), 'durationSeconds', dur,
      'reachedEnd', row_.reached_end_at is not null,
      'covered', row_.covered_at is not null);
  end if;

  -- Merge [s, e] into the stored intervals.
  for iv in
    select x.a, x.b from (
      select (elem->>0)::numeric a, (elem->>1)::numeric b
      from jsonb_array_elements(coalesce(row_.watched_intervals, '[]'::jsonb)) elem
      union all select s, e
    ) x order by x.a, x.b
  loop
    if cur_s is null then
      cur_s := iv.a; cur_e := iv.b;
    elsif iv.a <= cur_e then
      cur_e := greatest(cur_e, iv.b);
    else
      merged := merged || jsonb_build_array(jsonb_build_array(cur_s, cur_e));
      total := total + (cur_e - cur_s);
      cur_s := iv.a; cur_e := iv.b;
    end if;
  end loop;
  merged := merged || jsonb_build_array(jsonb_build_array(cur_s, cur_e));
  total := least(total + (cur_e - cur_s), dur);
  reached := row_.reached_end_at is not null or e >= dur - 2;

  insert into public.walkthrough_playback_coverage as cov(
    user_id, video_id, video_version, watched_intervals, covered_seconds, duration_seconds,
    covered_at, reached_end_at, first_reported_at, last_reported_at)
  values (actor, p_video_id, p_video_version, merged, total, dur,
    case when total >= 0.95 * dur and reached then now() end,
    case when reached then now() end, now(), now())
  on conflict (user_id, video_id, video_version) do update
    set watched_intervals = excluded.watched_intervals,
        covered_seconds = excluded.covered_seconds,
        duration_seconds = excluded.duration_seconds,
        covered_at = coalesce(cov.covered_at, excluded.covered_at),
        reached_end_at = coalesce(cov.reached_end_at, excluded.reached_end_at),
        last_reported_at = excluded.last_reported_at
  returning * into row_;

  return jsonb_build_object('videoId', p_video_id, 'videoVersion', p_video_version, 'accepted', true,
    'acceptedStart', s, 'acceptedEnd', e,
    'coveredSeconds', row_.covered_seconds, 'durationSeconds', dur,
    'reachedEnd', row_.reached_end_at is not null,
    'covered', row_.covered_at is not null);
end;
$$;
revoke all on function public.record_walkthrough_playback(uuid, integer, numeric, numeric) from public, anon;
grant execute on function public.record_walkthrough_playback(uuid, integer, numeric, numeric) to authenticated;

---------------------------------------------------------------------------
-- 4. get_walkthrough_playback_progress: the caller's own coverage ("n of 7").
---------------------------------------------------------------------------
create or replace function public.get_walkthrough_playback_progress()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  videos jsonb;
  course_id uuid;
  course_version integer;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'PLAYBACK_AUTH_REQUIRED';
  end if;
  select min(v.course_id::text)::uuid, min(v.course_version),
         coalesce(jsonb_agg(jsonb_build_object(
           'videoId', v.video_id, 'videoVersion', v.video_version, 'title', v.title,
           'position', v.item_position, 'required', v.required,
           'covered', cov.covered_at is not null,
           'reachedEnd', cov.reached_end_at is not null,
           'coveredSeconds', coalesce(cov.covered_seconds, 0),
           'durationSeconds', v.duration_seconds)
           order by v.item_position, v.video_id), '[]'::jsonb)
    into course_id, course_version, videos
  from public.learning_library_playback_videos(actor) v
  left join public.walkthrough_playback_coverage cov
    on cov.user_id = actor and cov.video_id = v.video_id and cov.video_version = v.video_version;
  return jsonb_build_object('courseId', course_id, 'courseVersion', course_version, 'videos', videos)
      || public.learning_library_playback_gate(actor);
end;
$$;
revoke all on function public.get_walkthrough_playback_progress() from public, anon;
grant execute on function public.get_walkthrough_playback_progress() to authenticated;
---------------------------------------------------------------------------
-- 4a. Test Room Library attempts. Server-written marker (exact replay); the
--     /practice/:id marker table is NOT used for test users.
---------------------------------------------------------------------------
create table public.learning_library_test_room_attempts (
  assignment_id uuid primary key references public.student_room_assignments(id) on delete cascade,
  test_user_id uuid not null,
  room_id bigint not null,
  created_at timestamptz not null default now()
);
comment on table public.learning_library_test_room_attempts is
  'Marks a student_room_assignments row created by start_learning_library_test_room_practice() (Learning Library card, test_user). Server-written only; no client grants.';
alter table public.learning_library_test_room_attempts enable row level security;
revoke all on table public.learning_library_test_room_attempts from public, anon, authenticated;

-- Card room for a test user (same rules the card's test_user branch applies).
create or replace function public.learning_library_test_room_card_room(p_actor uuid)
returns table (room_id bigint, room_number text)
language sql
stable
security definer
set search_path = ''
as $$
  select room.id, btrim(room.room_number)
  from public.profiles learner
  join public.learning_library_practice_card card on card.card_key = 'library' and card.enabled = true
  join public.rooms room on room.id = card.room_id
  where learner.id = p_actor and learner.role = 'test_user'
    and btrim(room.room_number) <> '00' and room.id <> 113
    and room.is_active is not false
    and learner.school_id is not null
    and (
      room.school_id = learner.school_id
      or room.available_school_ids = '{}'
      or (room.available_school_ids is not null and learner.school_id = any(room.available_school_ids))
    )
    and room.patient_id is not null
    and exists (select 1 from public.manual_mar_packets packet
                where packet.room_id = room.id and packet.patient_id = room.patient_id)
$$;
revoke all on function public.learning_library_test_room_card_room(uuid) from public, anon, authenticated;

-- Newest unfinished sandbox assignment of the test user in the room (resumable, never gated).
create or replace function public.learning_library_test_room_open_attempt(p_actor uuid, p_room bigint)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.id from public.student_room_assignments a
  where a.student_id = p_actor and a.room_id = p_room and a.is_sandbox = true
    and a.status is distinct from 'completed' and a.completed_at is null
  order by a.created_at desc, a.id desc
  limit 1
$$;
revoke all on function public.learning_library_test_room_open_attempt(uuid, bigint) from public, anon, authenticated;

---------------------------------------------------------------------------
-- 4. get_learning_library_practice_card(): what the caller's card shows.
--    student   -> server eligibility + own open/completed card-room attempts,
--                 plus own unfinished practice attempts in OTHER rooms (e.g.
--                 201-207 after those mappings are disabled) so they stay
--                 reachable from the Library.
--    test_user -> the configured room only if it is enabled, active, not
--                 Room 00, has a published packet and is inside the Test Room
--                 school scope; the client starts/resumes it through
--                 start_learning_library_test_room_practice(uuid).
--    others    -> {"available": false}.
---------------------------------------------------------------------------
create or replace function public.get_learning_library_practice_card()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  learner public.profiles%rowtype;
  target_room bigint;
  target_number text;
  earlier jsonb;
  open_id uuid;
  completed_count bigint;
  playback jsonb;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'PRACTICE_AUTH_REQUIRED';
  end if;
  select * into learner from public.profiles where id = actor;
  if not found then
    return jsonb_build_object('available', false, 'role', null);
  end if;

  if learner.role = 'test_user' then
    select r.room_id, r.room_number into target_room, target_number
    from public.learning_library_test_room_card_room(actor) r;
    if target_room is null then
      return jsonb_build_object('role', 'test_user', 'available', false,
        'roomId', target_room, 'roomNumber', target_number);
    end if;
    -- Playback gate (new starts only): an unfinished sandbox attempt of the
    -- caller in the room is resumable and is never gated. Same rule as
    -- start_learning_library_test_room_practice (learning_library_test_room_open_attempt).
    playback := public.learning_library_playback_gate(actor);
    open_id := public.learning_library_test_room_open_attempt(actor, target_room);
    if not (playback->>'complete')::boolean and open_id is null then
      return jsonb_build_object('role', 'test_user', 'available', false, 'locked', true,
        'roomId', target_room, 'roomNumber', target_number, 'openAttemptId', null,
        'playback', jsonb_build_object('covered', playback->'covered', 'total', playback->'total'));
    end if;
    return jsonb_build_object('role', 'test_user', 'available', true, 'locked', false,
      'roomId', target_room, 'roomNumber', target_number, 'openAttemptId', open_id,
      'playback', jsonb_build_object('covered', playback->'covered', 'total', playback->'total'));
  end if;

  if learner.role <> 'student' then
    return jsonb_build_object('available', false, 'role', learner.role);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'assignmentId', a.id, 'roomId', a.room_id, 'roomNumber', btrim(r.room_number))
           order by a.created_at desc, a.id desc), '[]'::jsonb)
    into earlier
  from public.learning_library_practice_attempts m
  join public.student_room_assignments a on a.id = m.assignment_id
  join public.rooms r on r.id = a.room_id
  where m.student_id = actor and a.student_id = actor
    and a.is_sandbox = true and a.room_id = m.room_id
    and a.status is distinct from 'completed' and a.completed_at is null
    and m.room_id is distinct from (select card.room_id from public.learning_library_practice_card card
                                     where card.card_key = 'library' and card.enabled = true);

  target_room := public.learning_library_practice_card_room(actor);
  if target_room is null then
    return jsonb_build_object('role', 'student', 'available', false, 'earlierAttempts', earlier);
  end if;
  select btrim(room_number) into target_number from public.rooms where id = target_room;

  open_id := (
      select a.id
      from public.learning_library_practice_attempts m
      join public.student_room_assignments a on a.id = m.assignment_id
      where m.student_id = actor and m.room_id = target_room
        and a.student_id = actor and a.is_sandbox = true
        and a.status is distinct from 'completed' and a.completed_at is null
      order by a.created_at desc, a.id desc
      limit 1);
  completed_count := (
      select count(*)
      from public.learning_library_practice_attempts m
      join public.student_room_assignments a on a.id = m.assignment_id
      where m.student_id = actor and m.room_id = target_room
        and a.student_id = actor
        and (a.status = 'completed' or a.completed_at is not null));
  -- Playback gate (new starts only): an open attempt is always resumable.
  playback := public.learning_library_playback_gate(actor);
  if open_id is null and not (playback->>'complete')::boolean then
    return jsonb_build_object(
      'role', 'student', 'available', false, 'locked', true,
      'roomId', target_room, 'roomNumber', target_number,
      'completedAttempts', completed_count,
      'playback', jsonb_build_object('covered', playback->'covered', 'total', playback->'total'),
      'earlierAttempts', earlier);
  end if;

  return jsonb_build_object(
    'role', 'student',
    'available', true,
    'locked', false,
    'roomId', target_room,
    'roomNumber', target_number,
    'openAttemptId', open_id,
    'completedAttempts', completed_count,
    'playback', jsonb_build_object('covered', playback->'covered', 'total', playback->'total'),
    'earlierAttempts', earlier);
end;
$$;
revoke all on function public.get_learning_library_practice_card() from public, anon;
grant execute on function public.get_learning_library_practice_card() to authenticated;

---------------------------------------------------------------------------
-- 5. start_learning_library_practice_card(attempt id) - standard learners.
--    Same contract as start_learning_library_practice(video, id):
--    replay -> resume -> create (assignment + pinned manual MAR snapshot via
--    the existing AFTER INSERT trigger + marker, one transaction). Never
--    updates or deletes an existing assignment, grade, feedback or snapshot.
---------------------------------------------------------------------------
create or replace function public.start_learning_library_practice_card(p_attempt_id uuid)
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
  if p_attempt_id is null then
    raise exception using errcode = '22023', message = 'PRACTICE_REQUEST_INVALID';
  end if;
  select * into learner from public.profiles where id = actor;
  if not found or learner.role <> 'student' then
    raise exception using errcode = '42501', message = 'PRACTICE_STUDENT_REQUIRED';
  end if;

  -- One start per learner at a time (double clicks, two tabs).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('llpc:' || actor::text, 0));

  -- Replay of a previous (possibly lost-response) call with the same id.
  select * into existing from public.student_room_assignments where id = p_attempt_id;
  if found then
    select * into marker from public.learning_library_practice_attempts where assignment_id = p_attempt_id;
    if existing.student_id is distinct from actor or not found
       or marker.student_id is distinct from actor or marker.video_id is not null then
      raise exception using errcode = '42501', message = 'PRACTICE_ATTEMPT_MISMATCH';
    end if;
    return jsonb_build_object('assignmentId', existing.id, 'roomId', existing.room_id,
      'created', false, 'resumed', false, 'replayed', true);
  end if;

  target_room := public.learning_library_practice_card_room(actor);
  if target_room is null then
    raise exception using errcode = '42501', message = 'PRACTICE_NOT_AVAILABLE';
  end if;

  -- Resume the newest unfinished practice attempt in the card room.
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

  -- Playback gate: a NEW attempt needs saved playback coverage of every
  -- current Library video (acknowledgments do not count). Nothing is written.
  if not (public.learning_library_playback_gate(actor)->>'complete')::boolean then
    raise exception using errcode = '42501', message = 'PRACTICE_PLAYBACK_INCOMPLETE';
  end if;

  select patient_id into room_patient from public.rooms where id = target_room for share;
  select * into packet
  from public.manual_mar_packets
  where room_id = target_room and patient_id = room_patient
  order by updated_at desc, revision desc
  limit 1;
  if not found then
    raise exception using errcode = '42501', message = 'PRACTICE_NOT_AVAILABLE';
  end if;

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
  values (p_attempt_id, actor, null, target_room);

  return jsonb_build_object('assignmentId', p_attempt_id, 'roomId', target_room,
    'created', true, 'resumed', false, 'replayed', false,
    'caseVersion', snapshot.case_version, 'packetRevision', snapshot.packet_revision);
end;
$$;
revoke all on function public.start_learning_library_practice_card(uuid) from public, anon;
grant execute on function public.start_learning_library_practice_card(uuid) to authenticated;


---------------------------------------------------------------------------
-- 6. start_learning_library_test_room_practice(attempt id) - test users.
--    replay (same id, this path) -> resume (any unfinished sandbox attempt in
--    the card room; NO gate) -> gate -> create through the UNCHANGED
--    create_test_user_assignment_with_manual_snapshot (same snapshot
--    semantics as Test Rooms) + marker. Per-user advisory lock first, so two
--    tabs get exactly one attempt.
---------------------------------------------------------------------------
create or replace function public.start_learning_library_test_room_practice(p_attempt_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  learner_role text;
  target_room bigint;
  target_number text;
  open_id uuid;
  existing public.student_room_assignments%rowtype;
  marker public.learning_library_test_room_attempts%rowtype;
  case_version text;
  created jsonb;
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'PRACTICE_AUTH_REQUIRED';
  end if;
  if p_attempt_id is null then
    raise exception using errcode = '22023', message = 'PRACTICE_REQUEST_INVALID';
  end if;
  select role into learner_role from public.profiles where id = actor;
  if learner_role is distinct from 'test_user' then
    raise exception using errcode = '42501', message = 'PRACTICE_TEST_USER_REQUIRED';
  end if;

  -- One start per learner at a time (double clicks, two tabs).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('llpc:' || actor::text, 0));

  -- Replay of a previous (possibly lost-response) call with the same id.
  select * into existing from public.student_room_assignments where id = p_attempt_id;
  if found then
    select * into marker from public.learning_library_test_room_attempts where assignment_id = p_attempt_id;
    if not found or existing.student_id is distinct from actor or marker.test_user_id is distinct from actor then
      raise exception using errcode = '42501', message = 'PRACTICE_ATTEMPT_MISMATCH';
    end if;
    return jsonb_build_object('assignmentId', existing.id, 'roomId', existing.room_id,
      'roomNumber', (select btrim(r.room_number) from public.rooms r where r.id = existing.room_id),
      'created', false, 'resumed', false, 'replayed', true);
  end if;

  select r.room_id, r.room_number into target_room, target_number
  from public.learning_library_test_room_card_room(actor) r;
  if target_room is null then
    raise exception using errcode = '42501', message = 'PRACTICE_NOT_AVAILABLE';
  end if;

  open_id := public.learning_library_test_room_open_attempt(actor, target_room);
  if open_id is not null then
    return jsonb_build_object('assignmentId', open_id, 'roomId', target_room, 'roomNumber', target_number,
      'created', false, 'resumed', true, 'replayed', false);
  end if;

  if not (public.learning_library_playback_gate(actor)->>'complete')::boolean then
    raise exception using errcode = '42501', message = 'PRACTICE_PLAYBACK_INCOMPLETE';
  end if;

  case_version := public.get_mar_eligible_case_version(target_room::integer)->>'caseVersion';
  if nullif(btrim(case_version), '') is null then
    raise exception using errcode = '42501', message = 'PRACTICE_NOT_AVAILABLE';
  end if;
  created := public.create_test_user_assignment_with_manual_snapshot(
    p_attempt_id, target_room::integer, case_version, now(), now(), null);
  if created->>'assignmentId' is distinct from p_attempt_id::text or (created->>'replayed')::boolean then
    raise exception using errcode = 'P0001', message = 'PRACTICE_SNAPSHOT_NOT_MATERIALIZED';
  end if;

  insert into public.learning_library_test_room_attempts(assignment_id, test_user_id, room_id)
  values (p_attempt_id, actor, target_room);

  return jsonb_build_object('assignmentId', p_attempt_id, 'roomId', target_room, 'roomNumber', target_number,
    'created', true, 'resumed', false, 'replayed', false,
    'caseVersion', created->>'caseVersion', 'packetRevision', (created->>'packetRevision')::integer);
end;
$$;
revoke all on function public.start_learning_library_test_room_practice(uuid) from public, anon;
grant execute on function public.start_learning_library_test_room_practice(uuid) to authenticated;
