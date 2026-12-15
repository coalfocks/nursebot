// Item 18 QA of the ISOLATED p91adm preview: publishing NEW authored MAR versions is Super Admin only (both publish
// RPCs + the shared version table). Viewing/assigning existing versions, learner launch and frozen MAR stay intact.
// Synthetic data only. One browser flow at a time. Prints PASS/FAIL/INFO lines only; never prints credentials.
// Usage: HOST_MAP=<public-ip> node mar-publish-qa.mjs <app-url> [--api-only | --ui-only]  (--ui-only: browser flows only,
// e.g. after an --api-only run; the unchanged-rows check is then relative to the start of the UI run)
// Direct-API checks go to the local preview gateway (127.0.0.1:55823), never a shared project.
// Commits (synthetic, preview DB only): two Super Admin versions (one per publish RPC), one assignment per school admin
// (existing version, own learner), learner A starts the seeded frozen-MAR attempt. Re-run needs a fresh stack + prep.
import { createRequire } from 'node:module';
import fs from 'node:fs';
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
const rid = (n) => Number(sql(`select id from public.rooms where room_number = '${n}'`));
const R_LOCAL = rid('A-LOCAL-1'), R_AUTH2 = rid('A-AUTH-2'), R_204 = rid('204');
const P_AUTH2 = sql(`select patient_id from public.rooms where id = ${R_AUTH2}`);
const P_204 = sql(`select patient_id from public.rooms where id = ${R_204}`);
const A2 = '18180000-0000-4000-8000-0000000000a2';
const SA_V2 = `qa18-super-manual`;
const vcount = () => Number(sql('select count(*) from public.mar_authored_case_versions'));
// Every row present before the QA (versions, packets, frozen snapshots, MAR events/history, baseline versions,
// materialization ops, assignments, feedback): count of rows that disappeared or changed.
const snapRows = `select 'v'||md5(t::text) from public.mar_authored_case_versions t union all select 'p'||md5(t::text) from public.manual_mar_packets t
  union all select 's'||md5(t::text) from public.manual_mar_assignment_snapshots t union all select 'e'||md5(t::text) from public.mar_administration_events t
  union all select 'h'||md5(t::text) from public.mar_history_revisions t union all select 'b'||md5(t::text) from public.mar_assignment_baseline_versions t
  union all select 'o'||md5(t::text) from public.mar_assignment_materialization_operations t union all select 'f'||md5(t::text) from public.case_feedback t
  union all select 'a'||md5((to_jsonb(t) - 'status' - 'updated_at' - 'started_at')::text) from public.student_room_assignments t`;
sql(`create schema if not exists qa18; drop table if exists qa18.qa_rows; create table qa18.qa_rows (h) as ${snapRows}`);
const lost = () => Number(sql(`select count(*) from qa18.qa_rows q where not exists (select 1 from (${snapRows}) n(h) where n.h = q.h)`));
const vd0 = sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.mar_authored_case_versions t`);
const fz0 = sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.manual_mar_assignment_snapshots t`);
const fb0 = sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.case_feedback t`);
const hist0 = sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.mar_administration_events t where t.assignment_id is null`);

async function token(k) {
  const u = cred(k);
  const r = await fetch(`${GW}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON }, body: JSON.stringify({ email: u.email, password: u.password }) });
  return (await r.json()).access_token;
}
async function api(tok, method, path, body, prefer = 'return=representation') {
  const headers = { apikey: ANON, 'content-type': 'application/json', prefer };
  if (tok) headers.authorization = `Bearer ${tok}`;
  const r = await fetch(`${GW}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, rows: Array.isArray(json) ? json.length : null, msg: (json && json.message) || '' };
}
const rpc = (tok, name, body) => api(tok, 'POST', `rpc/${name}`, body);
const refused = (r) => r.status >= 400 && String(r.msg).includes('MAR_PUBLISH_SUPER_ADMIN_ONLY');
const s = (r) => `${r.status} ${String(r.msg).slice(0, 60)}`;

const UI_ONLY = process.argv.includes('--ui-only');
const v0 = vcount();
if (!UI_ONLY) {
const ta = await token('admin.a'), tb = await token('admin.b'), ts = await token('superadmin'), tl = await token('learner');
// ---------- 1. both publish RPCs refused for every non-Super-Admin (owning school A, other school B, learner, anon) ----------
for (const [who, tok] of [['adminA(owning)', ta], ['adminB(other)', tb], ['learner', tl]]) {
  for (const [room, label] of [[R_LOCAL, 'school A case A-LOCAL-1'], [R_204, 'shared all-schools 204']]) {
    const r = await rpc(tok, 'publish_mar_case_version', { p_room_id: room, p_case_version: null });
    check(`API ${who} publish_mar_case_version on ${label} refused`, refused(r), s(r));
  }
  for (const [room, label] of [[R_AUTH2, 'school A case A-AUTH-2'], [R_204, 'shared all-schools 204']]) {
    const r = await rpc(tok, 'publish_mar_case_version_from_manual_packet', { p_room_id: room, p_case_version: `qa18-${who}` });
    check(`API ${who} publish_mar_case_version_from_manual_packet on ${label} refused`, refused(r), s(r));
  }
  const r = await rpc(tok, 'publish_mar_case_version_from_manual_packet', { p_room_id: R_AUTH2, p_case_version: null });
  check(`API ${who} re-publish of the EXISTING manual version name refused (no reuse leak)`, refused(r), s(r));
  const w = await api(tok, 'POST', 'mar_authored_case_versions', { room_id: R_LOCAL, patient_id: P_AUTH2, school_id: 'a0000000-0000-4000-8000-00000000000a', case_version: 'qa18-direct', order_snapshot: [], event_snapshot: [], content_hash: 'x', created_by: cred('admin.a').id });
  check(`API ${who} direct INSERT into mar_authored_case_versions refused`, w.status >= 400, s(w));
  const d = await api(tok, 'DELETE', `mar_authored_case_versions?room_id=eq.${R_LOCAL}`);
  check(`API ${who} direct DELETE of versions removes nothing`, d.status >= 400 || d.rows === 0, s(d));
}
for (const name of ['publish_mar_case_version', 'publish_mar_case_version_from_manual_packet']) {
  const r = await rpc(null, name, { p_room_id: R_LOCAL, p_case_version: null });
  check(`API anon ${name} refused`, r.status >= 400, s(r));
}
check('no version rows written by any refused call', vcount() === v0, `${v0} -> ${vcount()}`);
check('existing versions byte-identical after refusals', sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.mar_authored_case_versions t`) === vd0);

// ---------- 2. viewing and assigning existing versions (school admins) ----------
let r = await api(ta, 'GET', 'mar_authored_case_versions?select=room_id,case_version');
check('API adminA views own-school versions (RLS)', r.status === 200 && r.rows >= 2, `${r.status} rows=${r.rows}`);
r = await rpc(ta, 'get_mar_published_case_version', { p_room_id: R_LOCAL });
check('API adminA get_mar_published_case_version (A-LOCAL-1)', r.status === 200 && /mar-v1$/.test(r.json?.caseVersion ?? ''), `${r.status} ${r.json?.caseVersion}`);
r = await rpc(tb, 'get_mar_published_case_version', { p_room_id: R_204 });
check('API adminB get_mar_published_case_version (shared 204)', r.status === 200 && /manual-r1$/.test(r.json?.caseVersion ?? ''), `${r.status} ${r.json?.caseVersion}`);
const nA = Number(sql('select count(*) from public.student_room_assignments'));
r = await rpc(ta, 'create_assignment_with_mar_materialization', { p_request_id: crypto.randomUUID(), p_assignment_id: crypto.randomUUID(), p_student_id: cred('learner').id, p_room_id: R_LOCAL, p_school_id: 'a0000000-0000-4000-8000-00000000000a', p_case_version: `room-${R_LOCAL}-mar-v1`, p_effective_date: new Date().toISOString(), p_window_start: new Date().toISOString(), p_window_end: new Date(Date.now() + 7 * 864e5).toISOString() });
check('API adminA assigns the existing A-LOCAL-1 version to own learner (materialized)', r.status === 200 && r.json?.caseVersion === `room-${R_LOCAL}-mar-v1`, s(r));
r = await rpc(tb, 'create_assignment_with_mar_materialization', { p_request_id: crypto.randomUUID(), p_assignment_id: crypto.randomUUID(), p_student_id: cred('student.b').id, p_room_id: R_204, p_school_id: 'a0000000-0000-4000-8000-00000000000b', p_case_version: `room-${R_204}-manual-r1`, p_effective_date: new Date().toISOString(), p_window_start: new Date().toISOString(), p_window_end: new Date(Date.now() + 7 * 864e5).toISOString() });
check('API adminB assigns the existing shared 204 version to own learner (materialized)', r.status === 200 && r.json?.eventCount === 1, s(r));
check('exactly two new assignments', Number(sql('select count(*) from public.student_room_assignments')) === nA + 2);
check('assigning wrote no version rows', vcount() === v0);

// ---------- 3. learner launch + frozen MAR ----------
r = await api(tl, 'PATCH', `student_room_assignments?id=eq.${A2}`, { status: 'in_progress' });
check('API learner starts own frozen-MAR attempt', r.status === 200 && r.rows === 1, s(r));
r = await rpc(tl, 'get_manual_mar_packet', { p_patient_id: P_AUTH2, p_room_id: R_AUTH2, p_assignment_id: A2, p_case_version: `room-${R_AUTH2}-mar-v1` });
check('API learner reads frozen MAR packet for the attempt', r.status === 200 && Array.isArray(r.json?.events) && r.json.events.length === 1, s(r));
check('frozen MAR snapshots byte-identical', sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.manual_mar_assignment_snapshots t`) === fz0);
check('feedback/grades rows byte-identical', sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.case_feedback t`) === fb0);

// ---------- 4. Super Admin publishes: exactly one new version per path, no duplicates ----------
r = await rpc(ts, 'publish_mar_case_version', { p_room_id: R_LOCAL, p_case_version: null });
check('API Super Admin publish_mar_case_version (A-LOCAL-1) creates one new version', r.status === 200 && r.json?.reused === false && /mar-v2$/.test(r.json?.caseVersion ?? '') && vcount() === v0 + 1, `${s(r)} ${r.json?.caseVersion} n=${vcount() - v0}`);
r = await rpc(ts, 'publish_mar_case_version_from_manual_packet', { p_room_id: R_204, p_case_version: SA_V2 });
check('API Super Admin publish_mar_case_version_from_manual_packet (204) creates one new version', r.status === 200 && r.json?.reused === false && vcount() === v0 + 2, `${s(r)} n=${vcount() - v0}`);
r = await rpc(ts, 'publish_mar_case_version_from_manual_packet', { p_room_id: R_204, p_case_version: SA_V2 });
check('API Super Admin repeat of the same publish is reused (no duplicate)', r.status === 200 && r.json?.reused === true && vcount() === v0 + 2, `${s(r)} n=${vcount() - v0}`);
check('new versions are exactly the two Super Admin ones', sql(`select count(*) from public.mar_authored_case_versions where created_by = '${cred('superadmin').id}' and (case_version = '${SA_V2}' or case_version = 'room-${R_LOCAL}-mar-v2')`) === '2');
check('pre-existing MAR/assignment/feedback rows unchanged (only intended additions + learner status)', lost() === 0, `lost=${lost()}`);
check('case-level MAR history (assignment_id null) byte-identical', sql(`select md5(string_agg(t::text,'|' order by t::text)) from public.mar_administration_events t where t.assignment_id is null`) === hist0);

}
const vApi = vcount();
if (!process.argv.includes('--api-only')) {
  const args = ['--no-sandbox', ...(process.env.HOST_MAP ? [`--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ${process.env.HOST_MAP}`] : [])];
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args });
  const writes = [];
  async function flow(name, user, fn, allowWrites = false) {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' });
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.dismiss());
    page.on('request', (q) => {
      if (!allowWrites && !['GET', 'HEAD', 'OPTIONS'].includes(q.method()) && /\/rest\/v1\/(?!rpc\/(get_|admin_list|list_|patient_teaching|walkthrough|learning_library))/.test(q.url())) writes.push(`${name} ${q.method()} ${new URL(q.url()).pathname}`);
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
  const go = async (page, path) => { await page.goto(APP + path); await page.waitForTimeout(3000); };
  const marUi = async (page, who, expectAuthor, [patientId, roomId, med] = [P_AUTH2, R_AUTH2, 'Synthetic heparin']) => {
    await go(page, `/emr?patientId=${patientId}&roomId=${roomId}&tab=mar`);
    const body = await page.locator('body').innerText();
    const pub = await page.getByRole('button', { name: /Publish packet/ }).count();
    const save = await page.getByRole('button', { name: /Save packet|Add medication\/event/ }).count();
    if (!body.includes(med) && !pub && !save) { info(`UI ${who}: EMR MAR tab (${med}) not rendered in preview (fixture gap) - covered by vitest`); return; }
    if (!expectAuthor) check(`UI ${who}: MAR viewable, no Publish/Save packet/Add medication`, pub === 0 && save === 0, `pub=${pub} save=${save}`);
    else info(`UI ${who}: MAR authoring controls`, `publish=${pub} save/add=${save}`);
  };
  for (const [who, user] of [['adminA(owning)', 'admin.a'], ['adminB(other)', 'admin.b']]) {
    await flow(`${who} MAR`, user, async (page) => {
      await marUi(page, who, false);
      await marUi(page, `${who} shared 204`, false, [P_204, R_204, 'Synthetic metoprolol']);
      await go(page, '/admin/rooms');
      check(`UI ${who}: Room Management read-only notice`, (await page.getByTestId('case-read-only-notice').count()) > 0);
    });
  }
  check('UI: no writes / publish RPCs from school-admin flows', writes.length === 0, writes.slice(0, 3).join(', '));
  await flow('super MAR', 'superadmin', async (page) => { await marUi(page, 'super', true); await marUi(page, 'super shared 204', true, [P_204, R_204, 'Synthetic metoprolol']); }, true);
  await browser.close();
}
check('no version rows written by UI flows', vcount() === vApi, `${vApi} -> ${vcount()}`);
check('pre-existing rows still unchanged after all flows', lost() === 0);
console.log(results.join('\n'));
const n = results.filter((x) => !x.startsWith('INFO'));
console.log(`${n.filter((x) => x.startsWith('PASS')).length}/${n.length} PASS`);
process.exit(results.some((x) => x.startsWith('FAIL')) ? 1 : 0);
