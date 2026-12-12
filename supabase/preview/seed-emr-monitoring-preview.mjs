// Synthetic seed for the isolated EMR monitoring preview. Emits SQL on stdout. No real people, no case content.
//   ACCOUNTS=/path/to/accounts.json node supabase/preview/seed-emr-monitoring-preview.mjs <fixture-configs.json> | psql ...
// accounts.json holds the synthetic users (ids, emails, roles); it is NOT committed.
import fs from 'node:fs';
import crypto from 'node:crypto';
const accounts = JSON.parse(fs.readFileSync(process.env.ACCOUNTS, 'utf8'));
const configs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const uuidFor = (name) => { const h = crypto.createHash('sha1').update(`p85:${name}`).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const S = accounts.ids;
const out = [];
out.push(`insert into public.schools (id, name, slug) values (${q(S.schoolA)}, 'Synthetic School A', 'school-a'), (${q(S.schoolB)}, 'Synthetic School B', 'school-b');`);
for (const u of accounts.users) out.push(`insert into public.profiles (id, email, full_name, role, school_id, is_admin, learner_program) values (${q(u.id)}, ${q(u.email)}, ${q(u.full_name)}, ${q(u.role)}, ${q(S[u.school])}, ${u.role !== 'student'}, 'medical');`);
const rooms = [
  { id: 1001, n: 'SYN-1', label: 'Synthetic Room 1 · fetal strip connected from the start', cfg: 'stage-1', first: 'Synthetic', last: 'Patient One' },
  { id: 1002, n: 'SYN-2', label: 'Synthetic Room 2 · fetal strip after order + connection', cfg: 'stage-4', first: 'Synthetic', last: 'Patient Two' },
  { id: 1003, n: 'SYN-3', label: 'Synthetic Room 3 · postpartum, maternal channels only', cfg: 'stage-3', first: 'Synthetic', last: 'Patient Three' },
];
for (const r of rooms) {
  const pid = uuidFor(`patient-${r.id}`);
  out.push(`insert into public.patients (id, first_name, last_name, mrn, gender, date_of_birth, admission_date, weight_kg, code_status, school_id) values (${q(pid)}, ${q(r.first)}, ${q(r.last)}, ${q(`SYN-MRN-${r.id}`)}, 'Female', '1995-01-01', '2026-12-12', 72, 'Full code', null);`);
  out.push(`insert into public.rooms (id, room_number, patient_id, is_active, learner_program, objective, case_goals, available_school_ids) overriding system value values (${r.id}, ${q(r.n)}, ${q(pid)}, true, 'medical', ${q(r.label)}, 'Synthetic placeholder room. No case content.', array[${q(S.schoolA)}, ${q(S.schoolB)}]);`);
  out.push(`update public.patients set room_id = ${r.id} where id = ${q(pid)};`);
  out.push(`insert into public.emr_monitoring_room_configs (room_id, config, config_version, updated_by) values (${r.id}, ${q(JSON.stringify(configs[r.cfg]))}::jsonb, 1, ${q(S.superadmin)});`);
}
const asg = [['a1-r1001', 'learnerA1', 'schoolA', 1001], ['a1-r1002', 'learnerA1', 'schoolA', 1002], ['a1-r1003', 'learnerA1', 'schoolA', 1003], ['a2-r1001', 'learnerA2', 'schoolA', 1001], ['b1-r1001', 'learnerB1', 'schoolB', 1001], ['b1-r1002', 'learnerB1', 'schoolB', 1002]];
for (const [name, who, school, room] of asg) out.push(`insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program) values (${q(uuidFor(name))}, ${q(S[who])}, ${room}, ${q(S[school])}, ${q(S.superadmin)}, 'assigned', false, 'medical');`);
console.log(out.join('\n'));
console.error(JSON.stringify(Object.fromEntries(asg.map(([name, who, , room]) => [name, { assignmentId: uuidFor(name), learner: who, room }])), null, 1));
