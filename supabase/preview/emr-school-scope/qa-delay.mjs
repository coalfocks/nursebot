// Headless-Chrome DELAYED-READ QA of the ISOLATED p95emr preview (stale chart selection). Synthetic data only.
// Usage: node qa-delay.mjs <app-url> <label>. Delays chosen reads via Playwright request interception and switches
// cases with in-app (pushState/popstate) navigation so the earlier read is still in flight when the next case opens.
// Prints PASS/FAIL/INFO lines only; never prints credentials. Reads accounts from ~/p95emr-backend (mode 600).
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP, LABEL = 'delay'] = process.argv.slice(2);
const BASE = new URL(APP).pathname.replace(/\/$/, '');
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p95emr-backend/accounts.json'));
const cred = (k) => accounts.users.find((u) => u.email === `p95emr.${k}@example.test`);
const ASG = { a1: '95e00000-0000-4000-8000-0000000000a1', b1: '95e00000-0000-4000-8000-0000000000b1', b2: '95e00000-0000-4000-8000-0000000000b2' };
const B_MARKER = 'ddb16258-8248-419f-83bd-3f295b594ccd';
const CASE = {
  b1: `assignmentId=${ASG.b1}&roomId=54`, // learner B, shared teaching chart room 202 (Chart T-202)
  b2: `assignmentId=${ASG.b2}&roomId=208&patientId=${B_MARKER}`, // learner B, school B private marker chart
  a1: `assignmentId=${ASG.a1}&roomId=53`, // learner A (school A): denied for admin B
};
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const out = [];
const log = (s) => { out.push(s); console.log(s); };
const check = (name, ok, detail = '') => log(`${ok ? 'PASS' : 'FAIL'} [${LABEL}] ${name}${detail ? ` (${detail})` : ''}`);
const info = (name, detail) => log(`INFO [${LABEL}] ${name}: ${detail}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function login(page, user) {
  await page.goto(APP + '/login');
  await page.waitForSelector('input[type=email]', { timeout: 30000 });
  const u = cred(user);
  await page.fill('input[type=email]', u.email);
  await page.fill('input[type=password]', u.password);
  await page.click('button[type=submit]');
  await page.waitForURL((x) => !/\/login/.test(x.pathname), { timeout: 30000 });
}
async function withContext(name, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  try { await fn(page); } catch (e) { check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 160)); } finally { await ctx.close(); }
}
/** Delay (or fail) assignment-context reads for one assignment id; `times` = how many matching requests. */
async function delayAssignment(page, asgId, ms, { times = 1, abort = false } = {}) {
  let left = times;
  await page.route((u) => u.pathname.endsWith('/rest/v1/student_room_assignments') && u.search.includes(asgId), async (route) => {
    if (left <= 0) return route.continue();
    left -= 1;
    await sleep(ms);
    return abort ? route.abort('failed').catch(() => {}) : route.continue().catch(() => {});
  });
}
const spaGo = (page, query) => page.evaluate((url) => { history.pushState({}, '', url); dispatchEvent(new PopStateEvent('popstate')); }, `${BASE}/emr?${query}`);
const state = (page) => page.evaluate(() => ({
  header: (document.querySelector('[data-testid=emr-patient-header]')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 50),
  msg: (document.querySelector('[data-testid=emr-open-message]')?.textContent ?? '').slice(0, 70),
  list: Array.from(document.querySelectorAll('[data-testid=emr-patient-item] p')).map((p) => (p.textContent ?? '').trim()).filter(Boolean).slice(0, 6),
}));
/** Sample the page for `ms`; returns every distinct header seen and the final state. */
async function watch(page, ms) {
  const headers = new Set(); const msgs = new Set(); const t0 = Date.now(); let last;
  while (Date.now() - t0 < ms) { last = await state(page); if (last.header) headers.add(last.header); if (last.msg) msgs.add(last.msg); await sleep(100); }
  return { headers: [...headers], msgs: [...msgs], final: last };
}
const isMarker = (h) => /B Private Room/.test(h);
const isT202 = (h) => /T-202/.test(h);

await withContext('A-late success / B-early', async (page) => {
  await login(page, 'admin.b');
  await page.goto(`${APP}/emr`); await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
  await delayAssignment(page, ASG.b1, 4000);
  await spaGo(page, CASE.b1); await sleep(300);
  await spaGo(page, CASE.b2);
  const w = await watch(page, 7000);
  check('A-late success (grading b1 delayed 4s) after B (b2) opened: B stays selected', isMarker(w.final.header) && !w.final.msg && !w.headers.some(isT202), `final="${w.final.header}" msg="${w.final.msg}" headers seen=${w.headers.join(' | ')}`);
});
await withContext('A-late denial / B-early', async (page) => {
  await login(page, 'admin.b');
  await page.goto(`${APP}/emr`); await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
  await delayAssignment(page, ASG.a1, 4000);
  await spaGo(page, CASE.a1); await sleep(300);
  await spaGo(page, CASE.b2);
  const w = await watch(page, 7000);
  check('A-late denial (school A assignment delayed 4s) after B opened: B stays, no denial shown', isMarker(w.final.header) && !w.final.msg, `final="${w.final.header}" msg="${w.final.msg}" msgs seen=${w.msgs.join(' | ') || 'none'}`);
});
await withContext('A-late error / B-early', async (page) => {
  await login(page, 'admin.b');
  await page.goto(`${APP}/emr`); await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
  await delayAssignment(page, ASG.b1, 4000, { abort: true });
  await spaGo(page, CASE.b1); await sleep(300);
  await spaGo(page, CASE.b2);
  const w = await watch(page, 7000);
  check('A-late network error (b1 aborted after 4s) after B opened: B stays selected', isMarker(w.final.header) && !w.final.msg, `final="${w.final.header}" msg="${w.final.msg}"`);
});
await withContext('rapid A->B->A', async (page) => {
  await login(page, 'admin.b');
  await page.goto(`${APP}/emr`); await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
  await delayAssignment(page, ASG.b1, 5000, { times: 1 });
  await delayAssignment(page, ASG.b2, 2500, { times: 1 });
  await spaGo(page, CASE.b1); await sleep(200);
  await spaGo(page, CASE.b2); await sleep(200);
  await spaGo(page, CASE.b1);
  const w = await watch(page, 8000);
  check('rapid A->B->A (first A 5s, B 2.5s late): final chart is A (T-202), late B never shown after', isT202(w.final.header) && !w.final.msg, `final="${w.final.header}" headers seen=${w.headers.join(' | ')}`);
});
await withContext('previous chart hidden while next loads', async (page) => {
  await login(page, 'admin.b');
  await page.goto(`${APP}/emr?${CASE.b1}`);
  await page.waitForSelector('[data-testid=emr-patient-header]', { timeout: 20000 });
  await delayAssignment(page, ASG.b2, 3000);
  await spaGo(page, CASE.b2); await sleep(800);
  const mid = await state(page);
  await sleep(4000);
  const end = await state(page);
  check('switching grading case: old chart (T-202) not visible while B loads, then B opens', !isT202(mid.header) && isMarker(end.header), `during="${mid.header || '(none)'}" after="${end.header}"`);
});
await withContext('tab change inside chart', async (page) => {
  await login(page, 'admin.b');
  await page.goto(`${APP}/emr?${CASE.b2}`);
  await page.waitForSelector('[data-testid=emr-patient-header]', { timeout: 20000 });
  await sleep(1500);
  let reads = 0;
  // Excludes the Orders/Labs room-context read (select=scenario_baseline): per-tab, not a link-scope reload; reachable in the
  // preview since orders-preview.sql added the rooms prompt-context columns (before, the rooms read failed first).
  page.on('request', (r) => { const u = new URL(r.url()); if (/\/rest\/v1\/(student_room_assignments|patients|rpc\/admin_list_school_patients)/.test(u.pathname) && u.searchParams.get('select') !== 'scenario_baseline') reads += 1; });
  for (const tab of ['Orders', 'Labs', 'Overview']) { await page.getByRole('tab', { name: new RegExp(tab) }).first().click(); await sleep(500); }
  const s = await state(page);
  check('tab changes keep the chart open without reloading the link scope', isMarker(s.header) && !s.msg && reads === 0, `header="${s.header}" scope/list reads=${reads}`);
});
await withContext('conflicting links', async (page) => {
  await login(page, 'admin.b');
  for (const [label, q] of [['duplicate roomId', 'roomId=208&roomId=54'], ['duplicate patientId', `patientId=${B_MARKER}&patientId=00000000-0000-4000-8000-000000000000`], ['roomId with junk', 'roomId=208abc']]) {
    await page.goto(`${APP}/emr?${q}`); await page.waitForSelector('.patient-sidebar', { timeout: 20000 }); await sleep(2500);
    const s = await state(page);
    check(`admin B conflicting link (${label}) rejected, no chart opened`, !s.header && /not available/.test(s.msg), `header="${s.header}" msg="${s.msg}"`);
  }
  await page.goto(`${APP}/emr?roomId=208&patientId=${B_MARKER}`); await page.waitForSelector('[data-testid=emr-patient-header]', { timeout: 20000 }).catch(() => {});
  const ok = await state(page);
  check('admin B agreeing roomId+patientId link still opens', isMarker(ok.header), `header="${ok.header}"`);
});
await withContext('Super -> admin A with delayed list read', async (page) => {
  await login(page, 'superadmin');
  let delayed = 0;
  await page.route((u) => u.pathname.endsWith('/rest/v1/patients') && !/id=(eq|in)\./.test(decodeURIComponent(u.search)), async (route) => { delayed += 1; await sleep(5000); return route.continue().catch(() => {}); });
  await page.goto(`${APP}/ehr`); await page.waitForSelector('.patient-sidebar', { timeout: 20000 }); await sleep(500);
  await page.click('[title="Sign out"]');
  await page.waitForURL((x) => /\/login/.test(x.pathname) || x.pathname.replace(/\/$/, '') === BASE, { timeout: 20000 });
  await login(page, 'admin.a');
  await page.goto(`${APP}/ehr`); await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
  const seen = new Set(); const t0 = Date.now();
  while (Date.now() - t0 < 8000) { for (const n of (await state(page)).list) seen.add(n); await sleep(150); }
  const n = await page.locator('[data-testid=emr-patient-item]').count();
  const bOnly = [...seen].filter((x) => /^(B Private Room|Patient B)/.test(x));
  check('Super (list read delayed 5s) -> sign out -> admin A: no school-B-only charts, A count 65', bOnly.length === 0 && n === 65, `delayed list reads=${delayed} final=${n} B-only seen=${bOnly.length}`);
});
await browser.close();
fs.writeFileSync(`${process.env.HOME}/clawd/backups/emr-school-scope-20261215/qa-delay-${LABEL}.txt`, out.join('\n') + '\n', { mode: 0o600 });
