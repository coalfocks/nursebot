// Item 17 QA of the ISOLATED p91adm preview: teaching charts (rooms.patient_id of any room) are read-only for
// every role except Super Admin. Synthetic data only. One browser flow at a time. Prints PASS/FAIL/INFO lines only;
// never prints credentials. Usage: HOST_MAP=<public-ip> node teaching-chart-qa.mjs <app-url> [--api-only]
// Direct-API checks go to the local preview gateway (127.0.0.1:55823), never a shared project.
// Commits (synthetic, preview DB only): one learner attempt note, one own-school assignment (learner A -> A-I17-1),
// one Super Admin allergy edit of the Item17 linked chart (UI). Re-run needs a fresh stack (docker rm -f adm-rest adm-db; up.sh).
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
const pid = (mrn) => sql(`select id from public.patients where mrn = '${mrn}'`);
const rid = (n) => Number(sql(`select id from public.rooms where room_number = '${n}'`));
const LINKED = pid('SYN-I17-LINKED'), UNLINKED = pid('SYN-I17-UNLINKED'), ARCH = pid('SYN-I17-ARCHIVED');
const LD5 = pid('SYN-T-L&D 05'), LD4 = pid('SYN-T-L&D 04'), T301 = pid('SYN-T-301'), T101 = pid('SYN-T-101');
const R_I17 = rid('A-I17-1'), R_LD5B = rid('L&D 05 B'), R_LD5C = rid('L&D 05 C'), R_LD4A = rid('L&D 04 A');
const R_LOCAL = rid('A-LOCAL-1');
const A1 = '16160000-0000-4000-8000-0000000000a1';
// Pre-existing records (everything except the Item17 seed rows and this script's own committed rows).
const digest = () => sql(`select md5(concat_ws('#',
  (select string_agg(t::text,'|' order by t.id) from public.patients t where t.mrn not like 'SYN-I17-%'),
  (select string_agg(t::text,'|' order by t.id) from public.rooms t where t.room_number not like 'A-I17-%'),
  (select string_agg(t::text,'|' order by t.id) from public.student_room_assignments t where t.room_id <> ${R_I17}),
  (select string_agg(t::text,'|' order by t::text) from public.clinical_notes t where coalesce(t.title,'') <> 'QA17 learner note'),
  (select string_agg(t::text,'|' order by t::text) from public.vital_signs t),
  (select string_agg(t::text,'|' order by t::text) from public.lab_results t)))`);
const i17 = () => sql(`select md5(string_agg(t::text,'|' order by t.id)) from public.patients t where t.mrn like 'SYN-I17-%'`);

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
const tro = (res) => res.status >= 400 && String(res.msg).includes('TEACHING_CHART_READ_ONLY');
const cro = (res) => res.status >= 400 && String(res.msg).includes('CASE_READ_ONLY');
const s = (r) => `${r.status} ${String(r.msg).slice(0, 50)}`;

const d0 = digest(), i0 = i17();
const ta = await token('admin.a'), tb = await token('admin.b'), ts = await token('superadmin'), tl = await token('learner');
// ---------- 1. direct API refusals (owning school A, other school B, learner) ----------
for (const [who, tok] of [['adminA(owning)', ta], ['adminB(other)', tb], ['learner', tl]]) {
  let r = await api(tok, 'PATCH', `patients?id=eq.${LINKED}`, { first_name: 'qa17' });
  check(`API ${who} PATCH owned linked chart refused`, tro(r), s(r));
  r = await api(tok, 'PATCH', `patients?id=eq.${LINKED}`, { deleted_at: new Date().toISOString() });
  check(`API ${who} soft-delete linked chart refused`, tro(r), s(r));
  r = await api(tok, 'DELETE', `patients?id=eq.${LINKED}`);
  check(`API ${who} DELETE linked chart refused`, tro(r), s(r));
  r = await api(tok, 'PATCH', `patients?id=eq.${LD5}`, { allergies: ['qa17'] });
  check(`API ${who} PATCH shared L&D 05 chart (3 stage rooms) refused`, tro(r), s(r));
  r = await api(tok, 'PATCH', `patients?id=eq.${LD4}`, { last_name: 'qa17' });
  check(`API ${who} PATCH library L&D 04 chart refused`, tro(r), s(r));
  r = await api(tok, 'PATCH', `patients?id=eq.${T101}`, { allergies: ['qa17'] });
  check(`API ${who} PATCH shared default all-schools chart (room 101) refused`, tro(r), s(r));
  r = await api(tok, 'PATCH', `patients?id=eq.${ARCH}`, { last_name: 'qa17' });
  check(`API ${who} PATCH chart linked only by archived room refused`, tro(r), s(r));
  r = await api(tok, 'POST', 'patients', [{ id: LINKED, first_name: 'qa17', last_name: 'x', mrn: 'x', date_of_birth: '2000-01-01', gender: 'Other' }], 'return=representation,resolution=merge-duplicates');
  check(`API ${who} upsert over linked chart id refused`, r.status >= 400, s(r));
  r = await api(tok, 'POST', 'patients', { first_name: 'qa17', last_name: 'claim', mrn: 'SYN-QA17-CLAIM', date_of_birth: '2000-01-01', gender: 'Other', school_id: 'a0000000-0000-4000-8000-00000000000a', room_id: R_I17 });
  check(`API ${who} INSERT patient claiming room A-I17-1 refused`, cro(r), s(r));
  r = await api(tok, 'PATCH', `patients?id=eq.${UNLINKED}`, { room_id: R_LD5C });
  check(`API ${who} point unlinked patient at L&D 05 C refused`, cro(r), s(r));
  r = await api(tok, 'PATCH', `rooms?id=eq.${R_LD5B}`, { patient_id: UNLINKED });
  check(`API ${who} replace L&D 05 B patient refused`, r.status >= 400 || r.rows === 0, s(r));
  r = await api(tok, 'PATCH', `rooms?id=eq.${R_I17}`, { patient_id: null });
  check(`API ${who} unlink A-I17-1 refused`, r.status >= 400 || r.rows === 0, s(r));
}
let r = await api(null, 'PATCH', `patients?id=eq.${LINKED}`, { first_name: 'qa17' });
check('API anon PATCH linked chart refused', r.status >= 400, `${r.status}`);
check('API refused attempts left every record unchanged', digest() === d0 && i17() === i0);

// ---------- 2. unchanged / allowed paths ----------
r = await api(ta, 'PATCH', `patients?id=eq.${UNLINKED}`, { first_name: 'Item17' });
check('API adminA PATCH own UNLINKED patient still allowed (unchanged)', r.status === 200 && r.rows === 1, s(r));
r = await api(ta, 'POST', 'rpc/patient_teaching_chart_ids', { p_patient_ids: [LINKED, UNLINKED, ARCH, LD5, T301] });
const ids = new Set(Array.isArray(r.json) ? r.json : []);
check('API helper marks linked/archived-link/L&D/301 as teaching charts, unlinked not', r.status === 200 && ids.size === 4 && !ids.has(UNLINKED), `${r.status} n=${ids.size}`);
r = await api(ts, 'PATCH', `patients?id=eq.${LD5}`, { gender: sql(`select gender from public.patients where id = '${LD5}'`) });
check('API Super Admin PATCH shared L&D 05 chart allowed (no-op value)', r.status === 200 && r.rows === 1, s(r));
r = await api(ta, 'GET', `patients?select=id,first_name&id=eq.${LINKED}`);
check('API adminA can still read the linked chart', r.status === 200 && r.rows === 1, s(r));
r = await api(tl, 'POST', 'clinical_notes', { patient_id: pid('SYN-A-LOCAL'), room_id: R_LOCAL, assignment_id: A1, override_scope: 'assignment', title: 'QA17 learner note', content: 'synthetic' });
check('API learner simulation: attempt note saved', r.status === 201, s(r));
const before = Number(sql(`select count(*) from public.student_room_assignments where room_id = ${R_I17}`));
r = await api(ta, 'POST', 'student_room_assignments', { student_id: cred('learner').id, room_id: R_I17, assigned_by: cred('admin.a').id, school_id: 'a0000000-0000-4000-8000-00000000000a', status: 'assigned' });
const after = Number(sql(`select count(*) from public.student_room_assignments where room_id = ${R_I17}`));
check('API adminA own-school assignment (learner A -> A-I17-1) created once, no duplicate', r.status === 201 && r.rows === 1 && before === 0 && after === 1, `${s(r)} ${before}->${after}`);
check('allowed API steps left pre-existing records unchanged', digest() === d0);

if (!process.argv.includes('--api-only')) {
  const args = ['--no-sandbox', ...(process.env.HOST_MAP ? [`--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ${process.env.HOST_MAP}`] : [])];
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args });
  const writes = [];
  async function flow(name, user, fn, allowWrites = false) {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' });
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.dismiss());
    page.on('request', (q) => {
      if (!allowWrites && !['GET', 'HEAD', 'OPTIONS'].includes(q.method()) && /\/rest\/v1\/(?!rpc\/(get_|admin_list|list_|patient_teaching))/.test(q.url())) writes.push(`${name} ${q.method()} ${new URL(q.url()).pathname}`);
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
  const row = (page, text) => page.getByTestId('admin-patient-row').filter({ hasText: text });
  const emrBadge = async (page, who, patient, room, label) => {
    await go(page, `/emr?patientId=${patient}&roomId=${room}`);
    const header = page.getByTestId('emr-patient-header');
    const seen = await header.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
    if (!seen) { check(`UI ${who}: EMR header (${label}) rendered`, false); return; }
    check(`UI ${who}: EMR header ${label} shows Patient record · Read-only`, (await page.getByTestId('emr-patient-read-only').count()) === 1);
    check(`UI ${who}: EMR ${label} has no Edit intake/output / Sandbox Builder`, (await page.getByText('Edit intake/output').count()) === 0 && (await page.getByText('Sandbox Builder (Baseline)').count()) === 0);
  };

  await flow('adminA(owning) patients', 'admin.a', async (page) => {
    await go(page, '/admin/patients');
    const linked = row(page, 'Owned Linked Chart');
    check('UI adminA: owned linked chart labelled Teaching chart + Read-only', (await linked.getByTestId('teaching-chart-badge').count()) === 1 && (await linked.getByTestId('teaching-chart-read-only').count()) === 1);
    check('UI adminA: archived-only link chart labelled Teaching chart (server helper)', (await row(page, 'Archived Link Chart').getByTestId('teaching-chart-badge').count()) === 1);
    const unl = row(page, 'Owned Unlinked Patient');
    check('UI adminA: owned UNLINKED patient has no teaching label (unchanged)', (await unl.count()) === 1 && (await unl.getByTestId('teaching-chart-badge').count()) === 0);
    const ld5 = row(page, 'Chart T-L&D 05');
    check('UI adminA: owned shared L&D 05 chart (A/B/C) Teaching chart + Read-only', (await ld5.getByTestId('teaching-chart-read-only').count()) === 1 && (await ld5.innerText()).includes('L&D 05 A/B/C'));
    const ld4 = row(page, 'Chart T-L&D 04');
    check('UI adminA: library L&D 04 chart (A/B/C) shared Read-only', (await ld4.getByLabel(/^Read-only:/).count()) >= 1 && (await ld4.innerText()).includes('L&D 04 A/B/C'));
    const d101 = row(page, 'Chart T-101');
    check('UI adminA: shared default chart (room 101) Teaching chart + Read-only', (await d101.getByTestId('teaching-chart-badge').count()) === 1 && (await d101.getByLabel(/^Read-only:/).count()) >= 1);
    check('UI adminA: no Edit/Delete anywhere in Admin > Patients', (await page.getByRole('button', { name: /^(Edit|Delete)$/ }).count()) === 0);
    await go(page, '/admin/rooms');
    check('UI adminA: Room Management read-only notice, no create/link patient controls', (await page.getByTestId('case-read-only-notice').count()) > 0 && (await page.getByText(/Create (new )?patient/).count()) === 0 && (await page.getByText('Link existing patient…').count()) === 0);
    await emrBadge(page, 'adminA', LINKED, R_I17, 'owned linked chart');
    await emrBadge(page, 'adminA', LD5, R_LD5B, 'L&D 05 chart via stage B');
  });
  await flow('adminB(other) patients', 'admin.b', async (page) => {
    await go(page, '/admin/patients');
    const ld4 = row(page, 'Chart T-L&D 04');
    check('UI adminB: shared L&D 04 chart Teaching chart + Read-only', (await ld4.getByTestId('teaching-chart-badge').count()) === 1 && (await ld4.getByLabel(/^Read-only:/).count()) >= 1);
    const d101 = row(page, 'Chart T-101');
    check('UI adminB: shared default chart (room 101) Teaching chart + Read-only', (await d101.getByTestId('teaching-chart-badge').count()) === 1 && (await d101.getByLabel(/^Read-only:/).count()) >= 1);
    check('UI adminB: school A linked chart not listed', (await row(page, 'Owned Linked Chart').count()) === 0);
    check('UI adminB: no Edit/Delete anywhere in Admin > Patients', (await page.getByRole('button', { name: /^(Edit|Delete)$/ }).count()) === 0);
    await emrBadge(page, 'adminB', LD4, R_LD4A, 'L&D 04 chart via stage A');
  });
  check('UI: no writes from read-only flows', writes.length === 0, writes.slice(0, 3).join(', '));
  await flow('super patients', 'superadmin', async (page) => {
    await go(page, '/admin/patients');
    const linked = row(page, 'Owned Linked Chart');
    check('UI super: linked chart has Teaching chart label, no lock', (await linked.getByTestId('teaching-chart-badge').count()) === 1 && (await linked.getByTestId('teaching-chart-read-only').count()) === 0);
    check('UI super: Edit + Delete on linked chart', (await linked.getByRole('button', { name: /Edit/ }).count()) === 1 && (await linked.getByRole('button', { name: /Delete/ }).count()) === 1);
    await linked.getByRole('button', { name: /Edit/ }).click();
    const allergies = page.locator('form div').filter({ has: page.getByText('Allergies (comma separated)') }).locator('input').last();
    await allergies.fill('Synthetic latex');
    const resp = page.waitForResponse((x) => x.request().method() === 'PATCH' && x.url().includes('/rest/v1/patients'), { timeout: 15000 });
    await page.getByRole('button', { name: 'Update patient' }).click();
    const res = await resp.catch(() => null);
    check('UI super: edit of linked chart saved', res?.status() === 200 || res?.status() === 204, `${res?.status()}`);
    await page.waitForTimeout(1500);
    check('UI super: stored allergies updated', sql(`select array_to_string(allergies, ',') from public.patients where id = '${LINKED}'`) === 'Synthetic latex');
    await go(page, `/emr?patientId=${LINKED}&roomId=${R_I17}`);
    check('UI super: EMR header has no read-only badge', (await page.getByTestId('emr-patient-read-only').count()) === 0 && (await page.getByTestId('emr-patient-header').count()) === 1);
  }, true);
  await browser.close();
}
check('pre-existing records unchanged after all flows', digest() === d0);
console.log(results.join('\n'));
const n = results.filter((x) => !x.startsWith('INFO'));
console.log(`${n.filter((x) => x.startsWith('PASS')).length}/${n.length} PASS`);
process.exit(results.some((x) => x.startsWith('FAIL')) ? 1 : 0);
