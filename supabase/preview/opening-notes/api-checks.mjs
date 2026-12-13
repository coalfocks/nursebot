// ISOLATED p88notes PREVIEW QA (API). Synthetic data only. Never point at a shared/production database.
// usage: BARE=1 bash reset.sh && ACCOUNTS=~/p88notes-backend/accounts.json BASE=http://127.0.0.1:55743 ANON=<anon key> node api-checks.mjs
// Starts attempts with `docker exec notes-db psql` (the Case Start transition), reads raw rows the same way for hashes.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const { users } = JSON.parse(fs.readFileSync(process.env.ACCOUNTS));
const BASE = process.env.BASE, ANON = process.env.ANON, DB = process.env.DB_CONTAINER ?? 'notes-db';
const S1 = '5c880000-0000-4000-8000-000000000001', S2 = '5c880000-0000-4000-8000-000000000002';
const P1 = '9b880000-0000-4000-8000-000000000001', P2 = '9b880000-0000-4000-8000-000000000002';
const STAGE_A = 4101, STAGE_B = 4102, ROOM_Y = 4201;
const ATT = { old: 'a8800000-0000-4000-8000-0000000000f0', a1: 'a8800000-0000-4000-8000-0000000000a1', a2: 'a8800000-0000-4000-8000-0000000000a2', b1: 'a8800000-0000-4000-8000-0000000000b1', b2: 'a8800000-0000-4000-8000-0000000000b2', b3: 'a8800000-0000-4000-8000-0000000000b3', c1: 'a8800000-0000-4000-8000-0000000000c1' };
const results = [];
const ok = (group, name, pass, detail = '') => { results.push({ group, name, pass: Boolean(pass), detail }); console.log(`${pass ? 'PASS' : 'FAIL'} [${group}] ${name}${detail ? ' — ' + String(detail).slice(0, 200) : ''}`); };
const login = async (email) => { const u = users.find((x) => x.email === email); const r = await fetch(`${BASE}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON, 'content-type': 'application/json' }, body: JSON.stringify({ email, password: u.password }) }); return (await r.json()).access_token; };
const tok = {}; for (const u of users) tok[u.email.split('@')[0].replace('p88notes.', '')] = await login(u.email);
const rest = async (path, token, init = {}) => { const r = await fetch(`${BASE}/rest/v1/${path}`, { ...init, headers: { apikey: ANON, authorization: `Bearer ${token ?? ANON}`, 'content-type': 'application/json', ...(init.headers ?? {}) } }); const t = await r.text(); let b; try { b = JSON.parse(t); } catch { b = t; } return { status: r.status, body: b }; };
const rpc = (name, args, token) => rest(`rpc/${name}`, token, { method: 'POST', body: JSON.stringify(args) });
const psql = (sql) => execFileSync('docker', ['exec', '-i', DB, 'psql', '-qtA', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-c', sql], { encoding: 'utf8' }).trim();
const psqlFails = (sql) => { try { psql(sql); return false; } catch { return true; } };
const start = (id) => psql(`update public.student_room_assignments set status = 'in_progress' where id = '${id}'`);
const rowHash = (table, where) => psql(`select coalesce(encode(sha256(convert_to(string_agg(t::text, '|' order by t::text), 'UTF8')), 'hex'), 'none') from public.${table} t ${where ? 'where ' + where : ''}`);
const snapHash = (id) => rowHash('emr_opening_note_attempts', `assignment_id = '${id}'`);
const uuid = () => crypto.randomUUID();
// jsonb stores object keys in its own order: compare entries with sorted keys (values and array order still exact).
const canon = (v) => Array.isArray(v) ? v.map(canon) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const SA = tok.superadmin;

const entry = (over = {}) => ({ id: uuid(), kind: 'earlier', discipline: 'Physician', timeKind: 'case_day', caseDay: 1, shiftLabel: null, title: 'Synthetic earlier entry', body: 'Synthetic placeholder note.', planOnly: false, ...over });
const opening = (title) => ({ id: uuid(), kind: 'opening', discipline: 'Nursing', timeKind: 'shift', caseDay: null, shiftLabel: 'Day shift', title, body: 'Synthetic placeholder note.', planOnly: false });
const save = (scope, entries, base, key = uuid(), token = SA) => rpc('emr_opening_notes_save', { p_school_id: scope.school, p_room_id: scope.room, p_patient_id: scope.patient, p_entries: entries, p_base_version: base, p_request_id: key }, token);
const get = (scope, token = SA) => rpc('emr_opening_notes_get', { p_school_id: scope.school, p_room_id: scope.room, p_patient_id: scope.patient }, token);
const forAttempt = (id, token) => rpc('emr_opening_notes_for_attempt', { p_assignment_id: id }, token);
const SB = { school: S1, room: STAGE_B, patient: P1 }, SAc = { school: S1, room: STAGE_A, patient: P1 };

const clinicalBefore = rowHash('clinical_notes');
const oldAttemptBefore = rowHash('student_room_assignments', `id = '${ATT.old}'`);

// [F] access matrix: everything denied before any successful write, so a denied call cannot have changed anything.
const setsBefore = rowHash('emr_opening_note_sets');
for (const who of ['testuser.a', 'learner.b', 'learner.c', 'admin.school1', 'admin.school2', null]) {
  const expect = who ? 403 : 401;
  const s = await save(SB, [opening('Synthetic denied')], 0, uuid(), who ? tok[who] : null);
  const g = await get(SB, who ? tok[who] : null);
  ok('F', `${who ?? 'anon'} save -> ${expect}`, s.status === expect && s.body?.code === '42501', `${s.status} ${s.body?.code}`);
  ok('F', `${who ?? 'anon'} authoring read -> ${expect}`, g.status === expect && g.body?.code === '42501', `${g.status} ${g.body?.code}`);
  for (const table of ['emr_opening_note_sets', 'emr_opening_note_revisions', 'emr_opening_note_attempts']) {
    const t = await rest(`${table}?select=*`, who ? tok[who] : null);
    ok('F', `${who ?? 'anon'} direct ${table} read denied`, t.status === 401 || t.status === 403, `${t.status}`);
  }
}
ok('F', 'denied calls changed nothing', rowHash('emr_opening_note_sets') === setsBefore && setsBefore === 'none');

// [S] save + readback, replay, stale, key reuse, validation, scope validation
const v1Entries = [opening('Synthetic opening B v1'), entry({ title: 'Synthetic physician entry' }), entry({ discipline: 'Nursing', timeKind: 'shift', caseDay: null, shiftLabel: 'Night shift', title: 'Synthetic plan', planOnly: true })];
const k1 = uuid();
const s1 = await save(SB, v1Entries, 0, k1);
ok('S', 'Super Admin save stage B v1 -> 200', s1.status === 200 && s1.body?.version === 1 && s1.body?.replayed === false, `${s1.status} ${JSON.stringify(s1.body).slice(0, 120)}`);
const g1 = await get(SB);
ok('S', 'fresh read returns exactly the saved entries, version, request key', g1.status === 200 && g1.body.version === 1 && g1.body.requestId === k1 && same(g1.body.entries, v1Entries), `${g1.status}`);
ok('S', 'plan-only flag stored distinctly (1 plan, 2 completed)', g1.body.entries.filter((e) => e.planOnly).length === 1 && g1.body.entries.filter((e) => !e.planOnly).length === 2);
const revCount = () => Number(psql('select count(*) from public.emr_opening_note_revisions'));
const r1 = await save(SB, v1Entries, 0, k1);
ok('S', 'same request key replays (200, replayed, version 1, no new revision)', r1.status === 200 && r1.body.replayed === true && r1.body.version === 1 && revCount() === 1, `${r1.status} replayed=${r1.body?.replayed} revs=${revCount()}`);
const stale = await save(SB, [opening('Synthetic stale')], 0);
ok('S', 'stale base version -> 409', stale.status === 409 && /version_conflict/.test(stale.body?.message ?? ''), `${stale.status} ${stale.body?.message}`);
const reuse = await save(SB, [opening('Synthetic different content')], 0, k1);
ok('S', 'request key reused for different content -> 400 idempotency_key_reused', reuse.status === 400 && /idempotency_key_reused/.test(reuse.body?.message ?? ''), `${reuse.status} ${reuse.body?.message}`);
const reuseScope = await save(SAc, v1Entries, 0, k1);
ok('S', 'request key reused in another stage -> 400', reuseScope.status === 400 && /idempotency_key_reused/.test(reuseScope.body?.message ?? ''), `${reuseScope.status} ${reuseScope.body?.message}`);
const bad = [
  ['no opening entry', [entry()]],
  ['opening not Nursing', [{ ...opening('x'), discipline: 'Physician' }]],
  ['opening not first', [entry(), opening('x')]],
  ['two openings', [opening('x'), opening('y')]],
  ['planOnly not boolean', [{ ...opening('x'), planOnly: 'yes' }]],
  ['unknown field', [{ ...opening('x'), extra: 1 }]],
  ['empty body', [{ ...opening('x'), body: '   ' }]],
  ['untrimmed title', [{ ...opening(' x') }]],
  ['title too long', [opening('x'.repeat(201))]],
  ['case day fraction', [{ ...opening('x'), timeKind: 'case_day', caseDay: 1.5, shiftLabel: null }]],
  ['case day > 365', [{ ...opening('x'), timeKind: 'case_day', caseDay: 366, shiftLabel: null }]],
  ['shift without label', [{ ...opening('x'), shiftLabel: null }]],
  ['duplicate ids', (() => { const o = opening('x'); return [o, { ...entry(), id: o.id }]; })()],
  ['unknown discipline', [opening('x'), entry({ discipline: 'Astrology' })]],
  ['not an array', { a: 1 }],
];
for (const [name, entries] of bad) {
  const r = await save(SB, entries, 1);
  ok('S', `invalid entries rejected: ${name} -> 400`, r.status === 400 && r.body?.code === '22023', `${r.status} ${r.body?.message} ${r.body?.details ?? ''}`);
}
const mm = await save({ school: S1, room: ROOM_Y, patient: P1 }, [opening('x')], 0);
ok('S', 'patient not in room -> 400 patient_room_mismatch', mm.status === 400 && /patient_room_mismatch/.test(mm.body?.message ?? ''), `${mm.status} ${mm.body?.message}`);
const sm = await save({ school: S2, room: ROOM_Y, patient: P2 }, [opening('x')], 0);
ok('S', 'school without access to room -> 400 school_room_mismatch', sm.status === 400 && /school_room_mismatch/.test(sm.body?.message ?? ''), `${sm.status} ${sm.body?.message}`);
const nr = await save({ school: S1, room: 999999, patient: P1 }, [opening('x')], 0);
ok('S', 'unknown room -> 404', nr.status === 404, `${nr.status} ${nr.body?.message}`);
ok('S', 'failed saves wrote nothing (still v1, 1 revision)', (await get(SB)).body.version === 1 && revCount() === 1);

// [T] two stages sharing patient 1: independent sets, no leak / overwrite
const bHashBeforeA = rowHash('emr_opening_note_sets', `room_id = ${STAGE_B}`);
const aEntries = [opening('Synthetic opening A v1')];
const sa = await save(SAc, aEntries, 0);
ok('T', 'stage A save (same patient) -> 200 v1', sa.status === 200 && sa.body.version === 1);
ok('T', 'stage A save did not change stage B set', rowHash('emr_opening_note_sets', `room_id = ${STAGE_B}`) === bHashBeforeA);
const gA = await get(SAc), gB = await get(SB);
ok('T', 'stage A read shows only stage A entries', same(gA.body.entries, aEntries));
ok('T', 'stage B read still shows stage B entries', same(gB.body.entries, v1Entries));
const s2v = await save({ school: S2, room: STAGE_B, patient: P1 }, [opening('Synthetic School 2 opening B')], 0);
ok('T', 'school 2 has its own set for stage B (v1, independent)', s2v.status === 200 && s2v.body.version === 1 && (await get(SB)).body.version === 1);

// [P] freeze at Case Start: past vs new attempts
const oldSnap = await forAttempt(ATT.old, tok['testuser.a']);
ok('P', 'older completed attempt (started before any set) has no opening notes', oldSnap.status === 200 && oldSnap.body.frozen === false && oldSnap.body.entries.length === 0);
const notStarted = await forAttempt(ATT.a1, tok['testuser.a']);
ok('P', 'not-started attempt has no snapshot yet', notStarted.status === 200 && notStarted.body.frozen === false && notStarted.body.caseStarted === false);
start(ATT.a1); start(ATT.a2); start(ATT.c1); start(ATT.b3);
const a1Hash1 = snapHash(ATT.a1);
const a1 = await forAttempt(ATT.a1, tok['testuser.a']);
ok('P', 'attempt started after v1 freezes stage B v1 (exact entries)', a1.status === 200 && a1.body.frozen === true && a1.body.version === 1 && same(a1.body.entries, v1Entries));
const a2 = await forAttempt(ATT.a2, tok['testuser.a']);
ok('T', 'stage A attempt froze stage A set (no stage B leak)', a2.body.frozen === true && same(a2.body.entries, aEntries));
const c1 = await forAttempt(ATT.c1, tok['learner.c']);
ok('T', 'school 2 attempt on stage B froze the school 2 set only', c1.body.frozen === true && c1.body.entries.length === 1 && c1.body.entries[0].title === 'Synthetic School 2 opening B');
const b3 = await forAttempt(ATT.b3, tok['learner.b']);
ok('T', 'room Y attempt (other patient, no set) has no opening notes', b3.body.frozen === false && b3.body.entries.length === 0);
const v2Entries = [opening('Synthetic opening B v2'), entry({ title: 'Synthetic added in v2' })];
const s2 = await save(SB, v2Entries, 1);
ok('P', 'Super Admin edits stage B -> v2', s2.status === 200 && s2.body.version === 2);
ok('P', 'started attempt snapshot byte-identical after the edit (sha256 of row)', snapHash(ATT.a1) === a1Hash1 && a1Hash1 !== 'none', a1Hash1.slice(0, 16));
const a1b = await forAttempt(ATT.a1, tok['testuser.a']);
ok('P', 'started attempt still reads v1 (freeze hash before/after equal)', a1b.body.version === 1 && a1b.body.entriesSha256 === a1.body.entriesSha256 && same(a1b.body.entries, v1Entries), `${a1.body.entriesSha256?.slice(0, 12)} / ${a1b.body.entriesSha256?.slice(0, 12)}`);
start(ATT.b1);
const b1 = await forAttempt(ATT.b1, tok['learner.b']);
ok('P', 'attempt started after the edit freezes v2', b1.body.frozen === true && b1.body.version === 2 && same(b1.body.entries, v2Entries));
psql(`update public.student_room_assignments set status = 'paused' where id = '${ATT.a1}'`); psql(`update public.student_room_assignments set status = 'in_progress' where id = '${ATT.a1}'`);
ok('P', 'pause/resume does not re-capture', snapHash(ATT.a1) === a1Hash1);
ok('P', 'snapshot cannot be updated even by the table owner path (frozen guard)', psqlFails(`update public.emr_opening_note_attempts set entries = '[]' where assignment_id = '${ATT.a1}'`) && snapHash(ATT.a1) === a1Hash1);
const oldAfter = await forAttempt(ATT.old, tok['testuser.a']);
ok('P', 'older completed attempt unchanged (still no notes; row hash equal)', oldAfter.body.frozen === false && rowHash('student_room_assignments', `id = '${ATT.old}'`) === oldAttemptBefore);
ok('P', 'existing clinical_notes (incl. learner work) byte-identical', rowHash('clinical_notes') === clinicalBefore);
const cleared = await save(SB, [], 2);
start(ATT.b2);
ok('P', 'clearing the set (v3, empty) does not touch started attempts', cleared.status === 200 && cleared.body.version === 3 && snapHash(ATT.a1) === a1Hash1 && (await forAttempt(ATT.b1, tok['learner.b'])).body.version === 2);

// [R] attempt read restrictions
const readMatrix = [
  ['testuser.a', ATT.a1, 200], ['learner.b', ATT.b1, 200], ['learner.b', ATT.a1, 403], ['learner.c', ATT.b1, 403], ['testuser.a', ATT.c1, 403],
  ['admin.school1', ATT.a1, 403], ['admin.school2', ATT.c1, 403], ['superadmin', ATT.a1, 200], [null, ATT.a1, 401],
];
for (const [who, id, expect] of readMatrix) {
  const r = await forAttempt(id, who ? tok[who] : null);
  ok('R', `${who ?? 'anon'} reads attempt ${id.slice(-2)} -> ${expect}`, r.status === expect, `${r.status} ${r.body?.code ?? ''}`);
}
// No EXECUTE for anon at all (PostgREST answers "permission denied for function", not the function's own 'forbidden').
for (const [name, call] of [['for_attempt', () => forAttempt(ATT.a1, null)], ['save', () => save(SB, [opening('x')], 3, uuid(), null)], ['get', () => get(SB, null)]]) {
  const r = await call();
  ok('R', `anon has no EXECUTE on ${name} (permission denied, not function-level forbidden)`, r.status === 401 && /permission denied for function/.test(r.body?.message ?? ''), `${r.status} ${r.body?.message}`);
}
// A school admin who owns an attempt row (e.g. trying a case) is still not a learner: denied.
const ADM_ATT = 'a8800000-0000-4000-8000-0000000000d1';
psql(`insert into public.student_room_assignments (id, student_id, room_id, school_id, assigned_by, status, is_sandbox, learner_program) values ('${ADM_ATT}', 'b8800000-0000-4000-8000-0000000000d1', ${STAGE_A}, '${S1}', 'b8800000-0000-4000-8000-0000000000e1', 'assigned', false, 'medical')`);
start(ADM_ATT);
const admOwn = await forAttempt(ADM_ATT, tok['admin.school1']);
ok('R', 'school admin reading an attempt row they own -> 403 (learner roles only)', admOwn.status === 403, `${admOwn.status} ${admOwn.body?.code ?? ''}`);
const unknown = await forAttempt(uuid(), tok['learner.b']);
ok('R', 'unknown attempt id looks the same as someone else\'s (403)', unknown.status === 403);
const lrnSave = await save(SB, [opening('Synthetic learner attempt')], 3, uuid(), tok['learner.b']);
ok('R', 'learner cannot save even with the current version', lrnSave.status === 403 && (await get(SB)).body.version === 3);

// [C] concurrency
const base = (await get(SAc)).body.version;
const racers = await Promise.all([1, 2, 3].map((n) => save(SAc, [opening(`Synthetic race ${n}`)], base)));
ok('C', 'three concurrent saves on one base: exactly one 200, two 409', racers.filter((r) => r.status === 200).length === 1 && racers.filter((r) => r.status === 409).length === 2, racers.map((r) => r.status).join(','));
const kk = uuid(); const sameKeyEntries = [opening('Synthetic same key')]; const sameKey = await Promise.all([1, 2, 3].map(() => save(SAc, sameKeyEntries, base + 1, kk)));
ok('C', 'three concurrent saves with the same key: one revision, all 200 same version', sameKey.every((r) => r.status === 200 && r.body.version === base + 2) && Number(psql(`select count(*) from public.emr_opening_note_revisions where client_request_id = '${kk}'`)) === 1, sameKey.map((r) => `${r.status}/${r.body?.version}/${r.body?.replayed}`).join(','));
const firstRace = await Promise.all([1, 2].map((n) => save({ school: S2, room: STAGE_A, patient: P1 }, [opening(`Synthetic first ${n}`)], 0)));
ok('C', 'two concurrent first saves: one 200, one 409 (never 500)', firstRace.map((r) => r.status).sort().join(',') === '200,409', firstRace.map((r) => r.status).join(','));

const pass = results.filter((r) => r.pass).length;
console.log(`\n${pass}/${results.length} passed`);
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify(results, null, 1));
process.exit(pass === results.length ? 0 : 1);
