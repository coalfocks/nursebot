-- ISOLATED p90hdr PREVIEW SEED (Case Builder publish check). One synthetic blueprint whose generated nurse text says DNR/DNI
-- and whose patient section has NO authored code status: publishing must keep the nurse text (one authored-course block)
-- and leave the new patient's code status unset (conflict), never Full Code. Placeholder text only; never run on a shared DB.
\set ON_ERROR_STOP on
insert into public.case_blueprints (id, school_id, title, specialty, difficulty, objectives, room_number, admitting_hpi, generation_status,
  generated_at, encounter_type, hospital_stay_days, hospital_timeline, generation_package)
values ('cb900000-0000-4000-8000-000000000501', '5c900000-0000-4000-8000-000000000001', 'SYN Case Builder DNR (preview)', 'Medicine', 'moderate',
  'Synthetic objective (preview)', 'CB-501', 'Synthetic HPI (preview)', 'completed', '2026-12-14T00:00:00Z', 'inpatient', 1,
  '{"encounterType":"inpatient","stayDays":1,"priorContextHours":12,"entries":[
     {"id":"admit","kind":"admission","hospitalDay":1,"relativeHoursBeforeEncounter":20,"title":"Admission H&P","content":"Synthetic admission note."},
     {"id":"page","kind":"nurse_page","hospitalDay":1,"relativeHoursBeforeEncounter":2,"title":"Page","content":"Synthetic page."}]}',
  '{"patient":{"demographics":{"firstName":"Synthetic","lastName":"CaseBuilder501","dateOfBirth":"1950-02-03","gender":"Other"}},
    "emr":{},"event":{"trigger":"Synthetic overnight event (preview)."},"orders":{},"bedside":{"patientChatEnabled":false},
    "nurse_chat":{"initialMessage":"Hi doctor, it is the synthetic night nurse calling about CB-501.","knownFacts":["Patient is DNR/DNI per signed POLST (synthetic)."]},
    "evaluation":{}}')
on conflict (id) do nothing;
-- SYN-OPENER: existing room whose nurse text has an opener above an already-rendered authored-course block. A full save
-- of an unrelated field (objective) must keep the opener and the single block byte-for-byte.
insert into public.patients (id, school_id, first_name, last_name, mrn, gender, date_of_birth, weight_kg, code_status, created_at, updated_at)
values ('9c900000-0000-4000-8000-000000000601', '5c900000-0000-4000-8000-000000000001', 'Synthetic', 'HeaderOpener', 'SYN-HDR-601', 'Other',
  '1960-01-01', 70, 'Full Code', '2026-12-14T00:00:00Z', '2026-12-14T00:00:00Z') on conflict (id) do nothing;
insert into public.rooms (id, room_number, school_id, role, objective, style, context, nurse_context, is_active, patient_id, hospital_timeline,
  encounter_type, hospital_stay_days, bedside_requirement)
overriding system value
values (9601, 'SYN-OPENER', '5c900000-0000-4000-8000-000000000001', 'Synthetic role', 'Synthetic objective v0', 'Synthetic style',
  E'Hi doctor, this is the synthetic night nurse calling about SYN-OPENER. Sats 91% on 2L (placeholder).\n\n[AUTHORED HOSPITAL COURSE]\nVerified chart history and trends (answer only when asked; do not volunteer a data dump or hidden goals):\n20 hours prior Admission H&P: Synthetic admission note.',
  E'Hi doctor, this is the synthetic night nurse calling about SYN-OPENER. Sats 91% on 2L (placeholder).\n\n[AUTHORED HOSPITAL COURSE]\nVerified chart history and trends (answer only when asked; do not volunteer a data dump or hidden goals):\n20 hours prior Admission H&P: Synthetic admission note.',
  true, '9c900000-0000-4000-8000-000000000601',
  '{"encounterType":"inpatient","stayDays":1,"priorContextHours":12,"entries":[
     {"id":"admit","kind":"admission","hospitalDay":1,"relativeHoursBeforeEncounter":20,"title":"Admission H&P","content":"Synthetic admission note."},
     {"id":"page","kind":"nurse_page","hospitalDay":1,"relativeHoursBeforeEncounter":2,"title":"Page","content":"Synthetic page."}]}',
  'inpatient', 1, 'situational')
on conflict (id) do nothing;
update public.patients set room_id = 9601 where id = '9c900000-0000-4000-8000-000000000601';
