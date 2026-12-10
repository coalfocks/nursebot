-- Down for 20261210_set_library_video_durations.sql. Restores NULL only for
-- rows that still hold exactly the value that script sets (anything changed
-- since is left alone). Idempotent. One transaction.
\set ON_ERROR_STOP on
begin;
do $$
declare
  expected constant jsonb := '{
    "06216dc8-3420-49c3-a10c-dee8455a47db": 116,
    "1a004bd9-a257-4fd5-a285-f72ddd501e78": 176,
    "4580468f-2aec-4fff-9444-6a7ed50ddc9e": 248,
    "623d49a5-3400-4d32-9a84-3a82b536841c": 86,
    "8d70f650-bfad-40d8-b52e-bf39f549db62": 65,
    "a25d3424-afdf-42a4-b8e3-ea8652c78e2e": 116,
    "ef3cf2ec-2091-4db7-86ac-5910aaced43c": 85}';
  updated integer;
begin
  update public.walkthrough_videos v
  set duration_seconds = null
  where v.version = 1 and v.id in (select k::uuid from jsonb_object_keys(expected) k)
    and v.duration_seconds = (expected ->> v.id::text)::integer;
  get diagnostics updated = row_count;
  raise notice 'library video durations down: % row(s) reset to NULL', updated;
end $$;
commit;
