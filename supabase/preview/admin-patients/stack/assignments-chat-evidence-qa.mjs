// Headless-Chrome QA of the ISOLATED p91adm preview: Case Assignments list vs chat-evidence lookup (PR 93 item 14).
// Synthetic data only. One browser flow at a time. Prints PASS/FAIL lines only; never prints credentials.
// Usage: HOST_MAP=<public-ip> node assignments-chat-evidence-qa.mjs <app-url>
// Failures are SIMULATED in the browser (request interception); the preview DB is only read (digest before/after).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p91adm-backend/accounts.json'));
const cred = (k) => accounts.users.find((u) => u.email === `p91adm.${k}@example.test`);
const SHARED = 'L&D 04 A';
const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` [${detail}]` : ''}`);
const sql = (q) => execFileSync('docker', ['exec', 'adm-db', 'psql', '-X', '-qAt', '-U', 'postgres', '-c', q], { encoding: 'utf8' }).trim();
// Original fixture columns only: the preview extension adds nullable/defaulted columns, which must not count as a change.
const DIGEST = "select count(*)||' '||md5(coalesce(string_agg(row(id, student_id, room_id, assigned_by, status, effective_date, window_start, window_end, school_id, learner_program, is_sandbox, updated_at, created_at, completed_at, feedback_status, scenario_baseline)::text, '|' order by id), '')) from public.student_room_assignments";
const DUPES = 'select count(*) from (select student_id, room_id from public.student_room_assignments group by 1, 2 having count(*) > 1) d';
const d0 = sql(DIGEST);
check('DB baseline: one saved synthetic assignment, no duplicates', d0.startsWith('1 ') && sql(DUPES) === '0', `rows=${d0.split(' ')[0]}`);

const args = ['--no-sandbox', ...(process.env.HOST_MAP ? [`--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ${process.env.HOST_MAP}`] : [])];
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args });
const writes = [];
// Read-only RPCs (POST by PostgREST convention) used by screens the reopen step passes through.
const READ_RPCS = ['admin_list_school_patients'];
const restErrors = [];
const simulated = new Set();
const isListQuery = (url) => /\/rest\/v1\/student_room_assignments\?/.test(url) && decodeURIComponent(url).includes('student:');

async function flow(name, user, fn, setup) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 }, timezoneId: 'UTC', locale: 'en-US' });
  const page = await ctx.newPage();
  page.on('request', (r) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method()) && /\/rest\/v1\//.test(r.url()) && !READ_RPCS.some((f) => r.url().includes(`/rest/v1/rpc/${f}`))) writes.push(`${name} ${r.method()} ${new URL(r.url()).pathname}`);
  });
  page.on('response', (r) => {
    if (/\/rest\/v1\//.test(r.url()) && r.status() >= 400 && !simulated.has(r.url())) {
      restErrors.push(`${name} ${r.status()} ${new URL(r.url()).pathname}`);
      if (process.env.QA_DEBUG) r.text().then((b) => console.error('DEBUG', r.request().method(), decodeURIComponent(new URL(r.url()).search).slice(0, 200), b.slice(0, 200))).catch(() => {});
    }
  });
  try {
    if (setup) await setup(ctx);
    await login(page, user);
    await fn(page, ctx);
  } catch (e) {
    check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 160));
  } finally {
    await ctx.close();
  }
}
async function login(page, user) {
  await page.goto(APP + '/login');
  await page.waitForSelector('input[type=email]', { timeout: 30000 });
  const u = cred(user);
  await page.fill('input[type=email]', u.email);
  await page.fill('input[type=password]', u.password);
  await page.click('button[type=submit]');
  await page.waitForURL((x) => !/\/login/.test(x.pathname), { timeout: 30000 });
}
// Waits until the Assignments view settled (table or closed error), then a little for the secondary chat lookup.
async function settle(page) {
  await page.waitForFunction(() => document.body.innerText.includes('Case Assignments could not be loaded')
    || (document.querySelector('table tbody') && !document.body.innerText.includes('Checking chat evidence')), null, { timeout: 30000 });
  await page.waitForTimeout(1200);
}
async function state(page) {
  const text = await page.locator('body').innerText();
  const rows = await page.locator('table tbody tr').filter({ hasText: SHARED }).count();
  return {
    error: text.includes('Case Assignments could not be loaded'),
    rows,
    tableRows: await page.locator('table tbody tr').count(),
    unavailable: text.includes('Chat evidence unavailable'),
    retry: await page.getByRole('button', { name: 'Retry chat evidence' }).count(),
    noChat: text.includes('No persisted chat evidence'),
  };
}
const openAssignments = async (page) => { await page.goto(APP + '/admin/assignments'); await settle(page); return state(page); };
// Reopen inside the SPA (no reload): leave via the sidebar and come back via the sidebar.
async function reopen(page) {
  await page.locator('a[href$="/admin/patients"]').first().click();
  await page.waitForURL((x) => /\/admin\/patients/.test(x.pathname), { timeout: 15000 });
  await page.waitForTimeout(800);
  await page.locator('a[href$="/admin/assignments"]').first().click();
  await page.waitForURL((x) => /\/admin\/assignments/.test(x.pathname), { timeout: 15000 });
  await settle(page);
  return state(page);
}
const fmt = (s) => `error=${s.error} rows=${s.rows} unavailable=${s.unavailable} noChat=${s.noChat}`;

// ---------- 1. admin list: open, reopen, reload, fresh login ----------
const expected = { 'admin.a': 1, 'admin.b': 0, superadmin: 1 };
const label = { 'admin.a': 'school admin A', 'admin.b': 'school admin B', superadmin: 'Super Admin' };
for (const user of Object.keys(expected)) {
  const want = expected[user];
  const ok = (s) => !s.error && s.rows === want && !s.unavailable && (want === 0 ? s.tableRows === 0 : s.noChat);
  await flow(`${user} list`, user, async (page) => {
    const s1 = await openAssignments(page);
    check(`UI ${label[user]}: open loads (${want} x ${SHARED}, confirmed-empty chat label)`, ok(s1), fmt(s1));
    const s2 = await reopen(page);
    check(`UI ${label[user]}: reopen loads`, ok(s2), fmt(s2));
    const s3 = await reopen(page);
    check(`UI ${label[user]}: reopen again loads`, ok(s3), fmt(s3));
    await page.reload(); await settle(page);
    const s4 = await state(page);
    check(`UI ${label[user]}: reload loads`, ok(s4), fmt(s4));
  });
  await flow(`${user} fresh`, user, async (page) => {
    const s5 = await openAssignments(page);
    check(`UI ${label[user]}: fresh login loads`, ok(s5), fmt(s5));
    const s6 = await reopen(page);
    check(`UI ${label[user]}: fresh login + reopen loads`, ok(s6), fmt(s6));
  });
}

// ---------- 2. simulated chat-evidence failure (secondary) ----------
for (const user of ['admin.a', 'superadmin']) {
  let blocked = true;
  let listCallsAfterRetry = 0;
  let countListCalls = false;
  await flow(`${user} chat failure`, user, async (page) => {
    const s1 = await openAssignments(page);
    check(`UI ${label[user]}: chat lookup blocked -> assignments still listed`, !s1.error && s1.rows === 1, fmt(s1));
    check(`UI ${label[user]}: chat evidence shows unavailable + Retry, no false "no chat"`, s1.unavailable && s1.retry === 1 && !s1.noChat, fmt(s1));
    blocked = false;
    countListCalls = true;
    await page.getByRole('button', { name: 'Retry chat evidence' }).click();
    await page.waitForFunction(() => !document.body.innerText.includes('Chat evidence unavailable'), null, { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(800);
    const s2 = await state(page);
    check(`UI ${label[user]}: retry after unblocking recovers (confirmed-empty label)`, !s2.error && s2.rows === 1 && !s2.unavailable && s2.retry === 0 && s2.noChat, fmt(s2));
    check(`UI ${label[user]}: retry re-fetched chat evidence only`, listCallsAfterRetry === 0, `listCalls=${listCallsAfterRetry}`);
  }, async (ctx) => {
    await ctx.route('**/rest/v1/chat_messages**', (route) => {
      if (!blocked) return route.continue();
      simulated.add(route.request().url());
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: '42P01', message: 'relation "public.chat_messages" does not exist (simulated)' }) });
    });
    await ctx.route('**/rest/v1/student_room_assignments**', (route) => { if (countListCalls && isListQuery(route.request().url())) listCallsAfterRetry += 1; return route.continue(); });
  });
}

// ---------- 3. simulated PRIMARY assignment failure and SCOPE (rooms visibility) failure: fail closed ----------
for (const user of ['admin.a', 'superadmin']) {
  let failPrimary = true;
  await flow(`${user} primary failure`, user, async (page) => {
    const s1 = await openAssignments(page);
    check(`UI ${label[user]}: primary assignments failure -> closed error, no rows`, s1.error && s1.rows === 0 && s1.tableRows === 0, fmt(s1));
    failPrimary = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await settle(page);
    const s2 = await state(page);
    check(`UI ${label[user]}: Try again after recovery loads the one assignment`, !s2.error && s2.rows === 1, fmt(s2));
  }, async (ctx) => {
    await ctx.route('**/rest/v1/student_room_assignments**', (route) => {
      if (!failPrimary || !isListQuery(route.request().url())) return route.continue();
      simulated.add(route.request().url());
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST000', message: 'simulated primary failure' }) });
    });
  });
}
await flow('admin.a scope failure', 'admin.a', async (page) => {
  const s1 = await openAssignments(page);
  check('UI school admin A: scope/visibility (rooms) failure -> closed error, no rows', s1.error && s1.rows === 0 && s1.tableRows === 0, fmt(s1));
}, async (ctx) => {
  await ctx.route('**/rest/v1/rooms**', (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    simulated.add(route.request().url());
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: '42501', message: 'simulated scope failure' }) });
  });
});

// ---------- 4. learners ----------
const countRoom = async (page) => {
  await page.waitForTimeout(2500);
  const text = await page.locator('main, body').first().innerText();
  return text.split(`Room ${SHARED}`).length - 1;
};
await flow('learner A cases', 'learner', async (page) => {
  await page.goto(APP + '/cases');
  await page.getByText(`Room ${SHARED}`).first().waitFor({ timeout: 30000 }).catch(() => {});
  const c = await countRoom(page);
  check(`UI learner A: ${SHARED} appears exactly once`, c === 1, `count=${c}`);
});
await flow('learner B cases', 'student.b', async (page) => {
  await page.goto(APP + '/cases');
  const c = await countRoom(page);
  check(`UI learner B: ${SHARED} does not appear`, c === 0, `count=${c}`);
});
await browser.close();

check('UI: no writes from any flow', writes.length === 0, writes.slice(0, 3).join(', '));
check('UI: no unexpected REST 4xx/5xx (other fixture gaps)', restErrors.length === 0, [...new Set(restErrors)].slice(0, 4).join(', '));
const d1 = sql(DIGEST);
check('DB: saved assignment unchanged (before/after digest)', d1 === d0, `rows ${d0.split(' ')[0]} -> ${d1.split(' ')[0]}`);
check('DB: no duplicate assignment rows', sql(DUPES) === '0');
console.log(results.join('\n'));
console.log(`${results.filter((r) => r.startsWith('PASS')).length}/${results.length} PASS`);
