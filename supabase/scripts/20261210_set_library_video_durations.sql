-- Data script: saved durations for the seven Learning Library videos.
-- Apply WITH migration 20261210200000_learning_library_playback_gate.sql: the
-- playback gate fails closed while walkthrough_videos.duration_seconds is NULL.
-- Down: supabase/scripts/20261210_set_library_video_durations.down.sql
-- Verify afterwards (read-only): node scripts/verify-library-video-durations.mjs
--
-- Values = ffprobe format duration of the stored media files (2026-12-10),
-- rounded to whole seconds (column is integer):
--   06216dc8-3420-49c3-a10c-dee8455a47db  06 Completing a case           116.373 -> 116
--   1a004bd9-a257-4fd5-a285-f72ddd501e78  05 Reviewing EMR/CBC           176.405 -> 176
--   4580468f-2aec-4fff-9444-6a7ed50ddc9e  Full start-to-finish sandbox   248.405 -> 248
--   623d49a5-3400-4d32-9a84-3a82b536841c  07 Opening assigned case        85.610 ->  86
--   8d70f650-bfad-40d8-b52e-bf39f549db62  02 Getting an Account           64.768 ->  65
--   a25d3424-afdf-42a4-b8e3-ea8652c78e2e  04 Nurse and bedside           115.882 -> 116
--   ef3cf2ec-2091-4db7-86ac-5910aaced43c  03 Starting a trial case        85.312 ->  85
-- Expected pre-state (production, as reported 2026-12-10): all seven rows at
-- video_version 1, published, duration_seconds NULL. The actual pre-state is
-- printed by RAISE NOTICE on every run.
--
-- One transaction. Refuses (commits nothing) if any (id, version 1) row is
-- missing, not published, or already holds a DIFFERENT non-null duration.
-- Idempotent: rows already holding the expected value are left alone.
-- Touches only walkthrough_videos.duration_seconds of these seven rows.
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
  r record;
  problems text[] := '{}';
  updated integer;
begin
  perform 1 from public.walkthrough_videos v
  where v.version = 1 and v.id in (select k::uuid from jsonb_object_keys(expected) k)
  for update;

  for r in
    select e.key::uuid as id, e.value::integer as want, v.id as found_id, v.status, v.duration_seconds as cur
    from jsonb_each_text(expected) e
    left join public.walkthrough_videos v on v.id = e.key::uuid and v.version = 1
    order by e.key
  loop
    raise notice 'pre-state %: %', r.id,
      case when r.found_id is null then 'MISSING'
           else format('status=%s duration_seconds=%s', r.status, coalesce(r.cur::text, 'NULL')) end;
    if r.found_id is null then
      problems := problems || format('%s v1 missing', r.id);
    elsif r.status is distinct from 'published' then
      problems := problems || format('%s v1 not published (%s)', r.id, r.status);
    elsif r.cur is not null and r.cur <> r.want then
      problems := problems || format('%s v1 already has duration %s (expected %s)', r.id, r.cur, r.want);
    end if;
  end loop;
  if cardinality(problems) > 0 then
    raise exception 'refusing, nothing changed: %', array_to_string(problems, '; ');
  end if;

  update public.walkthrough_videos v
  set duration_seconds = (expected ->> v.id::text)::integer
  where v.version = 1 and v.id in (select k::uuid from jsonb_object_keys(expected) k)
    and v.duration_seconds is null;
  get diagnostics updated = row_count;
  raise notice 'library video durations: % row(s) set, % already correct', updated, 7 - updated;
end $$;
commit;
