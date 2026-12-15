-- PR 93 item 18 preview seed (isolated p91adm preview DB ONLY; synthetic data). Run WITHOUT an end-user JWT via
-- mar-publish-preview-prep.sh. Same rows as tests/fixtures/mar-publish-seed.sql minus the synthetic "educator" profile
-- (no account/profile changes in the preview). Existing published versions are written through the real pre-item-18 RPCs.
\set ON_ERROR_STOP on

-- Case-level Medication order on A-LOCAL-1 (read by publish_mar_case_version).
insert into public.medical_orders (id, patient_id, school_id, room_id, override_scope, order_name, category)
select '18180000-0000-4000-8000-00000000c001', r.patient_id, r.school_id, r.id, 'room', 'Synthetic ondansetron 4 mg IV', 'Medication'
from public.rooms r where r.room_number = 'A-LOCAL-1' on conflict (id) do nothing;

-- Existing published versions and a manual packet on the shared all-schools case 204, written as Super Admin
-- through the real (pre-item-18) RPCs.
select set_config('request.jwt.claims', '{"sub":"b9100000-0000-4000-8000-000000000001","role":"authenticated"}', false);
select public.save_manual_mar_packet('18180000-0000-4000-8000-00000000e204', r.patient_id, r.id::integer, 'room-' || r.id || '-mar-v1', 0,
  '[{"medicationName":"Synthetic metoprolol","occurrenceKey":"manual:seed-204","category":"scheduled","status":"Given","relativeOffsetHours":2}]'::jsonb)
from public.rooms r where r.room_number = '204' and not exists (select 1 from public.manual_mar_packets p where p.room_id = r.id);
select public.publish_mar_case_version(r.id::integer, null) from public.rooms r
 where r.room_number = 'A-LOCAL-1' and not exists (select 1 from public.mar_authored_case_versions v where v.room_id = r.id);
select public.publish_mar_case_version_from_manual_packet(r.id::integer, null) from public.rooms r
 where r.room_number in ('A-AUTH-2', '204') and not exists (select 1 from public.mar_authored_case_versions v where v.room_id = r.id);
-- Existing assignment materialized from the published A-LOCAL-1 version (frozen baseline events, attempt rows).
select public.create_assignment_with_mar_materialization('18180000-0000-4000-8000-0000000000b1', '18180000-0000-4000-8000-0000000000a1',
  'b9100000-0000-4000-8000-000000000006', r.id::integer, 'a0000000-0000-4000-8000-00000000000a', 'room-' || r.id || '-mar-v1', now(), now(), now() + interval '7 days')
from public.rooms r where r.room_number = 'A-LOCAL-1'
  and not exists (select 1 from public.student_room_assignments a where a.id = '18180000-0000-4000-8000-0000000000a1');
select set_config('request.jwt.claims', '', false);

-- Existing learner attempt on A-AUTH-2 pinned to the packet's case version: the AFTER INSERT trigger freezes the
-- manual MAR packet into manual_mar_assignment_snapshots (frozen MAR).
insert into public.student_room_assignments (id, student_id, room_id, assigned_by, school_id, status, is_sandbox, case_key_version)
select '18180000-0000-4000-8000-0000000000a2', 'b9100000-0000-4000-8000-000000000006', r.id, 'b9100000-0000-4000-8000-000000000003',
  'a0000000-0000-4000-8000-00000000000a', 'assigned', false, 'room-' || r.id || '-mar-v1'
from public.rooms r where r.room_number = 'A-AUTH-2' on conflict (id) do nothing;

-- Grades / feedback for the existing attempt.
insert into public.case_feedback (id, assignment_id, student_id, overall_score, feedback)
values ('18180000-0000-4000-8000-0000000000f1', '18180000-0000-4000-8000-0000000000a1', 'b9100000-0000-4000-8000-000000000006', 87,
  '{"summary":"Synthetic feedback"}'::jsonb)
on conflict (id) do nothing;

-- Supabase default privileges keep EXECUTE for service_role (the migrations revoke only public/anon).
grant execute on function public.publish_mar_case_version(integer, text) to service_role;
grant execute on function public.publish_mar_case_version_from_manual_packet(integer, text) to service_role;
