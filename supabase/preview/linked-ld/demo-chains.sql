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

-- 04: who placed the key order. Conditions read the ledger as of the end of the previous stage; the room's goals are never touched.
insert into public.linked_case_variants (chain_id, stage_index, variant_key, priority, conditions, handoff, patient_state) values
  ('c0000004-0000-4000-8000-000000000004', 2, 'b-learner-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"learner"}]}',
     '{"opening_note":"[Placeholder wording] Handoff to B: the key order was placed by the learner in Stage A."}', '{"summary":"[Placeholder state] B, learner-order path"}'),
  ('c0000004-0000-4000-8000-000000000004', 2, 'b-team-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"team"}]}',
     '{"opening_note":"[Placeholder wording] Handoff to B: the key order was placed by the team in Stage A.","team_care":[{"role":"Team","text":"[Placeholder] key order placed by the team","minutes_before_start":5}]}', '{"summary":"[Placeholder state] B, team-order path"}'),
  ('c0000004-0000-4000-8000-000000000004', 2, 'b-default', 0, '{}',
     '{"opening_note":"[Placeholder wording] Handoff to B: no key order was placed in Stage A."}', '{"summary":"[Placeholder state] B, no-order path"}'),
  ('c0000004-0000-4000-8000-000000000004', 3, 'c-learner-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"learner"}]}',
     '{"opening_note":"[Placeholder wording] Handoff to C: the learner placed the key order in Stage A."}', '{"summary":"[Placeholder state] C, learner-order path"}'),
  ('c0000004-0000-4000-8000-000000000004', 3, 'c-team-order', 20, '{"all":[{"subject":"ld04-key-order","origin":"team"}]}',
     '{"opening_note":"[Placeholder wording] Handoff to C: the team placed the key order in Stage A."}', '{"summary":"[Placeholder state] C, team-order path"}'),
  ('c0000004-0000-4000-8000-000000000004', 3, 'c-default', 0, '{}',
     '{"opening_note":"[Placeholder wording] Handoff to C: no key order exists."}', '{"summary":"[Placeholder state] C, no-order path"}'),
-- 05: ordered only vs started then held in B. An order is not a dose.
  ('c0000005-0000-4000-8000-000000000005', 2, 'b-ordered', 10, '{"all":[{"subject":"ld05-key-order","state":"ordered"}]}',
     '{"opening_note":"[Placeholder wording] Handoff to B: the key order was placed in Stage A and is pending (no dose given)."}', '{"summary":"[Placeholder state] B, order pending"}'),
  ('c0000005-0000-4000-8000-000000000005', 2, 'b-default', 0, '{}',
     '{"opening_note":"[Placeholder wording] Handoff to B: no key order was placed in Stage A."}', '{"summary":"[Placeholder state] B, no order"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-held-after-start', 30, '{"all":[{"subject":"ld05-key-order","state":"held","ever":"started"}]}',
     '{"opening_note":"[Placeholder wording] Handoff to C: the key order was started in Stage B and then held."}', '{"summary":"[Placeholder state] C, started then held"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-started', 20, '{"all":[{"subject":"ld05-key-order","state":"started"}]}',
     '{"opening_note":"[Placeholder wording] Handoff to C: the key order was started in Stage B and is running."}', '{"summary":"[Placeholder state] C, started"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-ordered-only', 10, '{"all":[{"subject":"ld05-key-order","state":"ordered","doses_given":false}]}',
     '{"opening_note":"[Placeholder wording] Handoff to C: the key order is still pending, never started, no dose given."}', '{"summary":"[Placeholder state] C, order pending"}'),
  ('c0000005-0000-4000-8000-000000000005', 3, 'c-default', 0, '{}',
     '{"opening_note":"[Placeholder wording] Handoff to C: no key order exists."}', '{"summary":"[Placeholder state] C, no order"}');

update public.linked_case_chains set is_active = true where chain_key in ('LD-04', 'LD-05');
