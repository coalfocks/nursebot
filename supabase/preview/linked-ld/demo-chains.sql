-- ISOLATED PREVIEW / TEST ONLY (synthetic). Demo chains for linked L&D stays 04 (rooms 36-38) and 05 (rooms 39-41).
-- Every string is a PLACEHOLDER until faculty supplies wording and clinical rules. Needs :school_id (psql -v school_id=<uuid>).
-- Re-running is safe: it re-creates the two demo chains' stages and variants. Never run against a shared database.
\set ON_ERROR_STOP on
insert into public.patients (id, school_id, first_name, last_name) values
  ('11111111-0004-4000-8000-000000000004', :'school_id', 'Synthetic', 'Patient-04'),
  ('11111111-0005-4000-8000-000000000005', :'school_id', 'Synthetic', 'Patient-05')
on conflict (id) do nothing;

insert into public.rooms (id, room_number, school_id, patient_id, continues_from, case_goals) values
  (36, 'LD-04-A', :'school_id', '11111111-0004-4000-8000-000000000004', null, '[Placeholder goals 04-A]'),
  (37, 'LD-04-B', :'school_id', '11111111-0004-4000-8000-000000000004', 36,   '[Placeholder goals 04-B]'),
  (38, 'LD-04-C', :'school_id', '11111111-0004-4000-8000-000000000004', 37,   '[Placeholder goals 04-C]'),
  (39, 'LD-05-A', :'school_id', '11111111-0005-4000-8000-000000000005', null, '[Placeholder goals 05-A]'),
  (40, 'LD-05-B', :'school_id', '11111111-0005-4000-8000-000000000005', 39,   '[Placeholder goals 05-B]'),
  (41, 'LD-05-C', :'school_id', '11111111-0005-4000-8000-000000000005', 40,   '[Placeholder goals 05-C]')
on conflict (id) do update set patient_id = excluded.patient_id, continues_from = excluded.continues_from, case_goals = excluded.case_goals;

delete from public.linked_case_chains where chain_key in ('LD-04', 'LD-05');
insert into public.linked_case_chains (id, chain_key, title, school_id, patient_id) values
  ('c0000004-0000-4000-8000-000000000004', 'LD-04', 'Linked L&D 04: learner vs team order (placeholder)', :'school_id', '11111111-0004-4000-8000-000000000004'),
  ('c0000005-0000-4000-8000-000000000005', 'LD-05', 'Linked L&D 05: ordered vs started then held (placeholder)', :'school_id', '11111111-0005-4000-8000-000000000005');
insert into public.linked_case_chain_stages (chain_id, stage_index, room_id) values
  ('c0000004-0000-4000-8000-000000000004', 1, 36), ('c0000004-0000-4000-8000-000000000004', 2, 37), ('c0000004-0000-4000-8000-000000000004', 3, 38),
  ('c0000005-0000-4000-8000-000000000005', 1, 39), ('c0000005-0000-4000-8000-000000000005', 2, 40), ('c0000005-0000-4000-8000-000000000005', 3, 41);

-- Variants: faculty conditions select the PATIENT STATE (summary, vitals) and an optional team narrative for B/C. They never assert
-- order history: the opening handoff's order history is generated from the learner's ledger at open (history templates below).
-- 04: who placed the key order. 05: ordered only vs started then held. Room goals are never touched.
insert into public.linked_case_variants (chain_id, stage_index, variant_key, priority, conditions, handoff, patient_state) values
  ('c0000004-0000-4000-8000-000000000004', 2, 'b-learner-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"learner"}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] B, learner-order variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] B, learner-order variant"}'),
  ('c0000004-0000-4000-8000-000000000004', 2, 'b-team-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"team"}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] B, team-order variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger.", "team_care": [{"role": "Team", "text": "[PLACEHOLDER team narrative] the team gives a verbal handoff (actual team orders are listed from the ledger, separately)", "minutes_before_start": 5}]}', '{"summary": "[PLACEHOLDER patient state] B, team-order variant"}'),
  ('c0000004-0000-4000-8000-000000000004', 2, 'b-default', 0, '{}',
     '{"opening_note": "[PLACEHOLDER patient-state note] B, default variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] B, default variant"}'),
  ('c0000004-0000-4000-8000-000000000004', 3, 'c-learner-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"learner"}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] C, learner-order variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] C, learner-order variant"}'),
  ('c0000004-0000-4000-8000-000000000004', 3, 'c-team-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"team"}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] C, team-order variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] C, team-order variant"}'),
  ('c0000004-0000-4000-8000-000000000004', 3, 'c-default', 0, '{}',
     '{"opening_note": "[PLACEHOLDER patient-state note] C, default variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] C, default variant"}'),
  ('c0000005-0000-4000-8000-000000000005', 2, 'b-ordered', 10, '{"all":[{"subject":"ld05-key-order","state":"ordered"}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] B, order-pending variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] B, order-pending variant"}'),
  ('c0000005-0000-4000-8000-000000000005', 2, 'b-default', 0, '{}',
     '{"opening_note": "[PLACEHOLDER patient-state note] B, default variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] B, default variant"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-held-after-start', 30, '{"all":[{"subject":"ld05-key-order","state":"held","ever":"started"}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] C, held-after-start variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] C, held-after-start variant"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-started', 20, '{"all":[{"subject":"ld05-key-order","state":"started"}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] C, running variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] C, running variant"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-ordered-only', 10, '{"all":[{"subject":"ld05-key-order","state":"ordered","doses_given":false}]}',
     '{"opening_note": "[PLACEHOLDER patient-state note] C, order-pending variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] C, order-pending variant"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-default', 0, '{}',
     '{"opening_note": "[PLACEHOLDER patient-state note] C, default variant (selected by a faculty condition). Order history is NOT stated here: it is generated from this learner ledger."}', '{"summary": "[PLACEHOLDER patient state] C, default variant"}');

-- Faculty-editable HISTORY PLACEHOLDER per order subject ({history} = this learner's ledger history through the last completed stage).
-- PLACEHOLDER wording only; Connor's team supplies real wording and clinical rules later.
delete from public.linked_case_history_templates where chain_id in ('c0000004-0000-4000-8000-000000000004', 'c0000005-0000-4000-8000-000000000005');
insert into public.linked_case_history_templates (chain_id, subject_key, subject_label, template, no_order_text, sort) values
  ('c0000004-0000-4000-8000-000000000004', 'ld04-key-order', 'key order', '[PLACEHOLDER] Key order history: {history}', 'no order', 10),
  ('c0000005-0000-4000-8000-000000000005', 'ld05-key-order', 'key order', '[PLACEHOLDER] Key order history: {history}', 'no order', 10);

update public.linked_case_chains set is_active = true where chain_key in ('LD-04', 'LD-05');
