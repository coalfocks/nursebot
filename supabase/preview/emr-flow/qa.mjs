// QA for the p85mon isolated preview (synthetic only): real Test Rooms -> Start Room -> EMR -> Overview -> Open monitor,
// plus API-level checks (clock clamp, frozen settings, Super Admin-only edits, isolation matrix, completed trace).
// Usage: ACCOUNTS=~/p85mon-backend/accounts.json SHOTS=<dir> DB=p85mon-db node qa.mjs https://<host>/p85mon
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');

const BASE = process.argv[2].replace(/\/+$/, ''); const API = `${BASE}/api`;
const acc = JSON.parse(fs.readFileSync(process.env.ACCOUNTS));
const SHOTS = process.env.SHOTS; const PFX = process.env.PREFIX ?? ''; fs.mkdirSync(SHOTS, { recursive: true });
const DB = process.env.DB ?? 'p85mon-db';
const user = (frag) => acc.users.find((u) => u.email.includes(frag));
const results = []; let failed = 0;
const ok = (name, cond, detail = '') => { results.push({ name, ok: !!cond, detail }); if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const openEmrFromAssignment = async (page) => { await page.locator('[title^="Open EMR"]').first().click(); await page.waitForURL(/\/emr/, { timeout: 20000 }); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const psql = (sql) => execFileSync('docker', ['exec', DB, 'psql', '-U', 'postgres', '-tAc', sql]).toString().trim();

async function login(u) {
  const r = await fetch(`${API}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) });
  return (await r.json()).access_token;
}
async function mon(token, path, body, method = 'POST') {
  const r = await fetch(`${API}/monitoring/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, text, json };
}

// Reset preview-only test state so the run is repeatable: test_user's sessions, all attempts, room 2005 settings back to v1 (baseline 140).
// Seeded B/C assignments are re-started so their attempts are captured at Case Start (case_started_at is set-once, so the
// preview reset clears it with the timestamp trigger briefly disabled; preview-only). Room 2006 goes back to "no config".
psql(`delete from emr_monitoring_attempts; delete from student_room_assignments where student_id = (select id from profiles where email = 'p85mon.testuser.a@example.test'); delete from emr_monitoring_room_configs where room_id = 2006; update emr_monitoring_room_configs set config = jsonb_set(config, '{fhr,baselineBpm}', '140'), config_version = 1 where room_id = 2005; alter table student_room_assignments disable trigger student_room_assignments_case_timestamps; update student_room_assignments set status = 'assigned', completed_at = null, case_started_at = null; alter table student_room_assignments enable trigger student_room_assignments_case_timestamps; update student_room_assignments set status = 'in_progress'`);
const A = user('testuser.a'), B = user('learner.b'), C = user('learner.c'), AD1 = user('admin.school1'), AD2 = user('admin.school2'), SA = user('superadmin');
const tok = { A: await login(A), B: await login(B), C: await login(C), AD1: await login(AD1), AD2: await login(AD2), SA: await login(SA) };
ok('all six synthetic accounts sign in through the isolated auth', Object.values(tok).every(Boolean));

// ---------- Browser: the real learner flow ----------
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await ctx.newPage();
const windowCalls = [];
page.on('response', async (res) => { if (/\/monitoring\/v1\/assignments\/[^/]+\/window$/.test(res.url())) { try { windowCalls.push({ req: res.request().postDataJSON(), body: await res.json() }); } catch { /* */ } } });
const pageErrors = []; page.on('pageerror', (e) => pageErrors.push(e.message));

await page.goto(`${BASE}/login`);
await page.fill('#email', A.email); await page.fill('#password', A.password);
await page.click('button[type="submit"]');
await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
await page.goto(`${BASE}/test-rooms`);
const card = page.locator('div.rounded-lg', { has: page.getByRole('heading', { name: 'Room SYN-LD05A' }) });
await card.getByRole('button', { name: /Start session|Continue session/ }).click();
await page.waitForURL(/\/assignment\/[0-9a-f-]{36}$/, { timeout: 20000 });
const assignmentId = page.url().match(/assignment\/([0-9a-f-]{36})/)[1];
ok('Test Rooms -> Start session created a real assignment row for the test_user', psql(`select count(*) from student_room_assignments where id='${assignmentId}' and student_id='${A.id}' and room_id=2005`) === '1', assignmentId);
await page.screenshot({ path: `${SHOTS}/${PFX}01-assignment-room.png` });
// FREEZE AT CASE START: the assignment page moved the row to in_progress (real case_started_at trigger); the attempt is
// captured then, before any EMR open. A Super Admin then saves v2 and we wait before the first EMR open.
const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(300); } return false; };
ok('Case Start: case_started_at set by the server on the first in_progress', await waitFor(() => psql(`select case_started_at is not null from student_room_assignments where id='${assignmentId}'`) === 't'));
ok('Case Start: attempt captured at start (v1, baseline 140) before any EMR open, clock origin = case_started_at', psql(`select t.frozen_config_version || ':' || (t.frozen_config #>> '{fhr,baselineBpm}') || ':' || (t.started_at = a.case_started_at) from emr_monitoring_attempts t join student_room_assignments a on a.id = t.assignment_id where a.id='${assignmentId}'`) === '1:140:true');
{
  const cur0 = await mon(tok.SA, '/rooms/2005/config', undefined, 'GET');
  const sv = await mon(tok.SA, '/rooms/2005/config', { config: { ...cur0.json.config, fhr: { ...cur0.json.config.fhr, baselineBpm: 128 } }, expectedVersion: cur0.json.version }, 'PUT');
  ok('Super Admin saves v2 after Case Start, before the first EMR open', sv.status === 200 && sv.json.version === 2, `v${sv.json?.version}`);
}
await sleep(8000);

await page.locator('[title="Open EMR for this room"], [title="Open EMR to review patients"]').first().click();
await page.waitForURL(/\/emr/, { timeout: 20000 });
const openMonitor = page.getByTestId('emr-open-monitor');
await openMonitor.waitFor({ timeout: 20000 });
ok('EMR Overview shows "Open monitor" for the monitoring-enabled room', await openMonitor.isVisible());
{
  const fm = await mon(tok.A, `/assignments/${assignmentId}/meta`, {});
  ok('first EMR open still runs on v1 (frozen at Case Start, not at open)', psql(`select frozen_config_version || ':' || (frozen_config #>> '{fhr,baselineBpm}') || ':' || (select count(*) from emr_monitoring_attempts where assignment_id='${assignmentId}') from emr_monitoring_attempts where assignment_id='${assignmentId}'`) === '1:140:1');
  ok('first EMR open: elapsed counts from Case Start (>= the 8s waited before opening)', fm.json?.elapsedSec >= 8, `elapsed ${fm.json?.elapsedSec?.toFixed?.(1)}s`);
}

await page.screenshot({ path: `${SHOTS}/${PFX}02-emr-overview-open-monitor.png` });
await openMonitor.click();
await page.getByTestId('monitoring-chart').waitFor({ timeout: 20000 });
const clockText = async () => (await page.getByTestId('attempt-clock').innerText()).match(/(\d+):(\d+)/).slice(1).map(Number).reduce((m, s) => m * 60 + s);
const traceD = async () => page.getByTestId('trace-fhr').getAttribute('d');
const c1 = await clockText(); const d1 = await traceD();
await page.screenshot({ path: `${SHOTS}/${PFX}03-monitor-open.png` });
await sleep(7000);
const c2 = await clockText(); const d2 = await traceD();
ok('monitor moves: attempt clock advances', c2 > c1, `${c1}s -> ${c2}s`);
ok('monitor moves: FHR trace path changes over time', d1 !== d2);
await page.screenshot({ path: `${SHOTS}/${PFX}04-monitor-moving.png` });
const harnessText = await page.locator('body').innerText();
ok('no harness/test controls in the learner experience', !/harness|fetal event|send event|test controls/i.test(harnessText) && (await page.getByRole('button', { name: /prerequisite|connect fetal|apply event/i }).count()) === 0);
ok('window requests never return samples beyond the server clock', windowCalls.length > 0 && windowCalls.every((w) => w.body.toSec <= w.body.elapsedSec + w.body.stepSec + 1e-6), `${windowCalls.length} window calls`);

// Reload: same position from the server clock, not restarted
const before = await clockText();
await page.reload(); await page.getByTestId('emr-open-monitor').click();
await page.getByTestId('monitoring-chart').waitFor({ timeout: 20000 }); await sleep(1500);
const after = await clockText();
ok('reload keeps the trace position (server clock, no restart)', after >= before && after <= before + 15, `${before}s before reload, ${after}s after`);
await page.screenshot({ path: `${SHOTS}/${PFX}05-after-reload.png` });

// Control room: no monitoring -> no Open monitor
await page.goto(`${BASE}/test-rooms`);
{
  const base = (await mon(tok.SA, '/rooms/2005/config', undefined, 'GET')).json.config;
  const off = await mon(tok.SA, '/rooms/2006/config', { config: { ...base, enabled: false }, expectedVersion: 0 }, 'PUT');
  ok('OFF->ON: room SYN-NOMON saved with monitoring OFF before Case Start', off.status === 200, `status ${off.status}`);
}
const card2 = page.locator('div.rounded-lg', { has: page.getByRole('heading', { name: 'Room SYN-NOMON' }) });
await card2.getByRole('button', { name: /Start session|Continue session/ }).click();
await page.waitForURL(/\/assignment\/[0-9a-f-]{36}$/, { timeout: 20000 });
const ctlAssignment = page.url().match(/assignment\/([0-9a-f-]{36})/)[1];
await waitFor(() => psql(`select case_started_at is not null from student_room_assignments where id='${ctlAssignment}'`) === 't');
{
  const base = (await mon(tok.SA, '/rooms/2005/config', undefined, 'GET')).json.config;
  const on = await mon(tok.SA, '/rooms/2006/config', { config: { ...base, enabled: true }, expectedVersion: 1 }, 'PUT');
  ok('OFF->ON: Super Admin turns monitoring ON mid-case', on.status === 200 && on.json.version === 2, `v${on.json?.version}`);
}

await openEmrFromAssignment(page); await page.getByRole('tab', { name: 'Overview' }).waitFor({ timeout: 20000 }); await sleep(4000);
ok('room without monitoring: no "Open monitor" and no Monitoring tab', (await page.getByTestId('emr-open-monitor').count()) === 0 && (await page.getByRole('tab', { name: 'Monitoring' }).count()) === 0);
await page.screenshot({ path: `${SHOTS}/${PFX}06-control-room-no-monitor.png` });
{
  const m = await mon(tok.A, `/assignments/${ctlAssignment}/meta`, {}); const w = await mon(tok.A, `/assignments/${ctlAssignment}/window`, { fromSec: 0, toSec: 600 });
  ok('OFF->ON: meta and window still not enabled for the attempt started OFF', m.status === 200 && m.json.enabled === false && w.status === 200 && w.json.fhr.length === 0, `meta.enabled=${m.json?.enabled}`);
  ok('OFF->ON: no attempt row was created by any read', psql(`select count(*) from emr_monitoring_attempts where assignment_id='${ctlAssignment}'`) === '0');
}


// ---------- API: clock clamp ----------
const m1 = await mon(tok.A, `/assignments/${assignmentId}/meta`, {});
const far = await mon(tok.A, `/assignments/${assignmentId}/window`, { fromSec: 0, toSec: 100000, nowSec: 100000, elapsedSec: 100000 });
ok('window past the elapsed clock is clamped to the server clock', far.status === 200 && far.json.toSec <= far.json.elapsedSec + far.json.stepSec && far.json.fhr.length <= Math.ceil((far.json.elapsedSec + 1) / far.json.stepSec) + 1, `asked 100000s, got toSec=${far.json?.toSec} at elapsed ${far.json?.elapsedSec?.toFixed?.(1)}`);
const future = await mon(tok.A, `/assignments/${assignmentId}/window`, { fromSec: 50000, toSec: 60000 });
ok('window entirely in the future returns no samples', future.status === 200 && future.json.fhr.filter((v) => v != null).length === 0 && future.json.maternal.filter((v) => v != null).length === 0, `fhr=${future.json?.fhr?.length} maternal=${future.json?.maternal?.length}`);
ok('meta never includes settings', m1.status === 200 && !('config' in m1.json) && !/baselineBpm|events|seed/.test(m1.text));

// ---------- Settings: Super Admin only, frozen per attempt ----------
const v0 = psql(`select frozen_config_version from emr_monitoring_attempts where assignment_id='${assignmentId}'`);
const cur = await mon(tok.SA, '/rooms/2005/config', undefined, 'GET');
const edited = { ...cur.json.config, fhr: { ...cur.json.config.fhr, baselineBpm: 128 } };
for (const [who, t] of [['school-1 admin', tok.AD1], ['school-2 admin', tok.AD2], ['test_user', tok.A], ['learner B', tok.B]]) {
  const r = await mon(t, '/rooms/2005/config', { config: edited, expectedVersion: cur.json.version }, 'PUT');
  ok(`${who} cannot edit monitoring settings`, r.status === 403, `status ${r.status}`);
  const g = await mon(t, '/rooms/2005/config', undefined, 'GET');
  ok(`${who} cannot read monitoring settings`, g.status === 403, `status ${g.status}`);
}
const save = await mon(tok.SA, '/rooms/2005/config', { config: edited, expectedVersion: cur.json.version }, 'PUT');
ok('Super Admin can edit monitoring settings', save.status === 200 && save.json.version === cur.json.version + 1, `v${cur.json.version} -> v${save.json?.version}`);
await mon(tok.A, `/assignments/${assignmentId}/meta`, {});
ok('existing attempt stays frozen after the edit', psql(`select frozen_config_version || ':' || (frozen_config #>> '{fhr,baselineBpm}') from emr_monitoring_attempts where assignment_id='${assignmentId}'`) === `${v0}:140`);
// New attempt (Start fresh in Test Rooms) picks up the new settings
await page.goto(`${BASE}/test-rooms`);
const card3 = page.locator('div.rounded-lg', { has: page.getByRole('heading', { name: 'Room SYN-LD05A' }) });
page.once('dialog', (d) => d.accept());
await card3.getByRole('button', { name: /Start fresh/ }).click();
await page.waitForURL((u) => /\/assignment\/[0-9a-f-]{36}$/.test(u.pathname) && !u.pathname.includes(assignmentId), { timeout: 20000 });
const retakeId = page.url().match(/assignment\/([0-9a-f-]{36})/)[1];
await openEmrFromAssignment(page); await page.getByTestId('emr-open-monitor').waitFor({ timeout: 20000 });
ok('retake (new attempt) picks up the new settings', psql(`select frozen_config_version || ':' || (frozen_config #>> '{fhr,baselineBpm}') from emr_monitoring_attempts where assignment_id='${retakeId}'`) === `${save.json.version}:128`, retakeId);
ok('original attempt still frozen after the retake', psql(`select frozen_config #>> '{fhr,baselineBpm}' from emr_monitoring_attempts where assignment_id='${assignmentId}'`) === '140');

// ---------- Isolation matrix on test_user A's assignment ----------
const denied = {};
for (const [who, t] of [['learner B (same school)', tok.B], ['learner C (other school)', tok.C], ['school-2 admin (other school)', tok.AD2], ['school-1 admin (same school; PR 85 rule: admins do not open learner attempts)', tok.AD1], ['Super Admin as learner (PR 85 rule)', tok.SA]]) {
  const r1 = await mon(t, `/assignments/${assignmentId}/meta`, {}); const r2 = await mon(t, `/assignments/${assignmentId}/window`, { fromSec: 0, toSec: 60 });
  ok(`${who} denied on meta and window`, r1.status === 403 && r2.status === 403, `${r1.status}/${r2.status}`);
  denied[who] = r1.status + r1.text + '|' + r2.status + r2.text;
}
const ghost = await mon(tok.B, `/assignments/00000000-0000-4000-8000-00000000dead/meta`, {});
const ghost2 = await mon(tok.B, `/assignments/00000000-0000-4000-8000-00000000dead/window`, { fromSec: 0, toSec: 60 });
denied['nonexistent assignment'] = ghost.status + ghost.text + '|' + ghost2.status + ghost2.text;
ok('every authenticated denial is byte-identical, including a nonexistent assignment (no existence leak)', new Set(Object.values(denied)).size === 1, Object.values(denied)[0]);
const anon1 = await mon(null, `/assignments/${assignmentId}/meta`, {}); const anon2 = await mon(null, `/assignments/00000000-0000-4000-8000-00000000dead/meta`, {});
ok('no credentials denied (401), identical for real and nonexistent assignments', anon1.status === 401 && anon1.text === anon2.text, anon1.text);
const badTok = await mon(tok.A.slice(0, -4) + 'AAAA', `/assignments/${assignmentId}/meta`, {});
ok('tampered token denied', badTok.status === 401);
ok('learner B can open their own attempt (school 1)', (await mon(tok.B, '/assignments/a5000000-0000-4000-8000-0000000000b1/meta', {})).json?.enabled === true);
ok('learner C can open their own attempt (school 2)', (await mon(tok.C, '/assignments/a5000000-0000-4000-8000-0000000000c1/meta', {})).json?.enabled === true);
const crossC = await mon(tok.A, '/assignments/a5000000-0000-4000-8000-0000000000c1/window', { fromSec: 0, toSec: 60 });
ok('test_user A denied on learner C\'s attempt', crossC.status === 403);
const saList = await mon(tok.SA, '/harness/attempts', undefined, 'GET');
ok('Super Admin can list attempts (read)', saList.status === 200 && saList.json.some((r) => r.assignment_id === assignmentId));
for (const [who, t] of [['school-1 admin', tok.AD1], ['test_user', tok.A]]) ok(`${who} cannot list attempts`, (await mon(t, '/harness/attempts', undefined, 'GET')).status === 403);
const rest = await fetch(`${API}/rest/v1/rpc/emr_monitoring_open_attempt`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tok.A}` }, body: JSON.stringify({ p_user: A.id, p_assignment: assignmentId }) });
ok('monitoring functions are not reachable through public REST', rest.status === 401 || rest.status === 403 || rest.status === 404, `status ${rest.status}`);

// ---------- Completed trace ----------
await page.goto(`${BASE}/assignment/${assignmentId}`); await openEmrFromAssignment(page); await page.getByTestId('emr-open-monitor').click(); await page.getByTestId('monitoring-chart').waitFor();
psql(`update student_room_assignments set status='completed', completed_at=now() where id='${assignmentId}'`);
const e1 = await mon(tok.A, `/assignments/${assignmentId}/window`, { fromSec: 0, toSec: 100000 });
await sleep(3000);
const e2 = await mon(tok.A, `/assignments/${assignmentId}/window`, { fromSec: 0, toSec: 100000 });
ok('completed: clock stops (same elapsed 3s later)', e1.json.ended === true && e1.json.elapsedSec === e2.json.elapsedSec, `elapsed ${e1.json.elapsedSec?.toFixed?.(2)}`);
ok('completed: trace ends at completion, nothing after it', e2.json.traceEndedAtSec <= Math.floor(e2.json.elapsedSec) && e2.json.toSec <= e2.json.elapsedSec + e2.json.stepSec && e2.json.endReason === 'completed');
ok('completed: history still readable', e2.json.maternal.some((v) => v != null));
await page.reload(); await page.getByTestId('emr-open-monitor').click(); await page.getByTestId('trace-ended').waitFor({ timeout: 20000 });
ok('completed: learner sees a static, ended trace', await page.getByTestId('trace-ended').isVisible());
await page.screenshot({ path: `${SHOTS}/${PFX}07-completed-trace.png` });
const cc1 = await clockText(); await sleep(3000); const cc2 = await clockText();
ok('completed: on-screen clock does not run on', cc1 === cc2, `${cc1}s/${cc2}s`);

// Super Admin settings page renders (authoring)
const sa = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); const sp = await sa.newPage();
await sp.goto(`${BASE}/login`); await sp.fill('#email', SA.email); await sp.fill('#password', SA.password); await sp.click('button[type="submit"]');
await sp.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
await sp.goto(`${BASE}/superadmin/monitoring`); await sleep(3000);
ok('Super Admin monitoring settings page loads', /SYN-LD05A/.test(await sp.locator('body').innerText()));
await sp.screenshot({ path: `${SHOTS}/${PFX}08-superadmin-settings.png` });
const ad = await browser.newContext(); const ap = await ad.newPage();
await ap.goto(`${BASE}/login`); await ap.fill('#email', AD1.email); await ap.fill('#password', AD1.password); await ap.click('button[type="submit"]');
await ap.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
await ap.goto(`${BASE}/superadmin/monitoring`); await sleep(2000);
ok('school admin is redirected away from the settings page', !/\/superadmin\/monitoring/.test(ap.url()), ap.url());

ok('no uncaught page errors in the learner flow', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
await browser.close();
fs.writeFileSync(`${SHOTS}/${PFX}qa-results.json`, JSON.stringify({ assignmentId, retakeId, results }, null, 1));
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
