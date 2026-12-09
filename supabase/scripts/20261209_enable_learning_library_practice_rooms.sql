-- DATA SCRIPT (not a migration). NOT RUN. Requires Cole's approval.
-- Run only AFTER 20261209200000_learning_library_student_practice.sql is applied.
-- Rollback: supabase/scripts/20261209_enable_learning_library_practice_rooms.down.sql
--
-- Idempotent: re-running converges to exactly these 7 rows, enabled.
-- Approves the Learning Library video -> practice room mapping (rooms 201-207)
-- for STANDARD learners. The Test Room path does not read this table.
--
-- ACADEMIC-INTEGRITY NOTE FOR COLE: rooms 201-207 are also FORMAL graded cases
-- (about 140-230 standard-student formal assignments each; latest 2026-11-03 in 201).
-- Enabling a row lets any standard learner in an allowed school (these rooms
-- have available_school_ids = '{}' = every school) practice that case before or
-- after a formal assignment. The server refuses practice only while the learner
-- has an OPEN formal assignment in the same room. Remove a row below to keep a
-- room formal-only.
--
-- Video ef3cf2ec (Room 202) is not in the published "Student Learning Library
-- Preview" course, so the audience rule keeps it unavailable to students even
-- though it is listed here.
begin;

with wanted(video_id, room_id, room_number) as (values
  ('8d70f650-bfad-40d8-b52e-bf39f549db62'::uuid, 43::bigint, '201'),
  ('ef3cf2ec-2091-4db7-86ac-5910aaced43c'::uuid, 44::bigint, '202'),
  ('623d49a5-3400-4d32-9a84-3a82b536841c'::uuid, 45::bigint, '203'),
  ('a25d3424-afdf-42a4-b8e3-ea8652c78e2e'::uuid, 24::bigint, '204'),
  ('1a004bd9-a257-4fd5-a285-f72ddd501e78'::uuid, 25::bigint, '205'),
  ('06216dc8-3420-49c3-a10c-dee8455a47db'::uuid, 26::bigint, '206'),
  ('4580468f-2aec-4fff-9444-6a7ed50ddc9e'::uuid, 27::bigint, '207')
), checked as (
  select w.* from wanted w
  join public.rooms r on r.id = w.room_id
  join public.walkthrough_videos v on v.id = w.video_id
  where btrim(r.room_number) = w.room_number
    and btrim(r.room_number) <> '00'
    and r.id <> 113
    and r.is_active is not false
)
insert into public.learning_library_practice_rooms(video_id, room_id, audience, enabled, approved_by, note)
select video_id, room_id, 'student', true, 'Cole (PR #77)', 'Learning Library practice: Room ' || room_number
from checked
on conflict (video_id) do update
  set room_id = excluded.room_id, audience = excluded.audience, enabled = true,
      approved_by = excluded.approved_by, note = excluded.note, updated_at = now();

do $$
declare n integer;
begin
  select count(*) into n from public.learning_library_practice_rooms
   where enabled and video_id in (
    '8d70f650-bfad-40d8-b52e-bf39f549db62','ef3cf2ec-2091-4db7-86ac-5910aaced43c',
    '623d49a5-3400-4d32-9a84-3a82b536841c','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
    '1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
    '4580468f-2aec-4fff-9444-6a7ed50ddc9e');
  if n <> 7 then
    raise exception 'expected 7 enabled practice rows, got % (a room/video check failed; nothing committed)', n;
  end if;
  if exists (select 1 from public.learning_library_practice_rooms p join public.rooms r on r.id = p.room_id
             where btrim(r.room_number) = '00' or r.id = 113) then
    raise exception 'Room 00 must never be a practice room';
  end if;
end $$;

commit;
