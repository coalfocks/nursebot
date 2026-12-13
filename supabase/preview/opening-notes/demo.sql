-- ISOLATED p88notes PREVIEW DEMO DATA. Synthetic placeholder text only (Connor authors the real text). Runs after seed.sql.
-- Authors sets through the same function a Super Admin uses, then starts two of learner B's attempts so the frozen
-- learner view has something to show.
\set ON_ERROR_STOP on
select set_config('request.jwt.claims', '{"sub":"b8800000-0000-4000-8000-0000000000e1","role":"authenticated"}', true);
select public.emr_opening_notes_save('5c880000-0000-4000-8000-000000000001', 4102, '9b880000-0000-4000-8000-000000000001', $j$[
 {"id":"d8800000-0000-4000-8000-000000000b01","kind":"opening","discipline":"Nursing","timeKind":"shift","caseDay":null,"shiftLabel":"Day shift","title":"Synthetic opening nursing note (stage B)","body":"Synthetic placeholder note. Connor will author the opening nursing text for stage B.\n\nSecond paragraph of placeholder text so the expanded view has something to scroll.","planOnly":false},
 {"id":"d8800000-0000-4000-8000-000000000b02","kind":"earlier","discipline":"Physician","timeKind":"case_day","caseDay":1,"shiftLabel":null,"title":"Synthetic earlier physician entry","body":"Synthetic placeholder note (completed visit).","planOnly":false},
 {"id":"d8800000-0000-4000-8000-000000000b03","kind":"earlier","discipline":"Nursing","timeKind":"shift","caseDay":null,"shiftLabel":"Night shift","title":"Synthetic plan for next shift","body":"Synthetic placeholder plan (not a completed visit).","planOnly":true}
]$j$::jsonb, 0, 'e8800000-0000-4000-8000-0000000d0b01');
select public.emr_opening_notes_save('5c880000-0000-4000-8000-000000000001', 4101, '9b880000-0000-4000-8000-000000000001', $j$[
 {"id":"d8800000-0000-4000-8000-000000000a01","kind":"opening","discipline":"Nursing","timeKind":"case_day","caseDay":0,"shiftLabel":null,"title":"Synthetic opening nursing note (stage A)","body":"Synthetic placeholder note. Connor will author the opening nursing text for stage A.","planOnly":false}
]$j$::jsonb, 0, 'e8800000-0000-4000-8000-0000000d0a01');
update public.student_room_assignments set status = 'in_progress' where id in ('a8800000-0000-4000-8000-0000000000b1', 'a8800000-0000-4000-8000-0000000000b2');
