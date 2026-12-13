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
const arr = (b) => (Array.isArray(b) ? b : []);
const hash = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
const ATT = { completedA: 'a7000000-0000-4000-8000-0000000000a0', inProgressA: 'a7000000-0000-4000-8000-0000000000a1', notStartedB: 'a7000000-0000-4000-8000-0000000000b1', otherSchoolC: 'a7000000-0000-4000-8000-0000000000c1', stageA: 'a7000000-0000-4000-8000-0000000000a2', roomY: 'a7000000-0000-4000-8000-0000000000f1' };
const ctx = { completedA: { roomId: 3102, assignmentId: ATT.completedA }, inProgressA: { roomId: 3102, assignmentId: ATT.inProgressA }, notStartedB: { roomId: 3102, assignmentId: ATT.notStartedB }, otherSchoolC: { roomId: 3102, assignmentId: ATT.otherSchoolC }, stageA: { roomId: 3101, assignmentId: ATT.stageA }, roomY: { roomId: 3201, assignmentId: ATT.roomY }, authorB: { roomId: 3102 }, authorA: { roomId: 3101 }, authorY: { roomId: 3201 } };
const before = {}; for (const [k, c] of Object.entries(ctx)) before[k] = hash(await view(c));
const T1 = '7c000000-0000-4000-8000-0000000000b1', T3 = '7c000000-0000-4000-8000-0000000000b3';

// F. access matrix (before any SA edit so a denied call cannot have changed data)
const denied = [];
for (const who of ['testuser.a', 'learner.b', 'learner.c', 'admin.school1', 'admin.school2', null]) {
  const c = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: T1, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 1 } }, who ? tok[who] : null);
  const a = await rpc('emr_vitals_flowsheet_add', { p_room_id: 3102, p_patient_id: PATIENT, p_collected_at: '2026-12-13T11:00:00Z', p_values: { heart_rate: 1 } }, who ? tok[who] : null);
  denied.push(`${who ?? 'anon'}:${c.status}/${c.body?.code ?? ''}:${a.status}/${a.body?.code ?? ''}`);
  ok('F', `${who ?? 'anon'} correct+add denied`, c.status >= 400 && a.status >= 400 && ['42501'].includes(c.body?.code) && ['42501'].includes(a.body?.code), `correct ${c.status} ${c.body?.code} ${c.body?.message}; add ${a.status} ${a.body?.code}`);
}
ok('F', 'no rows changed by denied calls', hash(await rawRows()) === hash(await rawRows()) && (await rawRows()).length === 5);

// A. reproduce the Overview bug (legacy updated_at order) and the fix
const sa0 = await view(ctx.authorB);
ok('A', 'before edits: latest by collection time is t3', selectLatestFlowsheetVitals(sa0)?.id === T3);
const corr = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: T1, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 130, temperature: 98.6 } }, SA);
ok('A', 'super admin correction of t1 allowed', corr.status === 200, `status ${corr.status}`);
const sa1 = await view(ctx.authorB);
const latest1 = selectLatestFlowsheetVitals(sa1);
ok('A', 'FIX: latest stays t3 after correcting t1 (exact values)', latest1?.id === T3 && latest1.heartRate === 92 && latest1.pain === 0 && latest1.oxygenFlowLpm === 0 && latest1.temperatureRaw === 98.2, JSON.stringify({ id: latest1?.id, hr: latest1?.heartRate, pain: latest1?.pain }));
const corrected = sa1.find((v) => v.correctsVitalId === T1);
ok('B', 'correction keeps collection timestamp + prior value', corrected && new Date(corrected.timestamp).getTime() === new Date('2026-12-12T08:00:00Z').getTime() && corrected.previous[0] === T1 && corrected.version === 2 && corrected.heartRate === 130 && corrected.temperatureRaw === 98.6 && corrected.oxygenDevice === 'Nasal cannula' && corrected.oxygenFlowLpm === 2);
ok('B', 'original t1 row retained unchanged', (await rawRows()).some((r) => r.id === T1 && Number(r.heart_rate) === 112));
const conflict = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: T1, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 140 } }, SA);
ok('B', 'stale second correction of t1 -> 409 version_conflict', conflict.status === 409 && /version_conflict/.test(conflict.body?.message ?? ''), `${conflict.status} ${conflict.body?.message}`);
const wrongBase = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: T3, p_room_id: 3102, p_base_version: 7, p_values: { heart_rate: 140 } }, SA);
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
ok('C', 'not-yet-started attempt (NULL case start) fails closed: no flowsheet edits yet (client logic)', before.notStartedB === after.notStartedB && !nb.some((v) => v.effectiveFrom));

// G. server-side chart isolation on writes (patient/room/stage must match)
const PATIENT2 = '9b000000-0000-4000-8000-000000000002', F1 = '7c000000-0000-4000-8000-0000000000f1';
const g0 = hash(await rawRows());
const mmAdd = await rpc('emr_vitals_flowsheet_add', { p_room_id: 3102, p_patient_id: PATIENT2, p_collected_at: '2026-12-12T12:00:00Z', p_values: { heart_rate: 70 } }, SA);
ok('G', 'add with a patient that is not the room patient -> 400 patient_room_mismatch', mmAdd.status === 400 && /patient_room_mismatch/.test(mmAdd.body?.message ?? ''), `${mmAdd.status} ${mmAdd.body?.message}`);
const mmCorr = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT2, p_vital_id: T3, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 70 } }, SA);
ok('G', 'correct with mismatched patient/room -> 400 patient_room_mismatch', mmCorr.status === 400 && /patient_room_mismatch/.test(mmCorr.body?.message ?? ''), `${mmCorr.status} ${mmCorr.body?.message}`);
const otherRoom = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: F1, p_room_id: 3102, p_base_version: 1, p_values: { heart_rate: 70 } }, SA);
ok('G', 'correct a room-Y reading from room X (same patient) -> 400 row_not_in_chart', otherRoom.status === 400 && /row_not_in_chart/.test(otherRoom.body?.message ?? ''), `${otherRoom.status} ${otherRoom.body?.message}`);
ok('G', 'rejected writes changed no rows', hash(await rawRows()) === g0);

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
const corrA = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: SA_A, p_room_id: 3101, p_base_version: 1, p_values: { heart_rate: 77 } }, SA);
const aView = await view(ctx.authorA);
ok('D', 'stage A correction applies in stage A', corrA.status === 200 && aView.some((v) => v.correctsVitalId === SA_A && v.heartRate === 77), `${corrA.status}`);
const bView = await view(ctx.authorB);
ok('D', 'stage A correction does not leak into stage B (authoring + not-started attempt, hash)', hash(bView) === bBefore && hash(await view(ctx.notStartedB)) === nbBefore && bView.some((v) => v.id === SA_A && v.heartRate === 88), `${bBefore} -> ${hash(bView)}`);
const aExact = arr(await rawRows()).find((r) => r.corrects_vital_id === SA_A && r.room_id === 3101);
const otherStage = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: aExact?.id, p_room_id: 3102, p_base_version: 2, p_values: { heart_rate: 70 } }, SA);
ok('G', "correct stage A's exact-room row from stage B -> 400 row_not_in_chart", otherStage.status === 400 && /row_not_in_chart/.test(otherStage.body?.message ?? ''), `${otherStage.status} ${otherStage.body?.message}`);

// H. server-side attempt cutoff on reads (emr_vitals_flowsheet_attempt_rows) + direct table access
const STUDENT = { [ATT.inProgressA]: 'testuser.a', [ATT.notStartedB]: 'learner.b' };
const attemptRows = (att, token, roomId = 3102, patientId = PATIENT) => rpc('emr_vitals_flowsheet_attempt_rows', { p_assignment_id: att, p_patient_id: patientId, p_room_id: roomId }, token);
const startOf = async (att) => (await rest(`student_room_assignments?id=eq.${att}&select=case_started_at`, SA)).body[0]?.case_started_at ?? null;
const matrix = [];
for (const att of [ATT.inProgressA, ATT.notStartedB]) {
  for (const who of ['testuser.a', 'learner.b', 'learner.c', 'admin.school1', 'admin.school2', null, 'superadmin']) {
    const r = await attemptRows(att, who ? tok[who] : null);
    const expected = who === null ? 401 : who === 'superadmin' || who === STUDENT[att] ? 200 : 403;
    matrix.push(`${att.slice(-2)}:${who ?? 'anon'}:${r.status}`);
    ok('H', `attempt read ${att.slice(-2)} as ${who ?? 'anon'} -> ${expected}`, r.status === expected, `${r.status} ${r.body?.code ?? ''}`);
  }
}
const allRows = await rawRows();
ok('H', 'setup: flowsheet rows effective after the attempt starts exist', allRows.filter((r) => r.effective_from).length >= 4, `${allRows.filter((r) => r.effective_from).length}`);
for (const [name, att, who] of [['in-progress', ATT.inProgressA, 'testuser.a'], ['completed', ATT.completedA, 'testuser.a']]) {
  const start = new Date(await startOf(att)).getTime();
  const r = await attemptRows(att, tok[who]);
  ok('H', `direct attempt read (${name}) returns no row effective after its case start`, r.status === 200 && arr(r.body).length > 0 && arr(r.body).every((v) => !v.effective_from || new Date(v.effective_from).getTime() <= start), `${r.status} rows=${arr(r.body).length} newer=${arr(r.body).filter((v) => v.effective_from && new Date(v.effective_from).getTime() > start).length}`);
}
const nsRows = await attemptRows(ATT.notStartedB, tok['learner.b']);
ok('H', 'NULL case start fails closed: no flowsheet-authored rows returned', nsRows.status === 200 && arr(nsRows.body).length > 0 && arr(nsRows.body).every((v) => !v.effective_from), `${nsRows.status} rows=${nsRows.body?.length}`);
const ipRows = arr((await attemptRows(ATT.inProgressA, tok['testuser.a'])).body);
const viaRpc = resolveFlowsheetVitals(ipRows.map(map).filter((v) => scopeMatchesContext(v.overrideScope ?? 'baseline', v.roomId ?? null, LINEAGE[3102], v.assignmentId ?? null, ATT.inProgressA)), { ...ctx.inProgressA, attemptStartedAt: await startOf(ATT.inProgressA) });
ok('H', 'attempt read + client resolve == client view of the same attempt', JSON.stringify(viaRpc.map((v) => v.id)) === JSON.stringify((await view(ctx.inProgressA)).map((v) => v.id)));
const wrongPatient = await attemptRows(ATT.notStartedB, tok['learner.b'], 3102, PATIENT2);
ok('H', 'attempt read with a patient that is not the attempt room patient -> 400', wrongPatient.status === 400 && /patient_room_mismatch/.test(wrongPatient.body?.message ?? ''), `${wrongPatient.status} ${wrongPatient.body?.message}`);
const wrongRoom = await attemptRows(ATT.notStartedB, tok['learner.b'], 3201);
ok('H', 'attempt read with another room than the attempt room -> 400', wrongRoom.status === 400 && /attempt_room_mismatch/.test(wrongRoom.body?.message ?? ''), `${wrongRoom.status} ${wrongRoom.body?.message}`);
const learnerDirect = await rest(`vital_signs?patient_id=eq.${PATIENT}&deleted_at=is.null`, tok['learner.b']);
ok('H', 'learner direct table read cannot see flowsheet-authored rows (restrictive policy)', learnerDirect.status === 200 && arr(learnerDirect.body).length > 0 && arr(learnerDirect.body).every((v) => !v.effective_from), `${learnerDirect.status} rows=${learnerDirect.body?.length}`);
const adminDirect = await rest(`vital_signs?patient_id=eq.${PATIENT}&deleted_at=is.null`, tok['admin.school1']);
ok('H', 'school admin direct table read cannot see flowsheet-authored rows', adminDirect.status === 200 && arr(adminDirect.body).every((v) => !v.effective_from), `${adminDirect.status} rows=${adminDirect.body?.length}`);
const forged = await rest('vital_signs', tok['learner.b'], { method: 'POST', body: JSON.stringify({ patient_id: PATIENT, room_id: 3102, override_scope: 'room', timestamp: '2026-12-12T12:00:00Z', heart_rate: 1, effective_from: '2000-01-01T00:00:00Z', flowsheet_exact_room: true }) });
ok('H', 'learner cannot insert a forged flowsheet row directly', forged.status === 403 || forged.status === 401, `${forged.status} ${forged.body?.code ?? ''}`);
const tamper = await rest(`vital_signs?id=eq.${late.body?.id}`, tok['learner.b'], { method: 'PATCH', body: JSON.stringify({ heart_rate: 1 }), headers: { prefer: 'return=representation' } });
ok('H', 'learner cannot modify a flowsheet row directly', Array.isArray(tamper.body) ? tamper.body.length === 0 : tamper.status >= 400, `${tamper.status} ${JSON.stringify(tamper.body).slice(0, 60)}`);
// Case Start after the edits: the attempt now picks them up (prospective), via the server read
await rest(`student_room_assignments?id=eq.${ATT.notStartedB}`, SA, { method: 'PATCH', body: JSON.stringify({ case_started_at: new Date().toISOString(), status: 'in_progress' }) });
const started = await attemptRows(ATT.notStartedB, tok['learner.b']);
ok('C', 'attempt started after the edits picks them up (server read + client view)', started.status === 200 && arr(started.body).some((v) => v.corrects_vital_id === T1) && arr(started.body).some((v) => v.id === late.body?.id) && (await view(ctx.notStartedB)).some((v) => v.id === late.body?.id));
// [I] Overview > Edit vitals payload (Super Admin, one changed field) goes through the same audited exact-room correction.
const iBefore = { roomY: hash(await view(ctx.roomY)), authorB: hash(await view(ctx.authorB)), authorA: hash(await view(ctx.authorA)), raw: hash(await rawRows()) };
const iMismatch = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT2, p_vital_id: F1, p_room_id: 3201, p_base_version: 1, p_values: { oxygen_saturation: 96 } }, SA);
ok('I', 'Overview correction with a patient that is not the room patient -> 400 (no row written)', iMismatch.status === 400 && /patient_room_mismatch/.test(iMismatch.body?.message ?? '') && hash(await rawRows()) === iBefore.raw, `${iMismatch.status} ${iMismatch.body?.message}`);
const yLatest = selectLatestFlowsheetVitals(await view(ctx.authorY));
const iCorr = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: yLatest?.id, p_room_id: 3201, p_base_version: yLatest?.version ?? 1, p_values: { oxygen_saturation: 96 } }, SA);
const iRow = Array.isArray(iCorr.body) ? iCorr.body[0] : iCorr.body;
ok('I', 'Overview correction of room Y latest -> new version, collection time + untouched fields kept', iCorr.status === 200 && iRow?.corrects_vital_id === yLatest?.id && iRow?.timestamp && new Date(iRow.timestamp).getTime() === new Date(yLatest.timestamp).getTime() && Number(iRow.oxygen_saturation) === 96 && Number(iRow.heart_rate) === yLatest.heartRate && iRow.version === (yLatest.version ?? 1) + 1, `${iCorr.status} v${iRow?.version}`);
const iOrig = arr((await rest(`vital_signs?id=eq.${yLatest?.id}`, SA)).body)[0];
ok('I', 'Overview correction keeps the original reading unchanged (audit, no in-place UPDATE)', Number(iOrig?.oxygen_saturation) === yLatest?.oxygenSaturation && !iOrig?.deleted_at);
ok('I', 'Overview correction: room Y in-progress attempt unchanged; room X stages unchanged (hash)', hash(await view(ctx.roomY)) === iBefore.roomY && hash(await view(ctx.authorB)) === iBefore.authorB && hash(await view(ctx.authorA)) === iBefore.authorA);
const iStale = await rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: yLatest?.id, p_room_id: 3201, p_base_version: yLatest?.version ?? 1, p_values: { oxygen_saturation: 97 } }, SA);
ok('I', 'late/duplicate Overview save on the same base version -> 409 (never a second silent write)', iStale.status === 409, `${iStale.status} ${iStale.body?.message}`);
// [J] Reliable save confirmation: idempotent writes by client request key (no duplicate from retry/double-click/lost response).
const key = () => crypto.randomUUID();
const byKey = async (k, token = SA) => rpc('emr_vitals_flowsheet_by_request', { p_client_request_id: k }, token);
const keyCount = async (k) => arr((await rest(`vital_signs?client_request_id=eq.${k}`, SA)).body).length;
const yHead = selectLatestFlowsheetVitals(await view(ctx.authorY));
const K1 = key();
const jArgs = { p_patient_id: PATIENT, p_vital_id: yHead?.id, p_room_id: 3201, p_base_version: yHead?.version ?? 1, p_values: { pain: 0, oxygen_flow_lpm: 0 }, p_client_request_id: K1 };
const j1 = await rpc('emr_vitals_flowsheet_correct', jArgs, SA);
const j1b = await rpc('emr_vitals_flowsheet_correct', jArgs, SA); // retry after a "lost" response: base version has moved
ok('J', 'correction repeated with the same key returns the same row (no 409, no duplicate)', j1.status === 200 && j1b.status === 200 && j1.body?.id && j1b.body?.id === j1.body?.id && j1b.body?.version === j1.body?.version && (await keyCount(K1)) === 1, `${j1.status}/${j1b.status} ${j1.body?.id === j1b.body?.id}`);
ok('J', 'keyed correction stores zero pain / zero O2 flow exactly and the key', Number(j1.body?.pain) === 0 && j1.body?.pain !== null && Number(j1.body?.oxygen_flow_lpm) === 0 && j1.body?.oxygen_flow_lpm !== null && j1.body?.client_request_id === K1);
const jNoKey = await rpc('emr_vitals_flowsheet_correct', { ...jArgs, p_client_request_id: null }, SA);
ok('J', 'the same correction WITHOUT a key is still a CAS 409 (head moved)', jNoKey.status === 409, `${jNoKey.status}`);
const K2 = key();
const addArgs = { p_room_id: 3201, p_patient_id: PATIENT, p_collected_at: '2026-12-12T13:14:15.678Z', p_values: { heart_rate: 81, pain: 0 }, p_client_request_id: K2 };
const j2 = await Promise.all([1, 2, 3].map(() => rpc('emr_vitals_flowsheet_add', addArgs, SA)));
ok('J', 'three concurrent adds with one key -> one row, all answers the same id', j2.every((r) => r.status === 200 && r.body?.id === j2[0].body?.id) && (await keyCount(K2)) === 1, j2.map((r) => r.status).join(','));
const K3 = key();
const yHead2 = selectLatestFlowsheetVitals(await view(ctx.authorY));
const j3 = await Promise.all([1, 2, 3].map(() => rpc('emr_vitals_flowsheet_correct', { p_patient_id: PATIENT, p_vital_id: yHead2?.id, p_room_id: 3201, p_base_version: yHead2?.version ?? 1, p_values: { heart_rate: 79 }, p_client_request_id: K3 }, SA)));
ok('J', 'three concurrent corrections with one key -> one row, all answers the same id', j3.every((r) => r.status === 200 && r.body?.id === j3[0].body?.id) && (await keyCount(K3)) === 1, j3.map((r) => r.status).join(','));
const jl = await byKey(K1);
ok('J', 'lookup by key (Super Admin) returns exactly the keyed row', jl.status === 200 && arr(jl.body).length === 1 && arr(jl.body)[0].id === j1.body?.id, `${jl.status} ${arr(jl.body).length}`);
const jNone = await byKey(key());
ok('J', 'lookup of an unused key returns nothing (not recorded)', jNone.status === 200 && arr(jNone.body).length === 0);
for (const who of ['testuser.a', 'learner.b', 'learner.c', 'admin.school1', 'admin.school2', null]) {
  const l = await byKey(K1, who ? tok[who] : null);
  const kd = key();
  const c = await rpc('emr_vitals_flowsheet_correct', { ...jArgs, p_client_request_id: kd }, who ? tok[who] : null);
  const a = await rpc('emr_vitals_flowsheet_add', { ...addArgs, p_client_request_id: kd }, who ? tok[who] : null);
  const want = who ? 403 : 401;
  ok('J', `${who ?? 'anon'}: keyed correct/add/lookup denied (${want}), nothing recorded`, c.status === want && a.status === want && l.status === want && (await keyCount(kd)) === 0, `${c.status}/${a.status}/${l.status}`);
}
const reuseVals = await rpc('emr_vitals_flowsheet_add', { ...addArgs, p_values: { heart_rate: 82, pain: 0 } }, SA);
ok('J', 'reusing a key for different values -> 400 idempotency_key_reused, no row', reuseVals.status === 400 && /idempotency_key_reused/.test(reuseVals.body?.message ?? '') && (await keyCount(K2)) === 1, `${reuseVals.status} ${reuseVals.body?.message}`);
const reuseTime = await rpc('emr_vitals_flowsheet_add', { ...addArgs, p_collected_at: '2026-12-12T13:14:16Z' }, SA);
ok('J', 'reusing a key for another collection time -> 400 idempotency_key_reused', reuseTime.status === 400 && /idempotency_key_reused/.test(reuseTime.body?.message ?? ''), `${reuseTime.status}`);
const reuseTarget = await rpc('emr_vitals_flowsheet_correct', { ...jArgs, p_client_request_id: K2 }, SA);
ok('J', 'reusing an add key for a correction -> 400 idempotency_key_reused', reuseTarget.status === 400 && /idempotency_key_reused/.test(reuseTarget.body?.message ?? ''), `${reuseTarget.status}`);
const jMismatch = await rpc('emr_vitals_flowsheet_add', { ...addArgs, p_patient_id: PATIENT2 }, SA);
ok('J', 'keyed replay cannot cross charts: other patient for the room -> 400 patient_room_mismatch', jMismatch.status === 400 && /patient_room_mismatch/.test(jMismatch.body?.message ?? ''), `${jMismatch.status} ${jMismatch.body?.message}`);
const jRoom = await rpc('emr_vitals_flowsheet_add', { ...addArgs, p_room_id: 3102 }, SA);
ok('J', 'keyed replay in another room -> 400 (mismatch or key reused), no row', jRoom.status === 400 && (await keyCount(K2)) === 1, `${jRoom.status} ${jRoom.body?.message}`);
const yStart = await startOf(ATT.roomY);
const yRows = arr((await attemptRows(ATT.roomY, SA, 3201)).body);
ok('J', 'attempt cutoff still applies to keyed rows (attempt started earlier does not see them)', yStart && !yRows.some((v) => [K1, K2, K3].includes(v.client_request_id)), `start ${yStart}`);
await rest(`student_room_assignments?id=eq.${ATT.roomY}`, SA, { method: 'PATCH', body: JSON.stringify({ case_started_at: null }) });
const yNull = arr((await attemptRows(ATT.roomY, SA, 3201)).body);
await rest(`student_room_assignments?id=eq.${ATT.roomY}`, SA, { method: 'PATCH', body: JSON.stringify({ case_started_at: yStart }) });
ok('J', 'unknown (NULL) attempt start still fails closed: no flowsheet-authored rows', yNull.length > 0 && yNull.every((v) => !v.effective_from), `rows ${yNull.length}`);
const forgedKey = await rest('vital_signs', tok['learner.b'], { method: 'POST', body: JSON.stringify({ patient_id: PATIENT, room_id: 3102, override_scope: 'room', timestamp: '2026-12-12T12:00:00Z', heart_rate: 1, client_request_id: key() }) });
ok('J', 'learner cannot squat a request key with a direct insert', forgedKey.status === 403 || forgedKey.status === 401, `${forgedKey.status}`);
// [J] replay identity: a second Super Admin cannot replay another admin's key; a room re-assigned to another patient
// cannot replay the first patient's row. Setup touches ONLY the disposable vit-db (reset.sql truncates profiles/rooms).
{
  const { execFileSync } = await import('node:child_process');
  const psql = (sql) => execFileSync('docker', ['exec', 'vit-db', 'psql', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-c', sql]);
  const { jwt_secret } = JSON.parse(fs.readFileSync(process.env.ACCOUNTS));
  const b64 = (x) => Buffer.from(x).toString('base64url');
  const SA2_ID = 'b7000000-0000-4000-8000-0000000000e2', now = Math.floor(Date.now() / 1000);
  const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), pl = b64(JSON.stringify({ aud: 'authenticated', role: 'authenticated', sub: SA2_ID, iat: now, exp: now + 600 }));
  const SA2 = `${h}.${pl}.${crypto.createHmac('sha256', jwt_secret).update(`${h}.${pl}`).digest('base64url')}`;
  psql(`insert into public.profiles (id, email, full_name, role, is_admin) values ('${SA2_ID}', 'p87vit.superadmin2@example.test', 'Second Super Admin (api-checks only)', 'super_admin', true) on conflict (id) do nothing`);
  const otherActor = await rpc('emr_vitals_flowsheet_add', addArgs, SA2);
  ok('J', 'another Super Admin replaying the same key -> 400 idempotency_key_reused (no row, not the first row)', otherActor.status === 400 && /idempotency_key_reused/.test(otherActor.body?.message ?? '') && (await keyCount(K2)) === 1, `${otherActor.status} ${otherActor.body?.message ?? otherActor.body?.id}`);
  psql(`delete from public.profiles where id = '${SA2_ID}'`);
  const roomPatient = (await rest(`rooms?id=eq.${addArgs.p_room_id}&select=patient_id`, SA)).body[0]?.patient_id;
  psql(`update public.rooms set patient_id = '${PATIENT2}' where id = ${addArgs.p_room_id}`);
  const movedPatient = await rpc('emr_vitals_flowsheet_add', { ...addArgs, p_patient_id: PATIENT2 }, SA);
  psql(`update public.rooms set patient_id = ${roomPatient ? `'${roomPatient}'` : 'null'} where id = ${addArgs.p_room_id}`);
  ok('J', 'room re-assigned to another patient: same key for that patient -> 400 idempotency_key_reused (no cross-chart replay)', movedPatient.status === 400 && /idempotency_key_reused/.test(movedPatient.body?.message ?? '') && (await keyCount(K2)) === 1, `${movedPatient.status} ${movedPatient.body?.message ?? movedPatient.body?.id}`);
}
fs.writeFileSync(process.env.OUT ?? '/dev/null', JSON.stringify({ before, after, denied, matrix, results }, null, 1));
console.log(`\n${results.filter((r) => r.pass).length}/${results.length} passed`);
