// Synthetic assignments for retesting the assignment lifecycle (isolated preview only). Re-runnable: it replaces its own rows.
// Times are relative to the moment it runs, so run it again to re-time them.
//   ACCOUNTS=/path/accounts.json node supabase/preview/seed-lifecycle-fixtures.mjs <fixture-configs.json> | psql ...
import fs from 'node:fs';
import crypto from 'node:crypto';
const accounts = JSON.parse(fs.readFileSync(process.env.ACCOUNTS, 'utf8'));
const configs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const S = accounts.ids;
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const uuidFor = (name) => { const h = crypto.createHash('sha1').update(`p85:${name}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const fx = [
  // name, learner, school, room, status, is_sandbox, window_start, effective_date, case_started_at, completed_at
  ['lc-early-r1001', 'learnerA2', 'schoolA', 1001, 'assigned', false, "now() + interval '6 hours'", "now() + interval '6 hours'", null, null],
  ['lc-done-notrace-r1003', 'learnerA2', 'schoolA', 1003, 'completed', false, null, null, "now() - interval '20 minutes'", "now() - interval '10 minutes'"],
  ['lc-done-75s-r1002', 'learnerA2', 'schoolA', 1002, 'completed', false, null, null, "now() - interval '300 seconds'", "now() - interval '225 seconds'"],
  ['lc-active-300s-r1001', 'learnerA2', 'schoolA', 1001, 'in_progress', false, null, null, "now() - interval '300 seconds'", null],
  ['lc-sandbox-early-r1003', 'learnerB1', 'schoolB', 1003, 'assigned', true, "now() + interval '6 hours'", "now() + interval '6 hours'", null, null],
];
const out = [];
const ids = fx.map((f) => `'${uuidFor(f[0])}'::uuid`).join(', ');
out.push(`delete from public.emr_monitoring_attempts where assignment_id in (${ids});`);
out.push(`delete from public.student_room_assignments where id in (${ids});`);
for (const [name, who, school, room, status, sandbox, ws, ed, cs, ca] of fx) {
  out.push(`insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program, window_start, effective_date, case_started_at, completed_at) values (${q(uuidFor(name))}, ${q(S[who])}, ${room}, ${q(S[school])}, ${q(S.superadmin)}, ${q(status)}, ${sandbox}, 'medical', ${ws ?? 'null'}, ${ed ?? 'null'}, ${cs ?? 'null'}, ${ca ?? 'null'});`);
}
// The "case started 300s ago, completed at 75s" fixture already has a running attempt (as if the learner had been in Monitoring):
// room 1002 settings as saved, fetal strip connected at 60s (before completion), clock started with the case.
const cfg = JSON.stringify(configs['stage-4']).replace(/'/g, "''");
out.push(`insert into public.emr_monitoring_attempts (assignment_id, student_id, school_id, room_id, frozen_config, frozen_config_version, started_at, fetal_state) values (${q(uuidFor('lc-done-75s-r1002'))}, ${q(S.learnerA2)}, ${q(S.schoolA)}, 1002, '${cfg}'::jsonb, 1, (select case_started_at from public.student_room_assignments where id = ${q(uuidFor('lc-done-75s-r1002'))}), '{"prerequisiteAtSec": null, "orderAtSec": 30, "connectedAtSec": 60}'::jsonb);`);
console.log(out.join('\n'));
console.error(JSON.stringify(Object.fromEntries(fx.map((f) => [f[0], { assignmentId: uuidFor(f[0]), learner: f[1], room: f[3] }])), null, 1));
