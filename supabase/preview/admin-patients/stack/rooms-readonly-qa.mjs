// Headless-Chrome + direct-API QA of the ISOLATED p91adm preview for "rooms read-only for school admins".
// Synthetic data only. One browser flow at a time. Prints PASS/FAIL lines only; never prints credentials.
// Usage: HOST_MAP=<public-ip> node rooms-readonly-qa.mjs <app-url> [--api-only]
// Direct-API checks go to the local preview gateway (127.0.0.1:55823), never a shared project.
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
const S = (c) => `a0000000-0000-4000-8000-00000000000${c}`;
const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` [${detail}]` : ''}`);
const sql = (q) => execFileSync('docker', ['exec', 'adm-db', 'psql', '-X', '-qAt', '-U', 'postgres', '-c', q], { encoding: 'utf8' }).trim();
const digest = () => execFileSync('docker', ['exec', '-i', 'adm-db', 'psql', '-X', '-qAt', '-U', 'postgres'], { input: fs.readFileSync(new URL('./rooms-readonly-digest.sql', import.meta.url)), encoding: 'utf8' }).trim();
const roomId = (n) => Number(sql(`select id from public.rooms where room_number = '${n}'`));
const STUDENT_A = cred('learner').id, STUDENT_B = cred('student.b').id;
const SHARED = 'L&D 04 A';

// ---------- direct API helpers ----------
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
const refused = (res, code) => res.status >= 400 && (code ? String(res.msg).includes(code) : true);

// Baseline taken at the start of this run (before any QA attempt).
const d0 = digest();
const OWN = roomId('QA-OWN-A'), R101 = roomId('0101'), SH = roomId(SHARED), BPRIV = roomId('B-PRIV'), RPRIM = roomId('R-PRIM');

// ---------- 1. direct API bypass attempts (school admins) ----------
const ta = await token('admin.a'), tb = await token('admin.b'), ts = await token('superadmin');
for (const [label, id] of [['owned', OWN], ['shared', SH], ['Room 0101', R101]]) {
  const r = await api(ta, 'PATCH', `rooms?id=eq.${id}`, { room_number: 'HACK' });
  check(`API adminA PATCH ${label} room refused`, refused(r, 'CASE_READ_ONLY'), `${r.status}`);
  const d = await api(ta, 'DELETE', `rooms?id=eq.${id}`);
  check(`API adminA DELETE ${label} room refused`, refused(d, 'CASE_READ_ONLY'), `${d.status}`);
}
const ins = await api(ta, 'POST', 'rooms', { room_number: 'QA13-HACK', school_id: S('a') });
check('API adminA INSERT room refused', refused(ins, 'CASE_READ_ONLY'), `${ins.status}`);
const lnk = await api(ta, 'PATCH', `rooms?id=eq.${SH}`, { patient_id: null });
check('API adminA unlink patient via rooms.patient_id refused', refused(lnk, 'CASE_READ_ONLY'), `${lnk.status}`);
const pc = await api(ta, 'POST', 'patients', { first_name: 'QA13', last_name: 'Hack', mrn: 'QA13-HACK', date_of_birth: '1990-01-01', gender: 'Other', school_id: S('a'), room_id: SH });
check('API adminA create+link patient refused', refused(pc, 'CASE_READ_ONLY'), `${pc.status}`);
const pid = sql(`select id from public.patients where mrn = 'SYN-OWN-A1'`);
const pl = await api(ta, 'PATCH', `patients?id=eq.${pid}`, { room_id: OWN });
check('API adminA link patient via patients.room_id refused', refused(pl, 'CASE_READ_ONLY'), `${pl.status}`);
const bb = await api(tb, 'PATCH', `rooms?id=eq.${SH}`, { room_number: 'HACK' });
check('API adminB PATCH shared room refused', refused(bb, 'CASE_READ_ONLY'), `${bb.status}`);
// assignment path
const asg = (student, room, school) => ({ student_id: student, room_id: room, assigned_by: cred('admin.a').id, school_id: school, status: 'assigned' });
const x1 = await api(ta, 'POST', 'student_room_assignments', asg(STUDENT_B, SH, S('a')));
check('API adminA cross-school (B student, school_id=A) refused', refused(x1, 'ASSIGNMENT_CROSS_SCHOOL'), `${x1.status}`);
const x2 = await api(ta, 'POST', 'student_room_assignments', asg(STUDENT_B, SH, S('b')));
check('API adminA cross-school (B student, school_id=B) refused', refused(x2), `${x2.status}`);
const x3 = await api(ta, 'POST', 'student_room_assignments', asg(STUDENT_A, BPRIV, S('a')));
check('API adminA room not visible (B-only) refused', refused(x3, 'ASSIGNMENT_ROOM_NOT_VISIBLE'), `${x3.status}`);
const x4 = await api(ta, 'POST', 'student_room_assignments', asg(STUDENT_A, RPRIM, S('a')));
check('API adminA room not visible (other primary-only) refused', refused(x4, 'ASSIGNMENT_ROOM_NOT_VISIBLE'), `${x4.status}`);
check('API refused attempts left no assignment rows', sql('select count(*) from public.student_room_assignments') === '0');
// super admin still writes (new synthetic room only; removed afterwards)
const sIns = await api(ts, 'POST', 'rooms', { room_number: 'QA13-SUPER', school_id: S('a') });
const sId = sIns.rows === 1 ? sIns.json[0].id : null;
check('API super admin INSERT room', sIns.status === 201 && !!sId, `${sIns.status}`);
const sUp = await api(ts, 'PATCH', `rooms?id=eq.${sId}`, { available_school_ids: [] });
check('API super admin UPDATE room', sUp.status === 200 && sUp.rows === 1, `${sUp.status}`);
const sDel = await api(ts, 'DELETE', `rooms?id=eq.${sId}`);
check('API super admin DELETE room', sDel.status === 200 && sDel.rows === 1, `${sDel.status}`);

if (!process.argv.includes('--api-only')) {
  // ---------- 2. browser flows ----------
  const args = ['--no-sandbox', ...(process.env.HOST_MAP ? [`--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ${process.env.HOST_MAP}`] : [])];
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args });
  const writes = [];
  async function flow(name, user, fn, allowWrites = false) {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' });
    const page = await ctx.newPage();
    page.on('request', (r) => {
      if (!allowWrites && !['GET', 'HEAD', 'OPTIONS'].includes(r.method()) && /\/rest\/v1\//.test(r.url())) writes.push(`${name} ${r.method()} ${new URL(r.url()).pathname}`);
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
  const go = async (page, path) => { await page.goto(APP + path); };
  const heading = (page, n) => page.getByRole('heading', { name: `Room ${n}`, exact: true });
  const expand = async (page, n) => { await heading(page, n).locator('xpath=ancestor::li[1]').locator('button').first().click(); };

  await flow('adminA rooms', 'admin.a', async (page) => {
    await go(page, '/admin/rooms');
    await heading(page, 'QA-OWN-A').waitFor({ timeout: 30000 });
    check('UI adminA: no New Room', (await page.getByRole('button', { name: /New Room/ }).count()) === 0);
    check('UI adminA: no Edit room on any room', (await page.getByTitle('Edit room').count()) === 0);
    check('UI adminA: no Delete/Archive', (await page.getByTitle('Delete room').count()) === 0 && (await page.getByRole('button', { name: /Archive room/ }).count()) === 0);
    check('UI adminA: read-only notice', await page.getByTestId('case-read-only-notice').isVisible());
    check('UI adminA: owned room labelled Read-only', await heading(page, 'QA-OWN-A').locator('xpath=ancestor::li[1]').getByText('Read-only', { exact: true }).isVisible());
    for (const n of ['QA-OWN-A', SHARED, '0101']) {
      await expand(page, n);
      const li = heading(page, n).locator('xpath=ancestor::li[1]');
      check(`UI adminA: ${n} has no Create/Link patient`, (await li.getByRole('button', { name: /Create (new )?patient|Link selected patient/ }).count()) === 0 && (await li.locator('select').count()) === 0);
    }
    check('UI adminA: shared room labelled Shared · Read-only', await heading(page, SHARED).locator('xpath=ancestor::li[1]').getByText('Shared · Read-only').isVisible());
    check('UI adminA: restricted rooms scope (R-LIST yes, R-PRIM/B-PRIV no)', (await heading(page, 'R-LIST').count()) === 1 && (await heading(page, 'R-PRIM').count()) === 0 && (await heading(page, 'B-PRIV').count()) === 0);
    await go(page, '/admin');
    await page.getByText('Room Management').first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    check('UI adminA legacy /admin: no Add/Edit/Delete', (await page.getByRole('button', { name: /Add Room/ }).count()) === 0 && (await page.getByTitle('Edit room').count()) === 0 && (await page.getByTitle('Delete room').count()) === 0);
  });

  await flow('adminB rooms', 'admin.b', async (page) => {
    await go(page, '/admin/rooms');
    await heading(page, 'B-PRIV').waitFor({ timeout: 30000 });
    check('UI adminB: owned B-PRIV visible read-only', (await page.getByTitle('Edit room').count()) === 0);
  });

  await flow('super rooms', 'superadmin', async (page) => {
    await go(page, '/admin/rooms');
    await heading(page, 'QA-OWN-A').waitFor({ timeout: 30000 });
    check('UI super: New Room + Edit room + Delete present', (await page.getByRole('button', { name: /New Room/ }).count()) === 1 && (await page.getByTitle('Edit room').count()) > 0 && (await page.getByTitle('Delete room').count()) > 0);
    check('UI super: no read-only notice', (await page.getByTestId('case-read-only-notice').count()) === 0);
    await expand(page, 'QA-OWN-A');
    check('UI super: Create/Link patient present', (await heading(page, 'QA-OWN-A').locator('xpath=ancestor::li[1]').getByRole('button', { name: 'Link selected patient' }).count()) === 1);
    await heading(page, 'QA-OWN-A').locator('xpath=ancestor::li[1]').getByTitle('Edit room').click();
    check('UI super: editor opens', await page.getByRole('heading', { name: 'Edit Room' }).isVisible({ timeout: 10000 }));
  }, true);

  await flow('adminA assign', 'admin.a', async (page) => {
    await go(page, '/admin/assignments');
    await page.getByRole('button', { name: /Assign Cases/ }).click({ timeout: 30000 });
    await page.getByRole('heading', { name: 'Assign Case' }).waitFor();
    const roomsText = (await page.getByRole('button', { name: /^Room / }).allTextContents()).join('\n');
    check('UI assign: shared + 0101 + owned listed', roomsText.includes(`Room ${SHARED}`) && roomsText.includes('Room 0101') && roomsText.includes('Room QA-OWN-A'));
    check('UI assign: restricted rooms not listed (B-PRIV, R-PRIM)', !roomsText.includes('Room B-PRIV') && !roomsText.includes('Room R-PRIM'));
    check('UI assign: school B student not offered', (await page.getByRole('button', { name: /Student B \(synthetic\)/ }).count()) === 0);
    await page.getByRole('button', { name: /Learner \(synthetic\)/ }).click();
    await page.getByRole('button', { name: `Room ${SHARED}` }).click();
    const start = new Date(Date.now() + 3 * 60000), end = new Date(start.getTime() + 30 * 60000);
    const fmt = (d) => d.toISOString().slice(0, 16);
    const tz = page.locator('select').filter({ has: page.locator('option[value="UTC"]') });
    if (await tz.count()) await tz.first().selectOption('UTC');
    const inputs = page.locator('input[type=datetime-local]');
    await inputs.nth(0).fill(fmt(start));
    await inputs.nth(1).fill(fmt(end));
    await page.getByRole('button', { name: /^Create 1 assignment$/ }).click();
    // Wait for the insert to commit (the PENDING status text appears first), then settle so a duplicate would show.
    for (let i = 0; i < 60 && sql(`select count(*) from public.student_room_assignments where student_id = '${STUDENT_A}' and room_id = ${SH}`) === '0'; i++) await page.waitForTimeout(500);
    await page.getByText(/ASSIGNMENT_CREATE_CONFIRMED|Assignment creation confirmed/).first().waitFor({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const n = sql(`select count(*) from public.student_room_assignments where student_id = '${STUDENT_A}' and room_id = ${SH}`);
    check('UI assign: exactly ONE assignment created', n === '1', `rows=${n}`);
    if (n !== '1') fs.writeFileSync('/tmp/p13-assign-debug.txt', (await page.locator('body').innerText()).slice(-3000));
    check('UI assign: row school = student/admin school', sql(`select school_id from public.student_room_assignments where student_id = '${STUDENT_A}'`) === S('a'));
  }, true);

  // Preview-only QA step: the new row's random effective slot is up to 20 minutes out; bring it to "now" so the
  // learner list (effective_date <= now) shows it without waiting. Only the row this QA just created is touched.
  sql(`update public.student_room_assignments set effective_date = now() - interval '1 minute' where student_id = '${STUDENT_A}' and room_id = ${SH}`);

  const countRoom = async (page) => {
    await page.waitForTimeout(2500);
    const text = await page.locator('main, body').first().innerText();
    return text.split(`Room ${SHARED}`).length - 1;
  };
  await flow('student A cases', 'learner', async (page) => {
    await go(page, '/cases');
    await page.getByText(`Room ${SHARED}`).first().waitFor({ timeout: 30000 }).catch(() => {});
    const c = await countRoom(page);
    check('UI student A: assigned shared case appears exactly once', c === 1, `count=${c}`);
  });
  await flow('student B cases', 'student.b', async (page) => {
    await go(page, '/cases');
    const c = await countRoom(page);
    check('UI student B: case does not appear', c === 0, `count=${c}`);
  });
  await browser.close();
  check('UI: no writes from read-only flows', writes.length === 0, writes.slice(0, 3).join(', '));
}

check('records unchanged (schools/profiles/patients/rooms digest)', digest() === d0);
check('assignment table holds only the QA-created row', sql('select count(*) from public.student_room_assignments') === (process.argv.includes('--api-only') ? '0' : '1'));
console.log(results.join('\n'));
console.log(`${results.filter((r) => r.startsWith('PASS')).length}/${results.length} PASS`);
process.exit(results.some((r) => r.startsWith('FAIL')) ? 1 : 0);
