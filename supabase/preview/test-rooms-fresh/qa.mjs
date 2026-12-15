// Headless-Chrome QA of the ISOLATED p96tr preview (Test Rooms reset). Synthetic data only. One flow at a time.
// Usage: node qa.mjs <app-url> <label> <mode>   mode = main (repro on origin/main build) | fix
// Prints PASS/FAIL/INFO lines only; never prints credentials. Reads accounts from ~/p96tr-backend (mode 600).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP, LABEL = 'run', MODE = 'fix'] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p96tr-backend/accounts.json'));
const cred = (k) => accounts.users.find((u) => u.email === `p96tr.${k}@example.test`);
const T1 = cred('t1').id;
const A = { completedA: 'c9620000-0000-4000-8000-00000000000a', completedB: 'c9620000-0000-4000-8000-00000000000b',
  activeC: 'c9620000-0000-4000-8000-00000000000c', classroomD: 'c9620000-0000-4000-8000-00000000000d',
  libraryE: 'c9620000-0000-4000-8000-00000000000e', t2F: 'c9620000-0000-4000-8000-00000000000f' };
const TABLES = ['student_room_assignments', 'lab_results', 'medical_orders', 'vital_signs', 'clinical_notes', 'imaging_studies',
  'chat_messages', 'manual_mar_assignment_snapshots', 'profiles', 'rooms', 'patients', 'manual_mar_packets'];

const sql = (q) => execFileSync('docker', ['exec', '-i', 'p96tr-db', 'psql', '-U', 'postgres', '-qAtX', '-v', 'ON_ERROR_STOP=1'], { input: q }).toString().trim();
const ids = Object.fromEntries(TABLES.map((t) => [t, sql(`select coalesce(string_agg(quote_literal(id::text), ',' order by id::text), '') from public.${t}`)]));
// md5 of every row that existed before the run (by primary key), per table: any delete or update changes it.
const digest = (t, filter = '') => sql(`select count(*) || ':' || md5(coalesce(string_agg(x::text, '|' order by x.id::text), '')) from public.${t} x where x.id::text in (${ids[t] || "''"}) ${filter}`);
const attemptDigest = (assignment) => ['lab_results', 'medical_orders', 'vital_signs', 'clinical_notes', 'imaging_studies', 'chat_messages', 'manual_mar_assignment_snapshots']
  .map((t) => `${t}=${sql(`select count(*) || ':' || md5(coalesce(string_agg(x::text, '|' order by x.id::text), '')) from public.${t} x where x.assignment_id = '${assignment}'`)}`).join(' ');
const assignmentRow = (id) => sql(`select coalesce(md5(x::text), 'MISSING') || ' status=' || coalesce(x.status, '-') || ' grade=' || coalesce(x.grade::text, '-') || ' completed_at=' || coalesce(x.completed_at::text, '-') from (select 1) d left join public.student_room_assignments x on x.id = '${id}'`);
const t1Attempts = (room) => Number(sql(`select count(*) from public.student_room_assignments where student_id = '${T1}' and room_id = ${room} and is_sandbox`));
const newAttemptIds = (room) => sql(`select coalesce(string_agg(id::text, ',' order by created_at), '') from public.student_room_assignments where student_id = '${T1}' and room_id = ${room} and is_sandbox and id::text not like 'c962%'`);

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const log = (s) => console.log(s);
const check = (name, ok, detail = '') => log(`${ok ? 'PASS' : 'FAIL'} [${LABEL}] ${name}${detail ? ` (${detail})` : ''}`);
const info = (name, detail) => log(`INFO [${LABEL}] ${name}: ${detail}`);

async function withPage(name, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
  const page = await ctx.newPage();
  const state = { dialogs: [], console: [], creates: [], libraryStarts: [], deletes: [] };
  page.on('dialog', (d) => { state.dialogs.push(d.message()); d.accept(); });
  page.on('console', (m) => { if (m.type() === 'error') state.console.push(m.text().slice(0, 200)); });
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (u.pathname.endsWith('/rpc/create_test_user_assignment_with_manual_snapshot')) state.creates.push(JSON.parse(r.postData() || '{}').p_assignment_id);
    if (u.pathname.endsWith('/rpc/start_learning_library_test_room_practice')) state.libraryStarts.push(JSON.parse(r.postData() || '{}').p_attempt_id);
    if (r.method() === 'DELETE') state.deletes.push(`${u.pathname.split('/').pop()}?${decodeURIComponent(u.search).slice(0, 120)}`);
  });
  try {
    await page.goto(APP + '/login');
    await page.waitForSelector('input[type=email]', { timeout: 30000 });
    await page.fill('input[type=email]', cred('t1').email);
    await page.fill('input[type=password]', cred('t1').password);
    await page.click('button[type=submit]');
    await page.waitForURL((x) => !/\/login/.test(x.pathname), { timeout: 30000 });
    await page.goto(APP + '/test-rooms');
    await page.getByRole('heading', { name: 'Room P96-A' }).waitFor({ timeout: 30000 });
    await page.waitForTimeout(1500);
    await fn(page, state);
  } catch (e) {
    check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 200));
  } finally {
    await ctx.close();
  }
}
const card = (page, room) => page.locator('div.shadow-sm', { has: page.getByRole('heading', { name: `Room ${room}`, exact: true }) });
const banner = async (page) => ((await page.locator('div.bg-red-50').allTextContents())[0] ?? '').trim();
async function settle(page, room) {
  await page.waitForTimeout(800);
  for (let i = 0; i < 40; i += 1) {
    if (await card(page, room).getByRole('button', { name: /Reset session/ }).isEnabled().catch(() => true)) break;
    await page.waitForTimeout(250);
  }
  await page.waitForTimeout(1200);
}

const ATTEMPT_TABLES = ['student_room_assignments', 'lab_results', 'medical_orders', 'vital_signs', 'clinical_notes', 'imaging_studies', 'chat_messages', 'manual_mar_assignment_snapshots'];
const before = Object.fromEntries(TABLES.map((t) => [t, digest(t)]));
const beforeExC = Object.fromEntries(ATTEMPT_TABLES.map((t) => [t, digest(t, `and x.${t === 'student_room_assignments' ? 'id' : 'assignment_id'}::text is distinct from '${A.activeC}'`)]));
const rowA0 = assignmentRow(A.completedA), attA0 = attemptDigest(A.completedA);
const rowB0 = assignmentRow(A.completedB), attB0 = attemptDigest(A.completedB);
const rowE0 = assignmentRow(A.libraryE), attE0 = attemptDigest(A.libraryE);

await withPage('listing', async (page) => {
  const classroomButtons = await card(page, 'P96-D').getByRole('button').allTextContents();
  info('classroom room P96-D buttons', classroomButtons.map((s) => s.trim()).join(' | '));
  check('classroom (non-sandbox) attempt of T1 is not listed as a Test Room session', classroomButtons.some((s) => /Start session/.test(s)));
  const note = await card(page, 'P96-A').getByText('Completed sessions are kept; Reset starts a new one.').count();
  check('completed note shown under P96-A', note === 1);
});

if (MODE === 'main') {
  await withPage('main reset completed', async (page, st) => {
    await card(page, 'P96-A').getByRole('button', { name: /Reset session/ }).click();
    await settle(page, 'P96-A');
    info('dialog', st.dialogs.join(' / '));
    info('banner', await banner(page));
    info('DELETE requests', st.deletes.join(' ; '));
    info('console errors', st.console.filter((c) => /reset|session|remove/i.test(c)).join(' ; ').slice(0, 400));
    info('completed A row after', assignmentRow(A.completedA));
    info('completed A attempt rows after', attemptDigest(A.completedA));
    info('completed A unchanged', String(assignmentRow(A.completedA) === rowA0 && attemptDigest(A.completedA) === attA0));
  });
  await withPage('main reset library', async (page, st) => {
    await card(page, '101').getByRole('button', { name: /Reset session/ }).click();
    await settle(page, '101');
    info('library banner', await banner(page));
    info('library DELETE requests', st.deletes.join(' ; '));
    info('library ungated creates', String(st.creates.length));
    info('library E row after', assignmentRow(A.libraryE));
    info('library new T1 attempts in 101', newAttemptIds(9605) || 'none');
  });
} else {
  await withPage('failed create then retry', async (page, st) => {
    let fail = true;
    await page.route('**/rpc/create_test_user_assignment_with_manual_snapshot', (route) => {
      if (fail) { fail = false; return route.fulfill({ status: 500, contentType: 'application/json', body: '{"code":"XX000","message":"p96tr injected failure"}' }); }
      return route.continue();
    });
    await card(page, 'P96-A').getByRole('button', { name: /Reset session/ }).click();
    await settle(page, 'P96-A');
    check('completed: confirm text', st.dialogs[0] === 'Start a fresh session? Your completed session, grades, feedback and MAR history stay unchanged.', st.dialogs[0]);
    const b1 = await banner(page);
    check('failed create: error shown', /could not|Unable/i.test(b1), b1);
    check('failed create: completed A row + attempt rows unchanged', assignmentRow(A.completedA) === rowA0 && attemptDigest(A.completedA) === attA0);
    check('failed create: no new attempt', t1Attempts(9601) === 1);
    await card(page, 'P96-A').getByRole('button', { name: /Reset session/ }).click();
    await settle(page, 'P96-A');
    check('retry: one new attempt', t1Attempts(9601) === 2, newAttemptIds(9601));
    check('retry reused the same pending id', st.creates.length === 2 && st.creates[0] === st.creates[1] && newAttemptIds(9601) === st.creates[0], st.creates.join(','));
    check('no DELETE requests at all', st.deletes.length === 0, st.deletes.join(';'));
    check('completed A unchanged after fresh start', assignmentRow(A.completedA) === rowA0 && attemptDigest(A.completedA) === attA0);
    const note = await card(page, 'P96-A').getByText('Completed sessions are kept; Reset starts a new one.').count();
    check('fresh attempt is the room\'s current session (note gone)', note === 0);
  });
  await withPage('repeat clicks', async (page, st) => {
    const btn = card(page, 'P96-B').getByRole('button', { name: /Reset session/ });
    await btn.evaluate((el) => { el.click(); el.click(); el.click(); });
    await settle(page, 'P96-B');
    check('3 rapid clicks: one confirm', st.dialogs.length === 1, String(st.dialogs.length));
    check('3 rapid clicks: one create request', st.creates.length === 1, String(st.creates.length));
    check('3 rapid clicks: one new attempt', t1Attempts(9602) === 2);
    check('completed B unchanged', assignmentRow(A.completedB) === rowB0 && attemptDigest(A.completedB) === attB0);
  });
  await withPage('library gate', async (page, st) => {
    await card(page, '101').getByRole('button', { name: /Reset session/ }).click();
    await settle(page, '101');
    const b = await banner(page);
    check('library: gate refusal shown', /Watch every Learning Library video/.test(b), b);
    check('library: went through the gated RPC, never the ungated create', st.libraryStarts.length === 1 && st.creates.length === 0);
    check('library: nothing changed', assignmentRow(A.libraryE) === rowE0 && attemptDigest(A.libraryE) === attE0 && t1Attempts(9605) === 1);
  });
  await withPage('active reset', async (page, st) => {
    await card(page, 'P96-C').getByRole('button', { name: /Reset session/ }).click();
    await settle(page, 'P96-C');
    check('active: destructive confirm', /^Reset this room\?/.test(st.dialogs[0] ?? ''), st.dialogs[0]);
    check('active: old session removed, one fresh attempt', assignmentRow(A.activeC).startsWith('MISSING') && t1Attempts(9603) === 1, newAttemptIds(9603));
    const del = st.deletes.find((d) => d.startsWith('student_room_assignments'));
    check('active: assignment delete scoped to student_id + is_sandbox', Boolean(del && del.includes(`student_id=eq.${T1}`) && del.includes('is_sandbox=eq.true')), del);
    info('active banner', (await banner(page)) || 'none');
  });
}

const after = Object.fromEntries(TABLES.map((t) => [t, digest(t)]));
for (const t of TABLES) {
  const col = ATTEMPT_TABLES.includes(t) ? (t === 'student_room_assignments' ? 'id' : 'assignment_id') : null;
  if (MODE === 'fix' && col) {
    // The ACTIVE session C (and its rows) is intentionally reset in fix mode; every other pre-existing row must be identical.
    const now = digest(t, `and x.${col}::text is distinct from '${A.activeC}'`);
    check(`${t}: pre-existing rows (except active C) unchanged`, beforeExC[t] === now, `${beforeExC[t]} -> ${now}`);
  } else {
    check(`${t}: pre-existing rows unchanged`, before[t] === after[t], `${before[t]} -> ${after[t]}`);
  }
}
check('classroom D row unchanged', assignmentRow(A.classroomD).includes('status=in_progress'));
check('T2 session F unchanged', assignmentRow(A.t2F).includes('status=in_progress'));
await browser.close();
