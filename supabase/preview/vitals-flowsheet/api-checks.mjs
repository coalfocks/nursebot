// ISOLATED p87vit PREVIEW QA (API). Synthetic data only. Never point at a shared/production database.
// usage: ACCOUNTS=~/p87vit-backend/accounts.json LIB=~/p87vit-backend/lib BASE=http://127.0.0.1:55723 ANON=<anon key> node api-checks.mjs
// LIB = esbuild bundles of src/features/emr/lib/{vitalFlowsheet,scope}.ts (the shipped read logic).
import fs from 'node:fs';
import crypto from 'node:crypto';
const { users } = JSON.parse(fs.readFileSync(process.env.ACCOUNTS));
const { resolveFlowsheetVitals, selectLatestFlowsheetVitals } = await import(`${process.env.LIB}/vitalFlowsheet.js`);
const { scopeMatchesContext, resolveOverrideScope } = await import(`${process.env.LIB}/scope.js`);
const BASE = process.env.BASE, ANON = process.env.ANON;
const PATIENT = '9b000000-0000-4000-8000-000000000001';
const LINEAGE = { 3101: [3101], 3102: [3102, 3101], 3201: [3201] };
const results = []; const ok = (group, name, pass, detail = '') => { results.push({ group, name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} [${group}] ${name}${detail ? ' — ' + detail : ''}`); };
const login = async (email) => { const u = users.find((x) => x.email === email); const r = await fetch(`${BASE}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: u.password }) }); return (await r.json()).access_token; };
const tok = {}; for (const u of users) tok[u.email.split('@')[0].replace('p87vit.', '')] = await login(u.email);
const rest = async (path, token, init = {}) => { const r = await fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { apikey: ANON, authorization: `Bearer ${token ?? ANON}`, 'content-type': 'application/json', ...(init.headers ?? {}) } }); const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { status: r.status, body: b }; };
const rpc = (name, args, token) => rest(`rpc/${name}`, token, { method: 'POST', body: JSON.stringify(args) });
const SA = tok['superadmin'];
const rawRows = async () => (await rest(`vital_signs?patient_id=eq.${PATIENT}&deleted_at=is.null&order=timestamp.desc,created_at.desc`, SA)).body;
const legacyRows = async () => (await rest(`vital_signs?patient_id=eq.${PATIENT}&deleted_at=is.null&order=updated_at.desc,timestamp.desc`, SA)).body;
const map = (row) => ({ id: row.id, patientId: row.patient_id, assignmentId: row.assignment_id ?? undefined, roomId: row.room_id ?? undefined, overrideScope: resolveOverrideScope(row.override_scope, row.assignment_id, row.room_id), timestamp: row.timestamp, temperatureRaw: row.temperature ?? undefined, bloodPressureSystolic: row.blood_pressure_systolic ?? undefined, bloodPressureDiastolic: row.blood_pressure_diastolic ?? undefined, heartRate: row.heart_rate ?? undefined, respiratoryRate: row.respiratory_rate ?? undefined, oxygenSaturation: row.oxygen_saturation ?? undefined, oxygenDevice: row.oxygen_device ?? undefined, oxygenFlowLpm: row.oxygen_flow_lpm ?? undefined, pain: row.pain ?? undefined, correctsVitalId: row.corrects_vital_id, effectiveFrom: row.effective_from, version: row.version, flowsheetExactRoom: row.flowsheet_exact_room, createdAt: row.created_at });
const view = async ({ roomId, assignmentId }) => {
  const rows = (await rawRows()).map(map);
  let attemptStartedAt = null;
  if (assignmentId) attemptStartedAt = (await rest(`student_room_assignments?id=eq.${assignmentId}&select=case_started_at`, SA)).body[0]?.case_started_at ?? null;
  const scoped = rows.filter((v) => scopeMatchesContext(v.overrideScope ?? 'baseline', v.roomId ?? null, LINEAGE[roomId], v.assignmentId ?? null, assignmentId));
  const ids = new Set(scoped.map((v) => v.id));
  const resolved = resolveFlowsheetVitals([...scoped, ...rows.filter((v) => !ids.has(v.id))], { roomId, assignmentId, attemptStartedAt }).filter((v) => ids.has(v.id));
  return resolved.map(({ previous, ...v }) => ({ ...v, previous: previous.map((p) => p.id) }));
};
const hash = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const ATT = { completedA: 'a7000000-0000-4000-8000-0000000000a0', inProgressA: 'a7000000-0000-4000-8000-0000000000a1', notStartedB: 'a7000000-0000-4000-8000-0000000000b1', otherSchoolC: 'a7000000-0000-4000-8000-0000000000c1', stageA: 'a7000000-0000-4000-8000-0000000000a2', roomY: 'a7000000-0000-4000-8000-0000000000f1' };
const ctx = { completedA: { roomId: 3102, assignmentId: ATT.completedA }, inProgressA: { roomId: 3102, assignmentId: ATT.inProgressA }, notStartedB: { roomId: 3102, assignmentId: ATT.notStartedB }, otherSchoolC: { roomId: 3102, assignmentId: ATT.otherSchoolC }, stageA: { roomId: 3101, assignmentId: ATT.stageA }, roomY: { roomId: 3201, assignmentId: ATT.roomY }, authorB: { roomId: 3102 }, authorA: { roomId: 3101 }, authorY: { roomId: 3201 } };
const before = {}; for (const [k, c] of Object.entries(ctx)) before[k] = hash(await view(c));
const T1 = '7c000000-0000-4000-8000-0000000000b1', T3 = '7c000000-0000-4000-8000-0000000000b3';

// F. access matrix (before any SA edit so a denied call cannot have changed data)
const denied = [];
for (const who of ['testuser.a', 'learner.b', 'learner.c', 'admin.school1', 'admin.school2', null]) {
  const c = await rpc('emr_vitals_flowsheet_correct', { p_vital_id: T1, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 1 } }, who ? tok[who] : null);
  const a = await rpc('emr_vitals_flowsheet_add', { p_room_id: 3102, p_patient_id: PATIENT, p_collected_at: '2026-12-13T11:00:00Z', p_values: { heart_rate: 1 } }, who ? tok[who] : null);
  denied.push(`${who ?? 'anon'}:${c.status}/${c.body?.code ?? ''}:${a.status}/${a.body?.code ?? ''}`);
  ok('F', `${who ?? 'anon'} correct+add denied`, c.status >= 400 && a.status >= 400 && ['42501'].includes(c.body?.code) && ['42501'].includes(a.body?.code), `correct ${c.status} ${c.body?.code} ${c.body?.message}; add ${a.status} ${a.body?.code}`);
}
ok('F', 'no rows changed by denied calls', hash(await rawRows()) === hash(await rawRows()) && (await rawRows()).length === 5);

// A. reproduce the Overview bug (legacy updated_at order) and the fix
const sa0 = await view(ctx.authorB);
ok('A', 'before edits: latest by collection time is t3', selectLatestFlowsheetVitals(sa0)?.id === T3);
const corr = await rpc('emr_vitals_flowsheet_correct', { p_vital_id: T1, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 130, temperature: 98.6 } }, SA);
ok('A', 'super admin correction of t1 allowed', corr.status === 200, `status ${corr.status}`);
const sa1 = await view(ctx.authorB);
const latest1 = selectLatestFlowsheetVitals(sa1);
ok('A', 'FIX: latest stays t3 after correcting t1 (exact values)', latest1?.id === T3 && latest1.heartRate === 92 && latest1.pain === 0 && latest1.oxygenFlowLpm === 0 && latest1.temperatureRaw === 98.2, JSON.stringify({ id: latest1?.id, hr: latest1?.heartRate, pain: latest1?.pain }));
const corrected = sa1.find((v) => v.correctsVitalId === T1);
ok('B', 'correction keeps collection timestamp + prior value', corrected && new Date(corrected.timestamp).getTime() === new Date('2026-12-12T08:00:00Z').getTime() && corrected.previous[0] === T1 && corrected.version === 2 && corrected.heartRate === 130 && corrected.temperatureRaw === 98.6 && corrected.oxygenDevice === 'Nasal cannula' && corrected.oxygenFlowLpm === 2);
ok('B', 'original t1 row retained unchanged', (await rawRows()).some((r) => r.id === T1 && Number(r.heart_rate) === 112));
const conflict = await rpc('emr_vitals_flowsheet_correct', { p_vital_id: T1, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 140 } }, SA);
ok('B', 'stale second correction of t1 -> 409 version_conflict', conflict.status === 409 && /version_conflict/.test(conflict.body?.message ?? ''), `${conflict.status} ${conflict.body?.message}`);
const wrongBase = await rpc('emr_vitals_flowsheet_correct', { p_vital_id: T3, p_room_id: 3102, p_base_version: 7, p_values: { heart_rate: 140 } }, SA);
ok('B', 'correction against a base version the row does not have -> 409', wrongBase.status === 409, `${wrongBase.status} ${wrongBase.body?.message}`);
const early = await rpc('emr_vitals_flowsheet_add', { p_room_id: 3102, p_patient_id: PATIENT, p_collected_at: '2026-12-12T07:00:00Z', p_values: { heart_rate: 100, pain: 0, oxygen_flow_lpm: 0, oxygen_device: 'Room air', oxygen_saturation: 93, temperature: 36.7 } }, SA);
ok('A', 'add observation at an earlier time allowed', early.status === 200, `${early.status} ${early.body?.message ?? ''}`);
ok('A', 'earlier observation does not displace latest', selectLatestFlowsheetVitals(await view(ctx.authorB))?.id === T3);
const late = await rpc('emr_vitals_flowsheet_add', { p_room_id: 3102, p_patient_id: PATIENT, p_collected_at: '2026-12-12T11:15:30.250Z', p_values: { heart_rate: 88, blood_pressure_systolic: 114, blood_pressure_diastolic: 72, pain: 0, oxygen_saturation: 98, oxygen_device: 'Room air', oxygen_flow_lpm: 0, temperature: 98.6, respiratory_rate: 16 } }, SA);
const sa2 = await view(ctx.authorB); const latest2 = selectLatestFlowsheetVitals(sa2);
ok('A', 'later observation becomes latest (exact values, ms timestamp)', latest2?.id === late.body?.id && latest2.pain === 0 && latest2.oxygenFlowLpm === 0 && latest2.temperatureRaw === 98.6 && new Date(latest2.timestamp).toISOString() === '2026-12-12T11:15:30.250Z', `${latest2?.timestamp}`);
const bad = await rpc('emr_vitals_flowsheet_add', { p_room_id: 3102, p_patient_id: PATIENT, p_collected_at: '2026-12-13T12:00:00Z', p_values: { oxygen_flow_lpm: -1 } }, SA);
ok('B', 'negative O2 flow rejected by DB', bad.status >= 400, `${bad.status} ${bad.body?.code}`);
const badPain = await rpc('emr_vitals_flowsheet_add', { p_room_id: 3102, p_patient_id: PATIENT, p_collected_at: '2026-12-13T12:00:00Z', p_values: { pain: 11 } }, SA);
ok('B', 'pain 11 rejected by DB', badPain.status >= 400, `${badPain.status} ${badPain.body?.code}`);

// C/D. prospective + exact room/stage scope
const after = {}; for (const [k, c] of Object.entries(ctx)) after[k] = hash(await view(c));
ok('C', 'completed earlier attempt unchanged (hash)', before.completedA === after.completedA, `${before.completedA} -> ${after.completedA}`);
ok('C', 'in-progress attempt (started before edit) unchanged (hash)', before.inProgressA === after.inProgressA, `${before.inProgressA} -> ${after.inProgressA}`);
ok('C', 'other-school in-progress attempt unchanged (hash)', before.otherSchoolC === after.otherSchoolC);
const nb = await view(ctx.notStartedB);
ok('C', 'not-yet-started attempt picks up the edits (prospective)', before.notStartedB !== after.notStartedB && nb.some((v) => v.correctsVitalId === T1) && nb.some((v) => v.id === late.body?.id));
ok('D', 'stage A attempt unchanged (hash)', before.stageA === after.stageA);
ok('D', 'stage A authoring view unchanged (hash)', before.authorA === after.authorA);
ok('D', 'room Y (same patient) attempt unchanged (hash)', before.roomY === after.roomY);
ok('D', 'room Y authoring view unchanged (hash)', before.authorY === after.authorY);
// A0. main's edit path (emrApi.updateVitalRow = in-place PATCH; production trigger bumps updated_at) on the OLDEST stage-B reading
const T2 = '7c000000-0000-4000-8000-0000000000b2';
const patch = await rest(`vital_signs?id=eq.${T2}`, SA, { method: 'PATCH', body: JSON.stringify({ heart_rate: 105 }), headers: { prefer: 'return=representation' } });
const legacyFirst = (await legacyRows())[0];
ok('A', 'BUG REPRODUCED (main path): in-place edit of t2 makes it vitals[0] under main\'s updated_at order', patch.status === 200 && legacyFirst?.id === T2, `legacy[0]=${legacyFirst?.id} ts=${legacyFirst?.timestamp}`);
ok('A', 'FIX: selector still returns the latest collection time after that edit', selectLatestFlowsheetVitals(await view(ctx.authorB))?.id === late.body?.id);
await rest(`vital_signs?id=eq.${T2}`, SA, { method: 'PATCH', body: JSON.stringify({ heart_rate: 104 }) }); // restore value
// D2. stage scope: correcting the stage-A reading in stage A must not leak into stage B (which continues from A)
const SA_A = '7c000000-0000-4000-8000-0000000000a1';
const bBefore = hash(await view(ctx.authorB)), nbBefore = hash(await view(ctx.notStartedB));
const corrA = await rpc('emr_vitals_flowsheet_correct', { p_vital_id: SA_A, p_room_id: 3101, p_base_version: 1, p_values: { heart_rate: 77 } }, SA);
const aView = await view(ctx.authorA);
ok('D', 'stage A correction applies in stage A', corrA.status === 200 && aView.some((v) => v.correctsVitalId === SA_A && v.heartRate === 77), `${corrA.status}`);
const bView = await view(ctx.authorB);
ok('D', 'stage A correction does not leak into stage B (authoring + not-started attempt, hash)', hash(bView) === bBefore && hash(await view(ctx.notStartedB)) === nbBefore && bView.some((v) => v.id === SA_A && v.heartRate === 88), `${bBefore} -> ${hash(bView)}`);
fs.writeFileSync(process.env.OUT ?? '/dev/null', JSON.stringify({ before, after, denied, results }, null, 1));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
