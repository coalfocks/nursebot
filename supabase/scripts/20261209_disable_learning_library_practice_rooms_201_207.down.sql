-- Rollback for 20261209_disable_learning_library_practice_rooms_201_207.sql. Idempotent.
-- Re-enables the 7 per-video mappings exactly as PR #77 approved them (only
-- rows whose room is still active and is not Room 00). The note marker is
-- removed. Nothing is inserted or deleted. Note: the current frontend no
-- longer renders per-video practice buttons, so re-enabling only matters if
-- the PR #77 frontend is also restored.
update public.learning_library_practice_rooms p
   set enabled = true,
       updated_at = now(),
       note = nullif(btrim(replace(coalesce(p.note, ''), '[retired: single library card]', '')), '')
  from public.rooms r
 where r.id = p.room_id
   and r.is_active is not false and btrim(r.room_number) <> '00' and r.id <> 113
   and p.video_id in (
  '8d70f650-bfad-40d8-b52e-bf39f549db62','ef3cf2ec-2091-4db7-86ac-5910aaced43c',
  '623d49a5-3400-4d32-9a84-3a82b536841c','a25d3424-afdf-42a4-b8e3-ea8652c78e2e',
  '1a004bd9-a257-4fd5-a285-f72ddd501e78','06216dc8-3420-49c3-a10c-dee8455a47db',
  '4580468f-2aec-4fff-9444-6a7ed50ddc9e');
