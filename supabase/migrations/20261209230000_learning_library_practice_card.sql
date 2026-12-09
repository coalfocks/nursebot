-- NOT APPLIED. Requires Cole's approval before it is run against any shared DB.
-- Rollback: supabase/rollbacks/20261209230000_learning_library_practice_card.rollback.sql
--
-- ONE shared Learning Library practice card (beginner Room 101), replacing the
-- per-video practice actions from 20261209200000. Smallest additive change:
--   * new table  learning_library_practice_card  (singleton library-level row,
--                card_key = 'library'; ships EMPTY, so the card shows its
--                "not available yet" state until a reviewed data script runs)
--   * relaxed    learning_library_practice_attempts.video_id DROP NOT NULL
--                (null = attempt started from the shared card, not a video).
--                Existing rows are untouched.
--   * new funcs  get_learning_library_practice_card(),
--                start_learning_library_practice_card(uuid),
--                internal learning_library_practice_card_room(uuid)
-- Not touched: every function/policy/trigger from 20261209200000 (the
-- /practice/:id guard learning_library_practice_attempt() already accepts any
-- marker row of the caller, independent of the registry's enabled flag),
-- learning_library_practice_rooms (rows are disabled by a data script, never
-- deleted), student_room_assignments, manual MAR tables and functions,
-- create_test_user_assignment_with_manual_snapshot, walkthrough_* tables,
-- rooms (Room 00 / id 113 is refused everywhere and never configured).

---------------------------------------------------------------------------
-- 1. Library-level card configuration (at most one row).
---------------------------------------------------------------------------
create table public.learning_library_practice_card (
  card_key text primary key default 'library' check (card_key = 'library'),
  room_id bigint not null references public.rooms(id) on delete cascade,
  audience text not null default 'student' check (audience = 'student'),
  enabled boolean not null default false,
  approved_by text,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.learning_library_practice_card is
  'Single library-level practice card (card_key = ''library''): the room a learner may practice from the Learning Library page. Managed only by reviewed SQL (no client grants).';

alter table public.learning_library_practice_card enable row level security;
revoke all on table public.learning_library_practice_card from public, anon, authenticated;

---------------------------------------------------------------------------
-- 2. Practice marker: card attempts are not tied to a video.
---------------------------------------------------------------------------
alter table public.learning_library_practice_attempts alter column video_id drop not null;
comment on column public.learning_library_practice_attempts.video_id is
  'Learning Library video the attempt was started from; NULL = started from the shared library practice card.';

---------------------------------------------------------------------------
-- 3. Eligibility (internal). Same rules as learning_library_practice_room()
--    minus the per-video audience check: returns the configured card room for
--    the learner, or null. Not executable by any client role.
---------------------------------------------------------------------------
create or replace function public.learning_library_practice_card_room(p_actor uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $$
  select room.id
  from public.profiles learner
  join public.learning_library_practice_card card
    on card.card_key = 'library'
   and card.enabled = true
   and card.audience = 'student'
  join public.rooms room on room.id = card.room_id
  where learner.id = p_actor
    and learner.role = 'student'
    and learner.school_id is not null
    -- never Room 00, never archived rooms
    and btrim(room.room_number) <> '00'
    and room.id <> 113
    and room.is_active is not false
    -- same program; own school, shared to every school ('{}'), or explicitly
    -- listed. A NULL sharing list does NOT qualify.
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
revoke all on function public.learning_library_practice_card_room(uuid) from public, anon, authenticated;

---------------------------------------------------------------------------
-- 4. get_learning_library_practice_card(): what the caller's card shows.
--    student   -> server eligibility + own open/completed card-room attempts,
--                 plus own unfinished practice attempts in OTHER rooms (e.g.
--                 201-207 after those mappings are disabled) so they stay
--                 reachable from the Library.
--    test_user -> the configured room only if it is enabled, active, not
--                 Room 00, has a published packet and is inside the Test Room
--                 school scope; the client then uses the unchanged Test Room
--                 chain (RLS reads + create_test_user_assignment_with_manual_snapshot).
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
begin
  if actor is null then
    raise exception using errcode = '42501', message = 'PRACTICE_AUTH_REQUIRED';
  end if;
  select * into learner from public.profiles where id = actor;
  if not found then
    return jsonb_build_object('available', false, 'role', null);
  end if;

  if learner.role = 'test_user' then
    select room.id, btrim(room.room_number) into target_room, target_number
    from public.learning_library_practice_card card
    join public.rooms room on room.id = card.room_id
    where card.card_key = 'library' and card.enabled = true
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
                  where packet.room_id = room.id and packet.patient_id = room.patient_id);
    return jsonb_build_object('role', 'test_user', 'available', target_room is not null,
      'roomId', target_room, 'roomNumber', target_number);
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

  return jsonb_build_object(
    'role', 'student',
    'available', true,
    'roomId', target_room,
    'roomNumber', target_number,
    'openAttemptId', (
      select a.id
      from public.learning_library_practice_attempts m
      join public.student_room_assignments a on a.id = m.assignment_id
      where m.student_id = actor and m.room_id = target_room
        and a.student_id = actor and a.is_sandbox = true
        and a.status is distinct from 'completed' and a.completed_at is null
      order by a.created_at desc, a.id desc
      limit 1),
    'completedAttempts', (
      select count(*)
      from public.learning_library_practice_attempts m
      join public.student_room_assignments a on a.id = m.assignment_id
      where m.student_id = actor and m.room_id = target_room
        and a.student_id = actor
        and (a.status = 'completed' or a.completed_at is not null)),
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
