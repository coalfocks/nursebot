// End-to-end checks of the monitoring API against the isolated preview backend (synthetic data only).
//   ACCOUNTS=~/p85-backend/accounts.json SEED_IDS=~/p85-backend/seed-ids.json BASE=http://127.0.0.1:55493 node supabase/preview/api-checks.mjs
// It saves a temporary edit to room 1001 and restores the original afterwards.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const acc = JSON.parse(fs.readFileSync(process.env.ACCOUNTS, 'utf8'));
const ids = JSON.parse(fs.readFileSync(process.env.SEED_IDS, 'utf8'));
const BASE = process.env.BASE ?? 'http://127.0.0.1:55493';
const call = async (method, path, body, token) => {
  const r = await fetch(BASE + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* */ }
  return { status: r.status, data, text };
};
const login = async (role, match) => { const u = acc.users.find((x) => x.role === role && (!match || x.email.includes(match))); const r = await call('POST', '/auth/v1/token?grant_type=password', { email: u.email, password: u.password }); assert.equal(r.status, 200); return r.data.access_token; };
const [a1, a2, b1, adminB, sa] = [await login('student', 'learner.a1'), await login('student', 'learner.a2'), await login('student', 'learner.b1'), await login('school_admin'), await login('super_admin')];
const A1R1 = ids['a1-r1001'].assignmentId, A1R2 = ids['a1-r1002'].assignmentId, A2R1 = ids['a2-r1001'].assignmentId, B1R1 = ids['b1-r1001'].assignmentId, B1R2 = ids['b1-r1002'].assignmentId;
const win = (id, t, to = 99999) => call('POST', `/monitoring/v1/assignments/${id}/window`, { fromSec: 0, toSec: to }, t);
let n = 0; const ok = (name) => console.log(`ok ${++n} ${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- access ---
assert.equal((await call('POST', `/monitoring/v1/assignments/${A1R1}/meta`, {})).status, 401); ok('no token is refused');
assert.equal((await call('POST', `/monitoring/v1/assignments/${A1R1}/meta`, {}, a1)).status, 200); ok('learner A1 opens their own assignment');
for (const [who, t] of [['learner B1 (other school)', b1], ['school admin B', adminB], ['super admin', sa], ['learner A2 (same school, other learner)', a2]]) {
  const r = await call('POST', `/monitoring/v1/assignments/${A1R1}/window`, { fromSec: 0, toSec: 10 }, t);
  assert.equal(r.status, 403, who); assert.ok(!/maternal|fhr|spo2|config|baseline/i.test(r.text.replace(/"error":"forbidden"/, '')), `${who} body is empty of data`);
}
ok("A1's assignment is refused for B1, a school admin, a super admin and a classmate, with no data in the body");
assert.equal((await call('POST', `/monitoring/v1/assignments/${B1R1}/meta`, {}, b1)).status, 200); ok('learner B1 opens their own assignment (other school, same room)');
assert.equal((await call('POST', `/monitoring/v1/assignments/${A1R1}/meta`, {}, b1)).data?.enabled, undefined); ok('refusal does not reveal whether the assignment exists');
assert.equal((await call('POST', `/monitoring/v1/assignments/00000000-0000-4000-8000-000000000000/meta`, {}, a1)).status, 403); ok('an unknown assignment looks the same as another learner\'s');
assert.equal((await call('GET', '/monitoring/v1/rooms', undefined, a1)).status, 403); assert.equal((await call('GET', '/monitoring/v1/rooms/1001/config', undefined, a1)).status, 403);
assert.equal((await call('PUT', '/monitoring/v1/rooms/1001/config', { config: {}, expectedVersion: 1 }, b1)).status, 403); assert.equal((await call('GET', '/monitoring/v1/harness/attempts', undefined, adminB)).status, 403); ok('authoring and harness are Super Admin only');
const direct = await call('GET', '/rest/v1/emr_monitoring_attempts?select=*', undefined, a1); assert.equal(direct.status, 403);
const directRpc = await call('POST', '/rest/v1/rpc/emr_monitoring_open_attempt', { p_user: acc.ids.learnerA1, p_assignment: A1R1 }, b1); assert.equal(directRpc.status, 403); ok('the tables and functions cannot be reached through the public REST surface');

// --- server clock and clamping ---
const w1 = await win(A1R1, a1); assert.equal(w1.status, 200);
assert.ok(w1.data.toSec <= Math.floor(w1.data.elapsedSec)); assert.equal(w1.data.maternal.length, w1.data.toSec - w1.data.fromSec + 1);
const hostile = await call('POST', `/monitoring/v1/assignments/${A1R1}/window`, { fromSec: 0, toSec: 99999, nowSec: 99999, elapsedSec: 99999 }, a1); assert.ok(hostile.data.toSec <= Math.floor(hostile.data.elapsedSec) + 1); ok('samples stop at the server clock, whatever the client asks for or claims');
await sleep(2100);
const w2 = await win(A1R1, a1); assert.ok(w2.data.elapsedSec > w1.data.elapsedSec + 1.5); assert.ok(w2.data.toSec >= w1.data.toSec); ok('the clock keeps running between requests (reload-safe: it is not held by the browser)');
const text = JSON.stringify(w2.data); assert.ok(!/secret|baselineBpm|"seed"|stageDurationSec|"events"|"orders"|"gaps"|supportChanges/.test(text)); assert.deepEqual(Object.keys(w2.data).sort(), ['elapsedSec', 'ended', 'fetalConnectedAtSec', 'fhr', 'fromSec', 'maternal', 'oxygenTimeline', 'spo2', 'stepSec', 'supportSegments', 'toSec', 'toco']); ok('the response carries samples only: no settings, events, schedule or orders');
const a2first = await win(A2R1, a2); const b1first = await win(B1R1, b1); assert.notEqual(Math.floor(a2first.data.elapsedSec), Math.floor(w2.data.elapsedSec)); ok('each learner has their own attempt clock');

// --- freezing ---
const cfg = (await call('GET', '/monitoring/v1/rooms/1001/config', undefined, sa)).data; assert.ok(cfg.config && cfg.version >= 1);
const edited = structuredClone(cfg.config); edited.oximetry.startSpo2 = 91; edited.maternal.baselineBpm = 120;
const saved = await call('PUT', '/monitoring/v1/rooms/1001/config', { config: edited, expectedVersion: cfg.version }, sa); assert.equal(saved.status, 200); assert.equal(saved.data.version, cfg.version + 1);
assert.equal((await call('PUT', '/monitoring/v1/rooms/1001/config', { config: edited, expectedVersion: cfg.version }, sa)).status, 409); ok('a stale save is refused (version conflict)');
const invalid = await call('PUT', '/monitoring/v1/rooms/1001/config', { config: { ...edited, stageDurationSec: 5 }, expectedVersion: saved.data.version }, sa); assert.equal(invalid.status, 422); ok('the server validates a config before saving it');
const a1after = await win(A1R1, a1); assert.equal(a1after.data.spo2[0], w2.data.spo2[0]); assert.equal(a1after.data.maternal[0], w2.data.maternal[0]); ok("A1's running attempt keeps the settings it opened with after an edit");
const b1after = await win(B1R1, b1); assert.equal(b1after.data.spo2[0], b1first.data.spo2[0]); ok("B1's running attempt is also unchanged");
const fresh = await call('POST', `/monitoring/v1/assignments/${B1R2}/meta`, {}, b1); assert.equal(fresh.status, 200); ok('a different room is unaffected');
// A new attempt (A2 had already opened theirs above, so use a room edit seen by a not-yet-opened assignment): A1's room 1003 assignment has not been opened.
const A1R3 = ids['a1-r1003'].assignmentId; const cfg3 = (await call('GET', '/monitoring/v1/rooms/1003/config', undefined, sa)).data; const e3 = structuredClone(cfg3.config); e3.oximetry.startSpo2 = 88; e3.seed = 4242;
assert.equal((await call('PUT', '/monitoring/v1/rooms/1003/config', { config: e3, expectedVersion: cfg3.version }, sa)).status, 200);
const newAttempt = await win(A1R3, a1); assert.equal(newAttempt.data.spo2[0], 88); ok('a fresh attempt picks up the saved edit');
// restore
await call('PUT', '/monitoring/v1/rooms/1001/config', { config: cfg.config, expectedVersion: saved.data.version }, sa);
const cur3 = (await call('GET', '/monitoring/v1/rooms/1003/config', undefined, sa)).data; await call('PUT', '/monitoring/v1/rooms/1003/config', { config: cfg3.config, expectedVersion: cur3.version }, sa);

// --- conditional fetal start (room 1002 = order + connection) ---
const metaR2 = await call('POST', `/monitoring/v1/assignments/${A1R2}/meta`, {}, a1); assert.equal(metaR2.data.fetalChannelsEnabled, false);
const early = await win(A1R2, a1); assert.deepEqual(early.data.fhr, []); assert.equal(early.data.fetalConnectedAtSec, null); assert.ok(early.data.maternal.length > 0);
await sleep(1500); // let the attempt clock pass 0:01 so a connection time of 0 cannot be confused with "from the start"
const ev = (event, t = sa) => call('POST', `/monitoring/v1/harness/assignments/${A1R2}/fetal-event`, { event }, t);
assert.equal((await ev('connect', a1)).status, 403); assert.equal((await ev('connect')).data.applied, false); ok('a learner cannot send harness events, and connecting before an order is refused');
assert.equal((await ev('order')).data.applied, true); assert.equal((await ev('order')).data.applied, false);
const conn = await ev('connect'); assert.equal(conn.data.applied, true); const again = await ev('connect'); assert.equal(again.data.applied, false);
await sleep(1200);
const late = await win(A1R2, a1); assert.ok(late.data.fetalConnectedAtSec > 0); assert.ok(late.data.fhr.slice(0, late.data.fetalConnectedAtSec - late.data.fromSec).every((v) => v === null)); assert.ok(late.data.fhr.some((v) => v != null));
assert.equal(late.data.maternal.slice(0, early.data.maternal.length).join(), early.data.maternal.join()); ok('the fetal strip starts at the connection time with no backfill, and maternal samples are unchanged');
const c1 = late.data.fetalConnectedAtSec; await sleep(500); assert.equal((await win(A1R2, a1)).data.fetalConnectedAtSec, c1); ok('the connection time is kept on the server across requests and reloads');

// --- assignment lifecycle (needs seed-lifecycle-fixtures.mjs; set LIFECYCLE_IDS) ---
if (process.env.LIFECYCLE_IDS) {
  const lc = JSON.parse(fs.readFileSync(process.env.LIFECYCLE_IDS, 'utf8')); const L = (k) => lc[k].assignmentId;
  const meta = (id, t) => call('POST', `/monitoring/v1/assignments/${id}/meta`, {}, t);
  const attemptIds = async () => (await call('GET', '/monitoring/v1/harness/attempts', undefined, sa)).data.map((r) => r.assignment_id);
  assert.equal((await meta(L('lc-early-r1001'), a2)).data.enabled, false); assert.ok(!(await attemptIds()).includes(L('lc-early-r1001'))); ok('a case scheduled hours early creates no monitor');
  assert.equal((await meta(L('lc-done-notrace-r1003'), a2)).data.enabled, false); assert.ok(!(await attemptIds()).includes(L('lc-done-notrace-r1003'))); ok('a completed case with no trace creates no monitor');
  const live = await win(L('lc-active-300s-r1001'), a2); assert.ok(live.data.elapsedSec > 299 && live.data.elapsedSec < 312, `elapsed ${live.data.elapsedSec}`); assert.equal(live.data.ended, false); assert.equal(live.data.traceEndedAtSec, undefined); ok('an active case started 300s ago follows its case clock');
  const sandbox = await meta(L('lc-sandbox-early-r1003'), b1); assert.equal(sandbox.data.enabled, true); ok('a sandbox assignment opens immediately even with a future window');
  const done = await win(L('lc-done-75s-r1002'), a2); assert.equal(done.status, 200); assert.ok(Math.abs(done.data.elapsedSec - 75) < 0.05, `elapsed ${done.data.elapsedSec}`); assert.equal(done.data.toSec, 75); assert.equal(done.data.traceEndedAtSec, 75); assert.equal(done.data.endReason, 'completed'); assert.equal(done.data.ended, true);
  ok('a case completed at 75s of 300s reads 75s, not 300s');
  await sleep(1300); const done2 = await win(L('lc-done-75s-r1002'), a2); assert.equal(done2.data.elapsedSec, done.data.elapsedSec); assert.equal(done2.data.toSec, 75); ok('the stopped clock does not move');
  const hist = await call('POST', `/monitoring/v1/assignments/${L('lc-done-75s-r1002')}/window`, { fromSec: 40, toSec: 99999 }, a2); assert.equal(hist.data.toSec, 75); assert.ok(hist.data.maternal.length === 36); assert.equal(hist.data.fetalConnectedAtSec, 60); assert.ok(hist.data.fhr.slice(0, 20).every((v) => v === null) && hist.data.fhr.slice(20).some((v) => v != null)); ok('history before completion is preserved, including the fetal strip that started at 60s');
  const late = await call('POST', `/monitoring/v1/harness/assignments/${L('lc-done-75s-r1002')}/fetal-event`, { event: 'order' }, sa); assert.equal(late.data.applied, false); assert.match(late.data.message, /completed/);
  const after = await win(L('lc-done-75s-r1002'), a2); assert.equal(after.data.fetalConnectedAtSec, 60); ok('a late harness event is refused and changes nothing');
}

console.log(`\nAll ${n} groups passed.`);
