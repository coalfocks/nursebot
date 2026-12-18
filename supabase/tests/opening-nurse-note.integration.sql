-- Verify actual persistence and isolation in a disposable database.
insert into public.profiles values
  ('00000000-0000-4000-8000-000000000101', 'super_admin'),
  ('00000000-0000-4000-8000-000000000102', 'student'),
  ('00000000-0000-4000-8000-000000000103', 'student');
insert into public.patients values
  ('00000000-0000-4000-8000-000000000201', null),
  ('00000000-0000-4000-8000-000000000202', null);
insert into public.rooms values
  (11, '00000000-0000-4000-8000-000000000201', null, '00000000-0000-4000-8000-000000000010', true),
  (12, '00000000-0000-4000-8000-000000000201', 11, '00000000-0000-4000-8000-000000000010', true),
  (13, '00000000-0000-4000-8000-000000000202', null, '00000000-0000-4000-8000-000000000010', true);
insert into public.student_room_assignments (id, student_id, room_id, school_id, status, grade)
values ('00000000-0000-4000-8000-000000000301', '00000000-0000-4000-8000-000000000102',
  11, '00000000-0000-4000-8000-000000000010', 'completed', 94);

do $$
declare
  admin_id uuid := '00000000-0000-4000-8000-000000000101';
  student_id uuid := '00000000-0000-4000-8000-000000000102';
  other_student_id uuid := '00000000-0000-4000-8000-000000000103';
  patient_id uuid := '00000000-0000-4000-8000-000000000201';
  other_patient_id uuid := '00000000-0000-4000-8000-000000000202';
  school_id uuid := '00000000-0000-4000-8000-000000000010';
  original_assign uuid := '00000000-0000-4000-8000-000000000301';
  first_assign uuid;
  second_assign uuid;
  next_stage_assign uuid;
  first_note jsonb;
  second_note jsonb;
  next_stage_note jsonb;
  before_existing jsonb;
begin
  select to_jsonb(a) into before_existing from public.student_room_assignments a where a.id = original_assign;
  perform set_config('request.jwt.claim.sub', admin_id::text, false);

  first_note := public.save_room_opening_nurse_note(11, patient_id, 'Admission handoff', 'Admitted overnight.', null);
  if first_note->>'content' is distinct from 'Admitted overnight.' then
    raise exception 'The opening note did not persist.';
  end if;
  if public.save_room_opening_nurse_note(11, patient_id, 'Admission handoff', 'Admitted overnight.', null)
     is distinct from first_note then
    raise exception 'A replay of a completed save was not idempotent.';
  end if;
  if public.get_room_opening_nurse_note(11, patient_id, null) is distinct from first_note
     or public.get_room_opening_nurse_note(12, patient_id, null) is not null then
    raise exception 'The authoring readback crossed into the next stage.';
  end if;
  begin
    perform public.save_room_opening_nurse_note(11, other_patient_id, 'Wrong patient', 'Invalid link', null);
    raise exception 'An unrelated patient was accepted.';
  exception when no_data_found then null;
  end;

  insert into public.student_room_assignments (student_id, room_id, school_id)
  values (student_id, 11, school_id) returning id into first_assign;
  second_note := public.save_room_opening_nurse_note(11, patient_id, 'Updated handoff',
    'Additional handoff observation.', (first_note->>'id')::uuid);
  if second_note->>'content' is distinct from 'Additional handoff observation.' then
    raise exception 'The replacement opening note did not persist.';
  end if;
  begin
    perform public.save_room_opening_nurse_note(11, patient_id, 'Stale write', 'Must remain unchanged', (first_note->>'id')::uuid);
    raise exception 'The stale revision was accepted.';
  exception when serialization_failure then null;
  end;

  next_stage_note := public.save_room_opening_nurse_note(12, patient_id, 'Day two nursing',
    'Day two observations.', null);
  insert into public.student_room_assignments (student_id, room_id, school_id)
  values (student_id, 11, school_id) returning id into second_assign;
  insert into public.student_room_assignments (student_id, room_id, school_id)
  values (student_id, 12, school_id) returning id into next_stage_assign;

  perform set_config('request.jwt.claim.sub', student_id::text, false);
  if public.get_room_opening_nurse_note(11, patient_id, first_assign) is not null
     or public.get_room_opening_nurse_note(12, patient_id, next_stage_assign) is not null then
    raise exception 'An unstarted stage was readable.';
  end if;
  update public.student_room_assignments set status = 'in_progress' where id in (first_assign, second_assign);
  update public.student_room_assignments set status = 'bedside', window_start = now() + interval '2 hours'
    where id = next_stage_assign;
  if public.get_room_opening_nurse_note(12, patient_id, next_stage_assign) is not null then
    raise exception 'A future stage was readable.';
  end if;
  update public.student_room_assignments set window_start = now() where id = next_stage_assign;
  if public.get_room_opening_nurse_note(11, patient_id, original_assign) is not null
     or public.get_room_opening_nurse_note(11, patient_id, first_assign) is distinct from first_note
     or public.get_room_opening_nurse_note(11, patient_id, second_assign) is distinct from second_note
     or public.get_room_opening_nurse_note(12, patient_id, next_stage_assign) is distinct from next_stage_note
     or public.get_room_opening_nurse_note(11, patient_id, next_stage_assign) is not null
     or public.get_room_opening_nurse_note(11, patient_id, null) is not null then
    raise exception 'Learner readback crossed a room, assignment or revision boundary.';
  end if;
  begin
    update public.assignment_opening_entries set payload = '{}'::jsonb where assignment_id = second_assign;
    raise exception 'The persisted opening-note snapshot was mutable.';
  exception when check_violation then null;
  end;
  begin
    perform public.save_room_opening_nurse_note(11, patient_id, 'Invalid learner write', 'No write permission', null);
    raise exception 'The authoring endpoint accepted a learner.';
  exception when insufficient_privilege then null;
  end;
  -- A saved assignment can outlive the original school membership or learner role.
  update public.profiles p set school_id = '00000000-0000-4000-8000-000000000099' where p.id = student_id;
  if public.get_room_opening_nurse_note(11, patient_id, first_assign) is not null then
    raise exception 'Former school assignment was still visible through the opening chart reader.';
  end if;
  update public.profiles p set school_id = '00000000-0000-4000-8000-000000000010', role = 'school_admin' where p.id = student_id;
  if public.get_room_opening_nurse_note(11, patient_id, first_assign) is not null then
    raise exception 'An administrator used a learner-only read.';
  end if;
  update public.profiles p set role = 'test_user' where p.id = student_id;
  if public.get_room_opening_nurse_note(11, patient_id, first_assign) is null then
    raise exception 'The owning test account lost its school-scoped assignment.';
  end if;
  update public.profiles p set role = 'student' where p.id = student_id;

  perform set_config('request.jwt.claim.sub', other_student_id::text, false);
  if public.get_room_opening_nurse_note(11, patient_id, first_assign) is not null then
    raise exception 'A second learner saw a note outside their attempt.';
  end if;

  if has_table_privilege('authenticated', 'public.assignment_opening_entries', 'SELECT')
     or has_function_privilege('authenticated', 'public.read_assignment_opening_entry(uuid,bigint,uuid,text)', 'EXECUTE')
     or has_table_privilege('authenticated', 'public.room_opening_nurse_notes', 'SELECT')
     or has_function_privilege('anon', 'public.get_room_opening_nurse_note(bigint,uuid,uuid)', 'EXECUTE')
     or (select to_jsonb(a) from public.student_room_assignments a where a.id = original_assign) is distinct from before_existing then
    raise exception 'Direct table access or a change to the completed attempt was detected.';
  end if;
end $$;
select 'opening nurse note integration: ok' as result;
