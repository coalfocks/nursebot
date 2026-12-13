-- Rollback for 20261213180000_emr_opening_notes.sql. Removes the opening-notes trigger, functions and tables.
-- DESTRUCTIVE for opening-notes data only: authored sets, their revisions and every attempt snapshot are dropped.
-- Nothing else is touched (clinical_notes, student_room_assignments rows, scores and other EMR tables are unchanged).
-- Take a copy first if the authored text must be kept:
--   copy (select * from public.emr_opening_note_sets) to stdout; (and _revisions, _attempts)
begin;
drop trigger if exists emr_opening_notes_capture_at_case_start on public.student_room_assignments;
drop function if exists public.emr_opening_notes_capture_at_case_start();
drop function if exists public.emr_opening_notes_for_attempt(uuid);
drop function if exists public.emr_opening_notes_save(uuid, bigint, uuid, jsonb, integer, uuid);
drop function if exists public.emr_opening_notes_get(uuid, bigint, uuid);
drop function if exists public.emr_opening_notes_set_json(public.emr_opening_note_sets);
drop function if exists public.emr_opening_notes_canonical(jsonb);
drop function if exists public.emr_opening_notes_check_scope(uuid, bigint, uuid);
drop function if exists public.emr_opening_notes_room_patient(bigint);
drop function if exists public.emr_opening_notes_sha256(jsonb);
drop function if exists public.emr_opening_notes_is_super_admin();
drop table if exists public.emr_opening_note_attempts;
drop function if exists public.emr_opening_notes_frozen_guard();
drop table if exists public.emr_opening_note_revisions;
drop table if exists public.emr_opening_note_sets;
commit;
