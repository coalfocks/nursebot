#!/usr/bin/env python3
"""Regenerates seed.sql: scenario assignments for the learner feedback UI preview (synthetic).
Inputs: ui-fixtures.json from supabase/tests/feedback-harness/real-db/ui-fixture-gen.ts (real function output) and the harness manifests.
Usage: python3 make-seed.py /tmp/ui-fixtures.json > seed.sql   (run from the repo root)"""
import json, subprocess, sys, os
fx = json.load(open(sys.argv[1]))
root = os.getcwd()
code = 'import { OPENER_ONLY, CONTROL } from "file://%s/supabase/tests/feedback-harness/fixtures.ts"; console.log(JSON.stringify({opener: OPENER_ONLY, activity: CONTROL}));' % root
open('/tmp/mf.ts', 'w').write(code)
man = json.loads(subprocess.run(['deno', 'run', '-A', '/tmp/mf.ts'], capture_output=True, text=True, check=True).stdout)
RES = ['feedback_status','feedback_error','communication_score','mdm_score','communication_breakdown','mdm_breakdown','learning_objectives','nurse_feedback','feedback_generated_at','scoring_start_at','rubric_version','assessment_case_key_version','assessment_version','source_event_ids','technical_incomplete','safety_result','feedback_debrief']
EMPTY = {k: None for k in RES}; EMPTY.update({'source_event_ids': [], 'technical_incomplete': False})
def failed(): d = dict(EMPTY); d.update({'feedback_status': 'failed', 'feedback_error': 'Edge Function returned a non-2xx status code'}); return d
def saved(src): d = dict(EMPTY); d.update(src); return d
lit = lambda v: "$j$" + json.dumps(v) + "$j$::jsonb"
ids = {n: 'c3000000-0000-4000-8000-00000000000%d' % n for n in range(1, 6)}
sc = [
 (1, 1001, 'Failed opener, then Retry', 'Learner A1 completed the case but sent nothing after the first nurse page (the Room 210 shape), and the old run failed. Click Retry: the server records "no learner activity", so the sidebar shows "No score assigned", and View full review / Print show the ungraded review.', failed(), man['opener'], None),
 (2, 1002, 'Genuine 0/5 (saved)', 'A real graded attempt whose scores are genuinely 0 and 0. The sidebar, full review and print must show 0, never "not scored". Retry keeps the saved review.', saved(fx['genuine_0_0']), man['activity'], None),
 (3, 1003, 'Lost response, result saved on the server', 'Failed row with real learner activity. Click Retry: the server grades it (a few seconds) but the gateway drops the reply. The page should then show the saved result with no error banner (owner-scoped read-only check).', failed(), man['activity'], 'drop'),
 (4, 1001, 'Denied retry (synthetic 403)', 'Failed row with real activity. Click Retry: the gateway answers a synthetic 403 and the row stays as it was. The page shows the failed state with the denial; nothing is written by the browser.', failed(), man['activity'], 'deny'),
 (5, 1002, 'Control: saved 4/3 review', 'A normal graded attempt. Sidebar, full review and print; Retry keeps the saved review.', saved(fx['scored_4_3']), man['activity'], None),
]
L = ["-- ISOLATED PREVIEW ONLY (synthetic data). Scenario assignments for the learner feedback UI preview.",
     "-- Needs the schema clone + schema-ext.sql + the guarded migration. Re-running re-creates every scenario.", "\\set ON_ERROR_STOP on",
     "delete from public.preview_ui_scenarios;", "delete from public.fixture_manifest where assignment_id::text like 'c3000000-%';", "delete from public.student_room_assignments where id::text like 'c3000000-%';",
     "with a1 as (select id, school_id from public.profiles where email = 'p85.learner.a1@example.test'), sa as (select id from public.profiles where role = 'super_admin' limit 1)\n"
     "insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program, case_started_at, completed_at, student_progress_note, feedback_status, updated_at)\n"
     "select v.id::uuid, a1.id, v.room, a1.school_id, sa.id, 'completed', false, 'medical', now() - interval '40 minutes', now() - interval '10 minutes', '', 'failed', now()\n"
     "from a1, sa, (values\n" + ",\n".join("  ('%s', %d)" % (ids[n], room) for n, room, *_ in sc) + "\n) as v(id, room);"]
for n, room, label, desc, initial, manifest, chaos in sc:
    L.append("insert into public.fixture_manifest (assignment_id, manifest) values ('%s', %s);" % (ids[n], lit(manifest)))
    L.append("insert into public.preview_ui_scenarios (assignment_id, position, label, description, initial, chaos) values ('%s', %d, $q$%s$q$, $q$%s$q$, %s, %s);" % (ids[n], n, label, desc, lit(initial), ("'%s'" % chaos) if chaos else 'null'))
    sets = ", ".join("%s = r.%s" % (k, k) for k in RES)
    L.append("update public.student_room_assignments a set %s from public.preview_ui_scenarios s, lateral jsonb_populate_record(null::public.student_room_assignments, s.initial) r where s.assignment_id = a.id and a.id = '%s';" % (sets, ids[n]))
print("\n".join(L))
