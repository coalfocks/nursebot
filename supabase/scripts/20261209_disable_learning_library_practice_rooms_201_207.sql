-- DATA SCRIPT (not a migration). NOT RUN. Requires Cole's approval.
-- Rollback: supabase/scripts/20261209_disable_learning_library_practice_rooms_201_207.down.sql
--
-- Retires the per-video Learning Library practice mappings (Rooms 201-207)
-- that 20261209_enable_learning_library_practice_rooms.sql enabled. It only
-- sets enabled = false: the 7 registry rows, the rooms, every practice and
-- formal assignment, MAR snapshot, grade, feedback and practice marker are
-- kept. Existing practice attempts keep opening for their owner through
-- /practice/:id (learning_library_practice_attempt() does not read the
-- registry) and stay listed on the Library card as "earlier attempts" once
-- 20261209230000 is applied. Test Room (test_user) attempts never read this
-- table and are unaffected.
--
-- Idempotent: re-running converges to the same 7 rows, all disabled.
begin;

create temporary table llp_retire_before on commit drop as
select
  (select count(*) from public.learning_library_practice_rooms) as registry_rows,
  (select count(*) from public.learning_library_practice_attempts) as markers,
  (select count(*) from public.student_room_assignments where room_id in (24,25,26,27,43,44,45)) as assignments,
  (select count(*) from public.manual_mar_assignment_snapshots where room_id in (24,25,26,27,43,44,45)) as snapshots;

update public.learning_library_practice_rooms
   set enabled = false,
       updated_at = now(),
       note = case when coalesce(note, '') like '%[retired: single library card]%' then note
                   else coalesce(note || ' ', '') || '[retired: single library card]' end
 where video_id in (
  '8d70f650-bfad-40d8-b52e-bf39f549db62','ef3cf2ec-2091-4db7-86ac-5910aaced43c',
  '623d49a5-3400-4d32-9a84-3a82b536841c','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
  '1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e')
   and (enabled or coalesce(note, '') not like '%[retired: single library card]%');

do $$
declare b record;
begin
  select * into b from llp_retire_before;
  if exists (select 1 from public.learning_library_practice_rooms where enabled and room_id in (24,25,26,27,43,44,45)) then
    raise exception 'a Room 201-207 practice mapping is still enabled; nothing committed';
  end if;
  if (select count(*) from public.learning_library_practice_rooms) <> b.registry_rows
     or (select count(*) from public.learning_library_practice_attempts) <> b.markers
     or (select count(*) from public.student_room_assignments where room_id in (24,25,26,27,43,44,45)) <> b.assignments
     or (select count(*) from public.manual_mar_assignment_snapshots where room_id in (24,25,26,27,43,44,45)) <> b.snapshots then
    raise exception 'row counts changed; this script must never delete; nothing committed';
  end if;
  raise notice 'retired 201-207 mappings: % registry rows kept, % practice markers kept', b.registry_rows, b.markers;
end $$;

commit;
