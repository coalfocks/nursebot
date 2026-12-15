-- p96tr PREVIEW ONLY. Synthetic Test Rooms data (no real people, no production data).
-- T1 (test_user): COMPLETED sandbox sessions in P96-A and P96-B (grade, feedback, progress note, attempt rows, frozen MAR
-- snapshot), an ACTIVE sandbox session in P96-C, a CLASSROOM (non-sandbox) attempt in P96-D, a completed sandbox session in
-- the Library room 101. T2 (test_user): own active sandbox session in P96-A.
insert into public.profiles(id, email, full_name, role, school_id, created_at, updated_at)
values ('c9600000-0000-4000-8000-000000000001', 'p96tr.t1@example.test', 'Test User T1 (synthetic)', 'test_user', '5c000000-0000-4000-8000-000000000001', now(), now()),
       ('c9600000-0000-4000-8000-000000000002', 'p96tr.t2@example.test', 'Test User T2 (synthetic)', 'test_user', '5c000000-0000-4000-8000-000000000001', now(), now());

create temp table p96_rooms(id bigint, room_number text, patient uuid) on commit drop;
insert into p96_rooms values
  (9601, 'P96-A', 'c9610000-0000-4000-8000-000000009601'), (9602, 'P96-B', 'c9610000-0000-4000-8000-000000009602'),
  (9603, 'P96-C', 'c9610000-0000-4000-8000-000000009603'), (9604, 'P96-D', 'c9610000-0000-4000-8000-000000009604'),
  (9605, '101',   'c9610000-0000-4000-8000-000000009605');

insert into public.patients select (jsonb_populate_record(null::public.patients,
  to_jsonb(p) || jsonb_build_object('id', r.patient, 'room_id', null))).* from public.patients p, p96_rooms r
  where p.id = '9a000000-0000-4000-8000-000000002005';
insert into public.rooms select (jsonb_populate_record(null::public.rooms,
  to_jsonb(x) || jsonb_build_object('id', r.id, 'room_number', r.room_number, 'patient_id', r.patient))).* from public.rooms x, p96_rooms r
  where x.id = 2005;
update public.patients p set room_id = r.id from p96_rooms r where p.id = r.patient;
insert into public.manual_mar_packets(patient_id, room_id, case_version, revision, events, created_by)
  select r.patient, r.id, m.case_version, m.revision, m.events, m.created_by from public.manual_mar_packets m, p96_rooms r where m.room_id = 2005;

create temp table p96_sessions(id uuid, student uuid, room bigint, sandbox boolean, final_status text) on commit drop;
insert into p96_sessions values
  ('c9620000-0000-4000-8000-00000000000a', 'c9600000-0000-4000-8000-000000000001', 9601, true,  'completed'),
  ('c9620000-0000-4000-8000-00000000000b', 'c9600000-0000-4000-8000-000000000001', 9602, true,  'completed'),
  ('c9620000-0000-4000-8000-00000000000c', 'c9600000-0000-4000-8000-000000000001', 9603, true,  'in_progress'),
  ('c9620000-0000-4000-8000-00000000000d', 'c9600000-0000-4000-8000-000000000001', 9604, false, 'in_progress'),
  ('c9620000-0000-4000-8000-00000000000e', 'c9600000-0000-4000-8000-000000000001', 9605, true,  'completed'),
  ('c9620000-0000-4000-8000-00000000000f', 'c9600000-0000-4000-8000-000000000002', 9601, true,  'in_progress');

insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, is_sandbox, school_id, case_key_version,
  effective_date, window_start, created_at)
select s.id, s.student, s.room, s.student, 'assigned', s.sandbox, '5c000000-0000-4000-8000-000000000001', 'syn-mar-v1',
  now() - interval '2 days', now() - interval '2 days', now() - interval '2 days' + (row_number() over (order by s.id)) * interval '1 minute'
from p96_sessions s;
update public.student_room_assignments a set status = 'in_progress', case_started_at = now() - interval '1 day'
  from p96_sessions s where a.id = s.id;

insert into public.lab_results(id, assignment_id, patient_id, room_id, school_id, override_scope, test_name, value, unit, status, created_at)
  select gen_random_uuid(), s.id, r.patient, r.id, '5c000000-0000-4000-8000-000000000001', 'assignment', 'Synthetic CBC', '7.1', 'K/uL', 'final', now() - interval '1 day'
  from p96_sessions s join p96_rooms r on r.id = s.room where s.room <> 9605;
insert into public.medical_orders(id, assignment_id, patient_id, room_id, school_id, override_scope, order_name, category, status, created_at)
  select gen_random_uuid(), s.id, r.patient, r.id, '5c000000-0000-4000-8000-000000000001', 'assignment', 'Synthetic CBC order', 'lab', 'completed', now() - interval '1 day'
  from p96_sessions s join p96_rooms r on r.id = s.room where s.room <> 9605;
insert into public.vital_signs(id, assignment_id, patient_id, room_id, school_id, override_scope, heart_rate, timestamp, created_at)
  select gen_random_uuid(), s.id, r.patient, r.id, '5c000000-0000-4000-8000-000000000001', 'assignment', 88, now() - interval '1 day', now() - interval '1 day'
  from p96_sessions s join p96_rooms r on r.id = s.room where s.room <> 9605;
insert into public.clinical_notes(id, assignment_id, patient_id, room_id, school_id, override_scope, title, content, note_type, created_at)
  select gen_random_uuid(), s.id, r.patient, r.id, '5c000000-0000-4000-8000-000000000001', 'assignment', 'Synthetic progress note', 'Synthetic note body', 'progress', now() - interval '1 day'
  from p96_sessions s join p96_rooms r on r.id = s.room where s.room <> 9605;
insert into public.imaging_studies(id, assignment_id, patient_id, room_id, school_id, override_scope, order_name, study_type, status, created_at)
  select gen_random_uuid(), s.id, r.patient, r.id, '5c000000-0000-4000-8000-000000000001', 'assignment', 'Synthetic CXR', 'xray', 'completed', now() - interval '1 day'
  from p96_sessions s join p96_rooms r on r.id = s.room where s.room <> 9605;
insert into public.chat_messages(id, assignment_id, school_id, role, content, created_at)
  select gen_random_uuid(), s.id, '5c000000-0000-4000-8000-000000000001', 'user', 'Synthetic chat line', now() - interval '1 day'
  from p96_sessions s;

update public.student_room_assignments a set status = 'completed', completed_at = now() - interval '12 hours',
  grade = 87.5, feedback = '{"summary":"Synthetic graded feedback"}', feedback_status = 'completed',
  feedback_generated_at = now() - interval '11 hours', student_progress_note = 'Synthetic student progress note'
  from p96_sessions s where a.id = s.id and s.final_status = 'completed';

-- T2: a STALE active-looking row that already carries assessed work (grade 0, feedback, feedback_status completed, scores).
-- Reset must refuse to clear it. Room P96-B (9602), T2 only.
insert into public.student_room_assignments(id, student_id, room_id, assigned_by, status, is_sandbox, school_id, case_key_version,
  effective_date, window_start, created_at)
values ('c9620000-0000-4000-8000-000000000010', 'c9600000-0000-4000-8000-000000000002', 9602, 'c9600000-0000-4000-8000-000000000002',
  'assigned', true, '5c000000-0000-4000-8000-000000000001', 'syn-mar-v1', now() - interval '1 day', now() - interval '1 day', now() - interval '1 day');
update public.student_room_assignments set status = 'in_progress', case_started_at = now() - interval '20 hours',
  grade = 0, feedback = 'Synthetic saved feedback', feedback_status = 'completed', feedback_generated_at = now() - interval '19 hours',
  communication_score = 0, mdm_score = 0
  where id = 'c9620000-0000-4000-8000-000000000010';
insert into public.chat_messages(id, assignment_id, school_id, role, content)
values (gen_random_uuid(), 'c9620000-0000-4000-8000-000000000010', '5c000000-0000-4000-8000-000000000001', 'user', 'Synthetic chat line (stale assessed session)');
