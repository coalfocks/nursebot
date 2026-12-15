-- Assign Cases MAR history preview seed (isolated preview DB ONLY; synthetic data). Run after mar-publish-preview-seed.sql
-- WITHOUT an end-user JWT via assign-mar-preview-prep.sh. Adds two more prepared MAR histories through the real RPCs as
-- Super Admin, so the preview has five: A-LOCAL-1 automatic (school A), A-AUTH-2 manual + published (school A),
-- shared 204 manual + published, shared 205 manual packet ONLY, shared 206 automatic ONLY. Shared 207 stays without MAR.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}', false);
select public.save_manual_mar_packet('19190000-0000-4000-8000-00000000e205', r.patient_id, r.id::integer, 'room-' || r.id || '-mar-v1', 0,
  '[{"medicationName":"Synthetic heparin 5000 units SC","occurrenceKey":"manual:ach-205-1","category":"scheduled","status":"Given","relativeOffsetHours":1},{"medicationName":"Synthetic heparin 5000 units SC","occurrenceKey":"manual:ach-205-2","category":"scheduled","status":"Given","relativeOffsetHours":9}]'::jsonb)
from public.rooms r where r.room_number = '205' and not exists (select 1 from public.manual_mar_packets p where p.room_id = r.id);
select public.save_mar_history_atomic('19190000-0000-4000-8000-00000000d206', r.patient_id, r.id::integer, null, 'room-' || r.id || '-mar-v1', 0,
  '[{"occurrenceKey":"manual:ach-206-1","relativeOffsetHours":2,"medicationName":"Synthetic ceftriaxone 1 g IV","category":"scheduled","status":"Given","source":"authored_scenario"}]'::jsonb)
from public.rooms r where r.room_number = '206' and not exists (select 1 from public.mar_history_revisions h where h.room_id = r.id);
select public.publish_mar_case_version(r.id::integer, null) from public.rooms r
 where r.room_number = '206' and not exists (select 1 from public.mar_authored_case_versions v where v.room_id = r.id);
select set_config('request.jwt.claims', '', false);
