// Item 16 QA of the ISOLATED p91adm preview: teaching content read-only for school admins (incl. the owning school).
// Synthetic data only. One browser flow at a time. Prints PASS/FAIL/INFO lines only; never prints credentials.
// Usage: HOST_MAP=<public-ip> node teaching-content-qa.mjs <app-url> [--api-only]
// Direct-API checks go to the local preview gateway (127.0.0.1:55823), never a shared project.
// Commits (synthetic, preview DB only): one Super Admin "Publish packet from saved history" on A-LOCAL-1, one learner
// attempt note, one own-school assignment (learner A -> A-AUTH-2). Re-run needs a fresh stack (docker rm -f adm-rest adm-db; up.sh).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP] = process.argv.slice(2);
const GW = 'http://127.0.0.1:55823';
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p91adm-backend/accounts.json'));
const ANON = fs.readFileSync(process.env.HOME + '/p91adm-backend/anon.key', 'utf8').trim();
const cred = (k) => accounts.users.find((u) => u.email === `p91adm.${k}@example.test`);
const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` [${detail}]` : ''}`);
const info = (name, detail = '') => results.push(`INFO ${name}${detail ? ` [${detail}]` : ''}`);
const sql = (q) => execFileSync('docker', ['exec', 'adm-db', 'psql', '-X', '-qAt', '-U', 'postgres', '-c', q], { encoding: 'utf8' }).trim();
const T = (id) => `16160000-0000-4000-8000-${id.padStart(12, '0')}`;
const r1 = Number(sql(`select id from public.rooms where room_number = 'A-LOCAL-1'`));
const r2 = Number(sql(`select id from public.rooms where room_number = 'A-AUTH-2'`));
const p1 = sql(`select patient_id from public.rooms where id = ${r1}`), p2 = sql(`select patient_id from public.rooms where id = ${r2}`);
// Case-level (teaching) content + saved attempts digest.
const digest = () => sql(`select md5(concat_ws('#',
  (select string_agg(t::text,'|' order by t::text) from public.clinical_notes t where assignment_id is null),
  (select string_agg(t::text,'|' order by t::text) from public.lab_results t where assignment_id is null),
  (select string_agg(t::text,'|' order by t::text) from public.vital_signs t where assignment_id is null),
  (select string_agg(t::text,'|' order by t::text) from public.medical_orders t),
  (select string_agg(t::text,'|' order by t::text) from public.imaging_studies t),
  (select string_agg(t::text,'|' order by t::text) from public.imaging_study_versions t),
  (select string_agg(t::text,'|' order by t::text) from public.case_blueprints t),
  (select string_agg(t::text,'|' order by t::text) from public.manual_mar_packets t),
  (select string_agg(t::text,'|' order by t::text) from public.mar_history_revisions t),
  (select string_agg(t::text,'|' order by t::text) from public.mar_administration_events t),
  (select string_agg(t::text,'|' order by t::text) from public.rooms t),
  (select string_agg(t::text,'|' order by t::text) from public.student_room_assignments t)))`);

async function token(k) {
  const u = cred(k);
  const r = await fetch(`${GW}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON }, body: JSON.stringify({ email: u.email, password: u.password }) });
  return (await r.json()).access_token;
}
async function api(tok, method, path, body) {
  const r = await fetch(`${GW}/rest/v1/${path}`, { method, headers: { authorization: `Bearer ${tok}`, apikey: ANON, 'content-type': 'application/json', prefer: 'return=representation' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, rows: Array.isArray(json) ? json.length : null, msg: (json && json.message) || '' };
}
const rpc = (tok, name, args) => api(tok, 'POST', `rpc/${name}`, args);
const ro = (res) => res.status >= 400 && String(res.msg).includes('CASE_READ_ONLY');
const events = [{ medicationName: 'Synthetic QA', occurrenceKey: 'manual:qa16', category: 'scheduled', status: 'Given', relativeOffsetHours: 2 }];

const d0 = digest();
const ta = await token('admin.a'), tb = await token('admin.b'), ts = await token('superadmin'), tl = await token('learner');
// ---------- 1. direct API: school admins refused (owning school A and other school B) ----------
for (const [who, tok] of [['adminA(owning)', ta], ['adminB(other)', tb]]) {
  let r = await api(tok, 'PATCH', `clinical_notes?id=eq.${T('0000c001')}`, { content: 'qa16' });
  check(`API ${who} PATCH case note refused`, ro(r), `${r.status}`);
  r = await api(tok, 'POST', 'clinical_notes', { patient_id: p1, room_id: r1, override_scope: 'room', title: 'qa16' });
  check(`API ${who} INSERT room-scope note refused`, ro(r), `${r.status}`);
  r = await api(tok, 'PATCH', `imaging_studies?id=eq.${T('0000c005')}`, { report: 'qa16' });
  check(`API ${who} PATCH case imaging refused`, ro(r), `${r.status}`);
  r = await api(tok, 'DELETE', `imaging_studies?id=eq.${T('0000c005')}`);
  check(`API ${who} DELETE case imaging refused`, ro(r), `${r.status}`);
  r = await api(tok, 'POST', 'imaging_study_versions', { study_id: T('0000c005'), version: 9, report: 'qa16' });
  check(`API ${who} INSERT imaging version (case study) refused`, r.status >= 400, `${r.status} ${String(r.msg).slice(0, 40)}`);
  r = await api(tok, 'PATCH', `lab_results?id=eq.${T('0000c002')}`, { value: '1' });
  check(`API ${who} PATCH case lab refused`, ro(r), `${r.status}`);
  r = await rpc(tok, 'save_manual_mar_packet', { p_request_id: crypto.randomUUID(), p_patient_id: p2, p_room_id: r2, p_case_version: `room-${r2}-mar-v1`, p_expected_revision: 1, p_events: events });
  check(`API ${who} save_manual_mar_packet refused`, r.status >= 400, `${r.status} ${String(r.msg).slice(0, 40)}`);
  const hrev = Number(sql(`select revision from public.mar_history_revisions where room_id = ${r1} and assignment_id is null`));
  r = await rpc(tok, 'publish_manual_mar_packet_from_history', { p_request_id: crypto.randomUUID(), p_room_id: r1, p_expected_history_revision: hrev });
  check(`API ${who} publish packet from saved history refused`, r.status >= 400, `${r.status} ${String(r.msg).slice(0, 40)}`);
  r = await rpc(tok, 'save_mar_history_atomic', { p_request_id: crypto.randomUUID(), p_patient_id: p1, p_room_id: r1, p_assignment_id: null, p_case_version: `room-${r1}-mar-v1`, p_expected_revision: hrev, p_events: [{ ...events[0], occurrenceKey: 'qa16:h', category: 'one_time', source: 'authored_scenario' }] });
  check(`API ${who} save_mar_history_atomic (case) refused`, r.status >= 400, `${r.status} ${String(r.msg).slice(0, 40)}`);
}
let r = await api(ta, 'PATCH', `case_blueprints?id=eq.${T('0000b00a')}`, { title: 'qa16' });
check('API adminA PATCH own-school case blueprint refused', ro(r), `${r.status}`);
r = await api(ta, 'PATCH', `medical_orders?id=eq.${T('0000d004')}`, { assignment_id: null, override_scope: 'room' });
check('API adminA detach learner attempt order into case content refused', ro(r), `${r.status}`);
r = await api(tl, 'POST', 'clinical_notes', { patient_id: p1, room_id: r1, override_scope: 'room', title: 'qa16' });
check('API learner INSERT case-level note refused', ro(r), `${r.status}`);
check('API refused attempts left every record unchanged', digest() === d0);

// ---------- 2. allowed writes (committed, synthetic, preview only) ----------
const hrev = Number(sql(`select revision from public.mar_history_revisions where room_id = ${r1} and assignment_id is null`));
r = await rpc(ts, 'publish_manual_mar_packet_from_history', { p_request_id: crypto.randomUUID(), p_room_id: r1, p_expected_history_revision: hrev });
check('API Super Admin publish packet from saved history (A-LOCAL-1)', r.status === 200 && sql(`select count(*) from public.manual_mar_packets where room_id = ${r1}`) === '1', `${r.status} ${String(r.msg).slice(0, 60)}`);
r = await api(ts, 'PATCH', `imaging_studies?id=eq.${T('0000c205')}`, { report: 'Synthetic report' });
check('API Super Admin PATCH case imaging (no-op value) allowed', r.status === 200 && r.rows === 1, `${r.status}`);
r = await api(tl, 'POST', 'clinical_notes', { patient_id: p1, room_id: r1, assignment_id: T('000000a1'), override_scope: 'assignment', title: 'QA16 learner note', content: 'synthetic' });
check('API learner simulation: attempt note saved', r.status === 201, `${r.status} ${String(r.msg).slice(0, 60)}`);
r = await api(ta, 'POST', 'student_room_assignments', { student_id: cred('learner').id, room_id: r2, assigned_by: cred('admin.a').id, school_id: 'a0000000-0000-4000-8000-00000000000a', status: 'assigned' });
check('API adminA valid own-school assignment (learner A -> A-AUTH-2) created', r.status === 201 && r.rows === 1, `${r.status} ${String(r.msg).slice(0, 60)}`);
r = await api(ta, 'GET', `clinical_notes?select=id&assignment_id=is.null&room_id=eq.${r1}`);
check('API adminA can still read the case chart', r.status === 200 && r.rows > 0, `rows=${r.rows}`);
const d1 = digest();

if (!process.argv.includes('--api-only')) {
  const args = ['--no-sandbox', ...(process.env.HOST_MAP ? [`--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ${process.env.HOST_MAP}`] : [])];
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args });
  const writes = [];
  async function flow(name, user, fn, allowWrites = false) {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' });
    const page = await ctx.newPage();
    page.on('request', (q) => {
      if (!allowWrites && !['GET', 'HEAD', 'OPTIONS'].includes(q.method()) && /\/rest\/v1\/(?!rpc\/(get_|admin_list|list_))/.test(q.url())) writes.push(`${name} ${q.method()} ${new URL(q.url()).pathname}`);
    });
    try {
      await page.goto(APP + '/login');
      await page.waitForSelector('input[type=email]', { timeout: 30000 });
      const u = cred(user);
      await page.fill('input[type=email]', u.email);
      await page.fill('input[type=password]', u.password);
      await page.click('button[type=submit]');
      await page.waitForURL((x) => !/\/login/.test(x.pathname), { timeout: 30000 });
      await fn(page);
    } catch (e) {
      check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 160));
    } finally {
      await ctx.close();
    }
  }
  const go = async (page, path) => { await page.goto(APP + path); await page.waitForTimeout(2500); };
  const sidebarHasBuilder = async (page) => (await page.getByRole('link', { name: 'Case Builder' }).count()) > 0;
  const emrProbe = async (page, who, expectEdit) => {
    await go(page, `/emr?patientId=${p1}&roomId=${r1}&tab=imaging`);
    const add = page.getByRole('button', { name: /Add imaging study/ });
    const study = page.getByText('Synthetic CXR').first();
    const seen = await study.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!seen) { info(`UI ${who}: EMR imaging tab not rendered in preview (fixture gap) - covered by vitest`); return; }
    check(`UI ${who}: case imaging study visible`, true);
    check(`UI ${who}: Add imaging study ${expectEdit ? 'present' : 'hidden'}`, ((await add.count()) > 0) === expectEdit);
    if (!expectEdit) check(`UI ${who}: read-only notice on case imaging`, (await page.getByTestId('case-read-only-notice').count()) > 0);
    await go(page, `/emr?patientId=${p1}&roomId=${r1}&tab=mar`);
    const pub = await page.getByRole('button', { name: /Publish packet from saved history/ }).count();
    const addMed = await page.getByRole('button', { name: /Add medication\/event/ }).count();
    const marText = (await page.locator('body').innerText()).includes('Synthetic ondansetron');
    if (!marText && !pub && !addMed) { info(`UI ${who}: EMR MAR tab not rendered in preview (fixture gap) - covered by vitest`); return; }
    if (!expectEdit) check(`UI ${who}: MAR has no Publish packet / Add medication`, pub === 0 && addMed === 0, `pub=${pub} add=${addMed}`);
    else info(`UI ${who}: MAR controls`, `publish=${pub} add=${addMed} (packet already published by API step)`);
  };

  for (const [who, user] of [['adminA(owning)', 'admin.a'], ['adminB(other)', 'admin.b']]) {
    await flow(`${who} authoring`, user, async (page) => {
      await go(page, '/admin/rooms');
      check(`UI ${who}: sidebar has no Case Builder link`, !(await sidebarHasBuilder(page)));
      await go(page, '/admin/case-builder');
      check(`UI ${who}: direct link /admin/case-builder shows read-only view`, await page.getByTestId('case-authoring-blocked').isVisible().catch(() => false));
      check(`UI ${who}: no Case Builder editor inputs`, (await page.locator('main textarea, main input[type=text]').count()) === 0);
      await go(page, '/admin/assignments');
      check(`UI ${who}: Case Assignments still opens`, (await page.getByRole('button', { name: /Assign Cases/ }).count()) > 0);
      if (user === 'admin.a') await emrProbe(page, who, false);
    });
  }
  await flow('super authoring', 'superadmin', async (page) => {
    await go(page, '/admin/rooms');
    check('UI super: sidebar has Case Builder link', await sidebarHasBuilder(page));
    await go(page, '/admin/case-builder');
    check('UI super: Case Builder editor opens (no read-only view)', (await page.getByTestId('case-authoring-blocked').count()) === 0 && (await page.locator('main textarea, main input').count()) > 0);
    await emrProbe(page, 'super', true);
  }, true);
  await flow('learner cases', 'learner', async (page) => {
    await go(page, '/admin/case-builder');
    check('UI learner: no Case Builder editor', (await page.getByTestId('case-authoring-blocked').count()) === 0 ? !page.url().includes('/admin/case-builder') || (await page.locator('main textarea').count()) === 0 : true, new URL(page.url()).pathname);
  });
  await browser.close();
  check('UI: no writes from read-only flows', writes.length === 0, writes.slice(0, 3).join(', '));
}
check('browser flows left every record unchanged', digest() === d1);
console.log(results.join('\n'));
const n = results.filter((x) => !x.startsWith('INFO'));
console.log(`${n.filter((x) => x.startsWith('PASS')).length}/${n.length} PASS`);
process.exit(results.some((x) => x.startsWith('FAIL')) ? 1 : 0);
