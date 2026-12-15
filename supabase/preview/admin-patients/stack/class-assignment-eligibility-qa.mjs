// Headless-Chrome + direct-API QA of the ISOLATED p91adm preview: ordinary class assignment eligibility (PR 93 item 15).
// Synthetic data only. One browser flow at a time. Prints PASS/FAIL lines only; never prints credentials.
// Usage: [HOST_MAP=<public-ip>] [OLD_APP=<previous draft url>] node class-assignment-eligibility-qa.mjs <app-url>
// Writes: exactly one UI-created assignment (learner A -> A-LOCAL-1) and a preview-only effective_date nudge on that row.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP] = process.argv.slice(2);
const OLD_APP = process.env.OLD_APP;
const GW = 'http://127.0.0.1:55823';
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p91adm-backend/accounts.json'));
const ANON = fs.readFileSync(process.env.HOME + '/p91adm-backend/anon.key', 'utf8').trim();
const cred = (k) => accounts.users.find((u) => u.email === `p91adm.${k}@example.test`);
const S = (c) => `a0000000-0000-4000-8000-00000000000${c}`;
const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` [${detail}]` : ''}`);
const sql = (q) => execFileSync('docker', ['exec', 'adm-db', 'psql', '-X', '-qAt', '-U', 'postgres', '-c', q], { encoding: 'utf8' }).trim();
const roomId = (n) => Number(sql(`select id from public.rooms where room_number = '${n}'`));
const STUDENT_A = cred('learner').id, STUDENT_B = cred('student.b').id;
const SAVED = 'L&D 04 A', NEW_ROOM = 'A-LOCAL-1';
const NEVER = ['00', '0101', 'QA-LIB-1', 'Q-101', '101', 'ARCH-1', 'DEL-1', 'EMPTY-1', 'LIB-77', 'QA-OWN-A'];
// Server rule (the function under review) per school; null = Super Admin "All schools".
const serverList = (school) => sql(`select string_agg(room_number, ',' order by room_number) from public.rooms r where public.class_assignment_room_ineligibility(r.id, ${school ? `'${school}'` : 'null'}) is null`).split(',').sort();
const SAVED_DIGEST = `select count(*)||' '||md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from public.student_room_assignments t where t.room_id <> ${roomId(NEW_ROOM)}`;
const count = (student, room) => sql(`select count(*) from public.student_room_assignments where student_id = '${student}' and room_id = ${roomId(room)}`);

const d0 = sql(SAVED_DIGEST);
check('DB baseline: saved synthetic assignment present (learner A, L&D 04 A), nothing for A-LOCAL-1 yet', count(STUDENT_A, SAVED) === '1' && count(STUDENT_A, NEW_ROOM) === '0', `saved=${d0.split(' ')[0]}`);

// ---------- 1. direct API (picker bypass) ----------
async function token(k) {
  const u = cred(k);
  const r = await fetch(`${GW}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON }, body: JSON.stringify({ email: u.email, password: u.password }) });
  return (await r.json()).access_token;
}
async function api(tok, method, path, body) {
  const r = await fetch(`${GW}/rest/v1/${path}`, { method, headers: { authorization: `Bearer ${tok}`, apikey: ANON, 'content-type': 'application/json', prefer: 'return=representation' }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, msg: (json && json.message) || '' };
}
// Refusals must come from the assignment guards (not RLS/404 noise).
const GUARD = /Archived rooms cannot receive new assignments|ASSIGNMENT_ROOM_INELIGIBLE|ROOM_NOT_VISIBLE|ASSIGNMENT_CROSS_SCHOOL|ASSIGNMENT_SCHOOL_MISMATCH/;
const refused = (res, code) => res.status >= 400 && (code ? String(res.msg).includes(code) : GUARD.test(String(res.msg)));
const ta = await token('admin.a'), ts = await token('superadmin'), tl = await token('learner');
const asg = (actor, student, room, school) => ({ student_id: student, room_id: roomId(room), assigned_by: actor, school_id: school, status: 'assigned' });
const totalBefore = sql('select count(*) from public.student_room_assignments');
for (const room of [...NEVER, 'R-PRIM', 'B-PRIV']) {
  const a = await api(ta, 'POST', 'student_room_assignments', asg(cred('admin.a').id, STUDENT_A, room, S('a')));
  check(`API school admin A direct insert ${room} refused`, refused(a), `${a.status} ${String(a.msg).split(':')[0]} ${a.json?.detail ?? ''}`);
  const s = await api(ts, 'POST', 'student_room_assignments', asg(cred('superadmin').id, STUDENT_A, room, S('a')));
  check(`API Super Admin direct insert ${room} (learner A) refused`, refused(s), `${s.status} ${String(s.msg).split(':')[0]} ${s.json?.detail ?? ''}`);
}
const xa = await api(ta, 'POST', 'student_room_assignments', asg(cred('admin.a').id, STUDENT_B, '204', S('b')));
check('API school admin A cross-school learner refused', refused(xa, 'ASSIGNMENT_CROSS_SCHOOL'), `${xa.status}`);
const xs = await api(ts, 'POST', 'student_room_assignments', asg(cred('superadmin').id, STUDENT_A, '204', S('b')));
check('API Super Admin learner A with school_id B refused', refused(xs, 'ASSIGNMENT_SCHOOL_MISMATCH'), `${xs.status}`);
const sb = await api(ts, 'POST', 'student_room_assignments', { ...asg(cred('superadmin').id, STUDENT_A, '101', S('a')), is_sandbox: true });
check('API Super Admin sandbox insert of Library 101 refused', refused(sb, 'ASSIGNMENT_ROOM_INELIGIBLE'), `${sb.status}`);
const re = await api(ta, 'PATCH', `student_room_assignments?student_id=eq.${STUDENT_A}&room_id=eq.${roomId(SAVED)}`, { room_id: roomId('0101') });
check('API school admin A re-point saved assignment to 0101 refused', refused(re, 'ASSIGNMENT_ROOM_INELIGIBLE'), `${re.status}`);
const la = await api(tl, 'POST', 'rpc/list_class_assignable_rooms', { p_school_id: null });
check('API learner cannot list assignable rooms', refused(la, 'CLASS_ASSIGNMENT_FORBIDDEN'), `${la.status}`);
const lx = await api(ta, 'POST', 'rpc/list_class_assignable_rooms', { p_school_id: S('b') });
check('API school admin A cannot list school B rooms', refused(lx, 'CLASS_ASSIGNMENT_SCHOOL_FORBIDDEN'), `${lx.status}`);
const lo = await api(ta, 'POST', 'rpc/list_class_assignable_rooms', { p_school_id: null });
check('API school admin A list = 62 rooms', Array.isArray(lo.json) && lo.json.length === 62, `${Array.isArray(lo.json) ? lo.json.length : lo.status}`);
check('API: refused attempts wrote nothing', sql('select count(*) from public.student_room_assignments') === totalBefore);

// ---------- 2. browser ----------
const args = ['--no-sandbox', ...(process.env.HOST_MAP ? [`--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ${process.env.HOST_MAP}`] : [])];
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args });
const restErrors = [];
async function flow(name, user, fn, app = APP) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' });
  const page = await ctx.newPage();
  page.on('response', async (r) => {
    if (!/\/rest\/v1\//.test(r.url()) || r.status() < 400) return;
    let code = ''; try { const j = JSON.parse(await r.text()); code = `${j.code ?? ''} ${String(j.message ?? '').slice(0, 60)}`; } catch { /* no body */ }
    restErrors.push(`${name} ${r.status()} ${new URL(r.url()).pathname.split('/').pop()} ${code}`);
  });
  try {
    await page.goto(app + '/login');
    await page.waitForSelector('input[type=email]', { timeout: 30000 });
    await page.fill('input[type=email]', cred(user).email);
    await page.fill('input[type=password]', cred(user).password);
    await page.click('button[type=submit]');
    await page.waitForURL((x) => !/\/login/.test(x.pathname), { timeout: 30000 });
    return await fn(page, app);
  } catch (e) {
    check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 160));
  } finally {
    await ctx.close();
  }
}
const openPicker = async (page) => {
  await page.getByRole('button', { name: /Assign Cases/ }).click({ timeout: 30000 });
  await page.getByRole('heading', { name: 'Assign Case' }).waitFor();
  await page.waitForFunction(() => !document.body.innerText.includes('Loading eligible cases'), null, { timeout: 30000 });
  await page.waitForTimeout(500);
  return (await page.getByRole('button', { name: /^Room / }).evaluateAll((els) => els.map((e) => (e.querySelector('.font-medium')?.textContent ?? '').replace(/^Room /, '')))).sort();
};
const goAssignments = async (page, app) => { await page.goto(app + '/admin/assignments'); await page.getByRole('button', { name: /Assign Cases/ }).waitFor({ timeout: 30000 }); };
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const pickerCheck = (label, got, school, expectCount, mustHave, mustNot) => {
  const exp = serverList(school);
  check(`UI ${label}: picker == server rule (exact list)`, same(got, exp), `got=${got.length} expected=${exp.length}`);
  check(`UI ${label}: ${expectCount} rooms, incl. ${mustHave.join('/')}; none of 00/0101/QA/101/no-chart/deleted/archived`,
    got.length === expectCount && mustHave.every((x) => got.includes(x)) && [...NEVER, ...mustNot].every((x) => !got.includes(x)));
};

await flow('admin A picker', 'admin.a', async (page, app) => {
  await goAssignments(page, app);
  pickerCheck('school admin A', await openPicker(page), S('a'), 62, ['A-LOCAL-1', 'R-LIST', '204', 'L&D 04 A', 'L&D 04 C'], ['R-PRIM', 'B-PRIV']);
});
await flow('admin B picker', 'admin.b', async (page, app) => {
  await goAssignments(page, app);
  pickerCheck('school admin B', await openPicker(page), S('b'), 61, ['B-PRIV', '204'], ['A-LOCAL-1', 'R-LIST', 'R-PRIM']);
});
for (const [label, school, n, have, not] of [
  ['school A', S('a'), 62, ['A-LOCAL-1', 'R-LIST'], ['R-PRIM', 'B-PRIV']],
  ['school B', S('b'), 61, ['B-PRIV'], ['A-LOCAL-1', 'R-LIST', 'R-PRIM']],
  ['Content Library', S('c'), 60, ['204'], ['A-LOCAL-1', 'R-LIST', 'R-PRIM', 'B-PRIV']],
  ['New School', S('d'), 60, ['204'], ['A-LOCAL-1', 'R-LIST', 'R-PRIM', 'B-PRIV']],
  ['QA Campus', S('e'), 60, ['204'], ['A-LOCAL-1', 'R-LIST', 'R-PRIM', 'B-PRIV']],
  ['Restricted Partner', S('f'), 62, ['R-LIST', 'R-PRIM'], ['A-LOCAL-1', 'B-PRIV']],
  ['All schools', null, 64, ['A-LOCAL-1', 'R-LIST', 'R-PRIM', 'B-PRIV'], []],
]) {
  await flow(`super ${label}`, 'superadmin', async (page, app) => {
    await goAssignments(page, app);
    const sel = page.locator('select').filter({ has: page.locator('option', { hasText: 'All schools' }) }).first();
    await sel.selectOption(school ?? 'all');
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: /Assign Cases/ }).waitFor({ timeout: 30000 });
    pickerCheck(`Super Admin ${label}`, await openPicker(page), school, n, have, not);
  });
}

// Valid own-school assignment through the UI: exactly once.
await flow('admin A assign', 'admin.a', async (page, app) => {
  await goAssignments(page, app);
  await openPicker(page);
  await page.getByRole('button', { name: /Learner \(synthetic\)/ }).click();
  await page.getByRole('button', { name: new RegExp(`^Room ${NEW_ROOM}`) }).click();
  const start = new Date(Date.now() + 3 * 60000), end = new Date(start.getTime() + 60 * 60000);
  const fmt = (d) => d.toISOString().slice(0, 16);
  const tz = page.locator('select').filter({ has: page.locator('option[value="UTC"]') });
  if (await tz.count()) await tz.first().selectOption('UTC');
  const inputs = page.locator('input[type=datetime-local]');
  await inputs.nth(0).fill(fmt(start));
  await inputs.nth(1).fill(fmt(end));
  await page.getByRole('button', { name: /^Create 1 assignment$/ }).click();
  for (let i = 0; i < 60 && count(STUDENT_A, NEW_ROOM) === '0'; i++) await page.waitForTimeout(500);
  await page.waitForTimeout(3000);
  check('UI school admin A: valid assignment (learner A, A-LOCAL-1) created exactly ONCE', count(STUDENT_A, NEW_ROOM) === '1', `rows=${count(STUDENT_A, NEW_ROOM)}`);
  check('UI school admin A: row school = learner/admin school', sql(`select school_id from public.student_room_assignments where student_id = '${STUDENT_A}' and room_id = ${roomId(NEW_ROOM)}`) === S('a'));
});
// Preview-only QA step: bring the new row's random effective slot to "now" so the learner list shows it.
sql(`update public.student_room_assignments set effective_date = now() - interval '1 minute' where student_id = '${STUDENT_A}' and room_id = ${roomId(NEW_ROOM)}`);

check('DB: saved assignment(s) unchanged after API refusals + admin flows (digest, excluding the one new row)', sql(SAVED_DIGEST) === d0, `rows=${d0.split(' ')[0]}`);
const casesText = async (page, app) => { await page.goto(app + '/cases'); await page.waitForTimeout(4000); return page.locator('body').innerText(); };
const occurrences = (text, s) => text.split(s).length - 1;
await flow('learner A', 'learner', async (page, app) => {
  const t = await casesText(page, app);
  check('UI learner A: A-LOCAL-1 appears exactly once', occurrences(t, NEW_ROOM) === 1, `count=${occurrences(t, NEW_ROOM)}`);
  check('UI learner A: saved L&D 04 A still listed once', occurrences(t, SAVED) === 1, `count=${occurrences(t, SAVED)}`);
  // Normal learner launch of the saved (existing) assignment.
  const id = sql(`select id from public.student_room_assignments where student_id = '${STUDENT_A}' and room_id = ${roomId(SAVED)}`);
  await page.goto(`${app}/assignment/${id}`);
  await page.waitForTimeout(5000);
  const body = await page.locator('body').innerText();
  check('UI learner A: launch of saved assignment opens its case (no ineligibility refusal)', body.includes(SAVED) && !body.includes('ASSIGNMENT_ROOM_INELIGIBLE'), `path=${new URL(page.url()).pathname.split('/')[1]}`);
});
await flow('learner B', 'student.b', async (page, app) => {
  const t = await casesText(page, app);
  check('UI learner B: A-LOCAL-1 does not appear', occurrences(t, NEW_ROOM) === 0, `count=${occurrences(t, NEW_ROOM)}`);
});
// Library page (own gate/RPCs): same text on the previous draft and this build (same backend).
const libraryText = async (page, app) => { await page.goto(app + '/learning-library'); await page.waitForTimeout(5000); return (await page.locator('main').first().innerText().catch(() => page.locator('body').innerText())).replace(/\s+/g, ' ').slice(0, 2000); };
const libNew = await flow('learner A library (new)', 'learner', libraryText);
if (OLD_APP) {
  const libOld = await flow('learner A library (previous draft)', 'learner', libraryText, OLD_APP);
  check('UI learner A: Learning Library page identical to the previous draft (gate path unchanged)', Boolean(libNew) && libNew === libOld, `len=${libNew?.length}`);
}
await browser.close();

check('DB: after learner launch the saved row still exists once (status assigned/in_progress)', ['assigned', 'in_progress'].includes(sql(`select string_agg(status, ',') from public.student_room_assignments where student_id = '${STUDENT_A}' and room_id = ${roomId(SAVED)}`)));
check('DB: no duplicate (student, room) assignments', sql('select count(*) from (select student_id, room_id from public.student_room_assignments group by 1, 2 having count(*) > 1) d') === '0');
const fixtureGap = (e) => /\b(42703|42P01|PGRST205|PGRST200|PGRST202)\b/.test(e);
console.log('REST errors seen: ' + (restErrors.join(' ; ') || 'none'));
const unexpected = restErrors.filter((e) => !/(get_learning_library|get_walkthrough|record_walkthrough|start_learning)/.test(e) && !fixtureGap(e));
check('UI: no unexpected REST 4xx/5xx', unexpected.length === 0, unexpected.slice(0, 3).join('; '));
console.log(results.join('\n'));
console.log(`${results.filter((r) => r.startsWith('PASS')).length}/${results.length} PASS`);
