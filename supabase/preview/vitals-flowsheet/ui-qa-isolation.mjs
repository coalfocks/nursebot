// ISOLATED p87vit PREVIEW ONLY. Browser QA for flowsheet chart isolation (synthetic data, disposable vit-db).
// Usage: PW_CORE=<playwright-core> node ui-qa-isolation.mjs <accounts.json> <outDir> [baseUrl]   (run reset.sh first)
// Chart switches are in-app (history.pushState + popstate, no page reload), so component state would survive if the
// isolation were broken. Network delays/failures are injected with Playwright routes. Never prints passwords.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const [accountsPath, outDir, baseArg] = process.argv.slice(2);
const BASE = (baseArg ?? 'https://skribert.tail12cdf0.ts.net/p87vit').replace(/\/$/, '');
const MOUNT = new URL(BASE).pathname;
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright-core');
const accounts = JSON.parse(fs.readFileSync(accountsPath, 'utf8')).users;
const acct = (tag) => accounts.find((u) => u.email.includes(tag));
fs.mkdirSync(outDir, { recursive: true });
const results = [];
const check = (group, name, pass, detail = '') => {
  results.push({ group, name, pass: Boolean(pass), detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${group}] ${name}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`);
};
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });

async function login(tag) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(20000);
  const u = acct(tag);
  for (let attempt = 1; ; attempt += 1) {
    try {
      await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
      await page.fill('input[type="email"]', u.email);
      await page.fill('input[type="password"]', u.password);
      await Promise.all([page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000, waitUntil: 'commit' }), page.click('button[type="submit"]')]);
      return { ctx, page };
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}
const openEmr = async (page, query) => {
  await page.goto(`${BASE}/emr?${query}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: /Overview/ }).first().waitFor();
};
const openFlowsheet = async (page) => {
  await page.getByRole('tab', { name: /^Vitals/ }).first().click();
  await page.getByRole('tab', { name: 'Flowsheet View' }).click();
  await page.getByTestId('vitals-flowsheet').waitFor();
};
// In-app navigation: same SPA instance, only the route search params change.
const switchChart = async (page, query) => {
  await page.evaluate(([mount, q]) => {
    window.history.pushState({}, '', `${mount}/emr?${q}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, [MOUNT, query]);
};
const gridCols = (page) => page.getByTestId('flowsheet-time-column').evaluateAll((els) => els.map((e) => e.getAttribute('data-collected-at')));
const gridSnapshot = async (page) => {
  const cols = await gridCols(page);
  const rows = await page.locator('[data-testid^="flowsheet-row-"]').evaluateAll((trs) => trs.map((tr) => [...tr.querySelectorAll('[data-testid="cell-value"]')].map((c) => c.textContent.trim())));
  return { cols, rows, hash: sha(JSON.stringify({ cols, rows })) };
};
const waitCols = async (page, predicate, label) => {
  for (let i = 0; i < 60; i += 1) {
    const cols = await gridCols(page).catch(() => []);
    if (predicate(cols)) return cols;
    await page.waitForTimeout(250);
  }
  throw new Error(`timed out waiting for ${label}`);
};
const isRoomX = (cols) => cols.length >= 3 && cols.some((c) => c.startsWith('2026-12-12T10:00'));
const isRoomY = (cols) => cols.length === 1 && cols[0].startsWith('2026-12-12T07:30');

// ---- 1. Super Admin: Add open on chart A (room X stage B), switch to chart B (room Y) -> dialog gone, B readings
const sa = await login('superadmin');
const p = sa.page;
await openEmr(p, 'roomId=3102');
await openFlowsheet(p);
await waitCols(p, isRoomX, 'room X grid');
await p.getByTestId('flowsheet-add-observation').click();
const dlg = p.getByTestId('add-observation-dialog');
await dlg.getByLabel('Collection time').fill('2026-12-12T11:30:00Z');
await dlg.getByLabel('New Heart rate').fill('123');
check('switch', 'setup: Add dialog open with a draft on chart A (room X)', (await dlg.count()) === 1);
await switchChart(p, 'roomId=3201');
const yCols = await waitCols(p, isRoomY, 'room Y grid');
check('switch', 'after in-app switch to chart B (room Y): Add dialog gone', (await p.getByTestId('add-observation-dialog').count()) === 0);
check('switch', 'chart B shows only its own reading (07:30)', isRoomY(yCols), yCols.join(','));
await shot(p, 'iso-1-switched-to-y');
await switchChart(p, 'roomId=3102');
await waitCols(p, isRoomX, 'room X grid again');
check('switch', 'back on chart A: the old draft is not resurrected', (await p.getByTestId('add-observation-dialog').count()) === 0);
// inline correction editor also closes
const t1 = (await gridCols(p)).find((c) => c.startsWith('2026-12-12T08:00'));
await p.getByRole('button', { name: `Correct Heart rate at ${t1}` }).click();
await p.getByRole('textbox', { name: 'Correct Heart rate' }).fill('131');
await switchChart(p, 'roomId=3201');
await waitCols(p, isRoomY, 'room Y grid');
check('switch', 'inline correction editor closes on chart switch', (await p.getByRole('textbox', { name: 'Correct Heart rate' }).count()) === 0);

// ---- 2. Delayed save from chart A lands after switching to chart B
await switchChart(p, 'roomId=3102');
await waitCols(p, isRoomX, 'room X grid');
let releaseSave;
const held = new Promise((r) => { releaseSave = r; });
let saveStatus = null;
await p.route('**/rpc/emr_vitals_flowsheet_add*', async (route) => {
  await held; // hold the request until chart B is showing, then send it for real
  const response = await route.fetch().catch(() => null);
  saveStatus = response?.status() ?? 'aborted';
  if (response) await route.fulfill({ response }).catch(() => {});
  else await route.abort().catch(() => {});
});
await p.getByTestId('flowsheet-add-observation').click();
await dlg.getByLabel('Collection time').fill('2026-12-12T11:45:00Z');
await dlg.getByLabel('New Heart rate').fill('124');
await dlg.getByRole('button', { name: 'Save new observation' }).click();
await switchChart(p, 'roomId=3201');
await waitCols(p, isRoomY, 'room Y grid');
const yBefore = await gridSnapshot(p);
releaseSave();
for (let i = 0; i < 40 && saveStatus === null; i += 1) await p.waitForTimeout(250);
await p.waitForTimeout(1500); // give any (wrong) late reload time to land
const yAfter = await gridSnapshot(p);
check('late-save', 'delayed chart-A save completed on the server', saveStatus === 200 || saveStatus === 'aborted', String(saveStatus));
check('late-save', 'chart B readings unchanged after the late chart-A save (hash)', yBefore.hash === yAfter.hash && isRoomY(yAfter.cols), `${yBefore.hash} -> ${yAfter.hash} ${yAfter.cols.join(',')}`);
check('late-save', 'no readback/notice from chart A on chart B', (await p.getByTestId('flowsheet-readback').count()) === 0 && (await p.getByTestId('add-observation-dialog').count()) === 0);
await shot(p, 'iso-2-after-late-save');
await p.unroute('**/rpc/emr_vitals_flowsheet_add*');
if (saveStatus === 200) {
  await switchChart(p, 'roomId=3102');
  const xCols = await waitCols(p, (c) => isRoomX(c), 'room X grid');
  check('late-save', 'the late save landed on chart A only (11:45 column in room X)', xCols.some((c) => c.startsWith('2026-12-12T11:45')), xCols.map((c) => c.slice(11, 16)).join(','));
}

// ---- 3. Delayed reload (read) from chart A lands after chart B loaded
await switchChart(p, 'roomId=3102');
await waitCols(p, isRoomX, 'room X grid');
await switchChart(p, 'roomId=3201');
await waitCols(p, isRoomY, 'room Y grid');
let held2 = 0;
await p.route('**/rest/v1/vital_signs?*', async (route) => {
  if (route.request().method() === 'GET' && held2 === 0) {
    held2 += 1;
    await new Promise((r) => setTimeout(r, 3000)); // the first read (chart A) is slow
  }
  await route.continue().catch(() => {});
});
await switchChart(p, 'roomId=3102'); // chart A read starts and is held
await p.waitForTimeout(300);
await switchChart(p, 'roomId=3201'); // chart B read passes immediately
await waitCols(p, isRoomY, 'room Y grid');
const y2Before = await gridSnapshot(p);
await p.waitForTimeout(4000); // chart A's slow read lands now
const y2After = await gridSnapshot(p);
check('late-read', 'slow chart-A read landing after chart B loaded does not replace chart B (hash)', held2 === 1 && y2Before.hash === y2After.hash && isRoomY(y2After.cols), `held=${held2} ${y2Before.hash} -> ${y2After.hash}`);
await p.unroute('**/rest/v1/vital_signs?*');
await shot(p, 'iso-3-after-late-read');
await sa.ctx.close();

// ---- 4. Learner: attempt start time unavailable -> Retry state, no readings; Retry recovers
const learner = await login('testuser.a');
const lp = learner.page;
let failStart = true;
let startCalls = 0;
await lp.route('**/rest/v1/student_room_assignments?*', async (route) => {
  if (route.request().url().includes('select=case_started_at')) {
    startCalls += 1;
    if (failStart) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'injected outage' }) });
  }
  return route.continue();
});
await openEmr(lp, 'assignmentId=a7000000-0000-4000-8000-0000000000a1&roomId=3102');
await lp.getByRole('tab', { name: /^Vitals/ }).first().click();
await lp.getByRole('tab', { name: 'Flowsheet View' }).click();
const banner = lp.getByTestId('flowsheet-start-unavailable');
await banner.waitFor();
check('start-time', 'start time unavailable: clear message shown', /couldn.t load attempt start time/i.test((await banner.textContent()) ?? ''), (await banner.textContent())?.slice(0, 80));
check('start-time', 'no readings rendered while start time is unknown (fail closed)', (await lp.getByTestId('flowsheet-grid').count()) === 0);
await shot(lp, 'iso-4-start-unavailable');
failStart = false;
await banner.getByRole('button', { name: 'Retry' }).click();
const lCols = await waitCols(lp, isRoomX, 'learner grid after retry');
check('start-time', 'Retry recovers: grid loads, banner gone', (await lp.getByTestId('flowsheet-start-unavailable').count()) === 0 && lCols.length >= 3, `${startCalls} start calls; ${lCols.map((c) => c.slice(11, 16)).join(',')}`);
check('start-time', 'after recovery: in-progress attempt shows no post-start rows (no 11:45 column)', !lCols.some((c) => c.startsWith('2026-12-12T11:45')), lCols.map((c) => c.slice(11, 16)).join(','));
await shot(lp, 'iso-4-recovered');
await learner.ctx.close();

await browser.close();
fs.writeFileSync(path.join(outDir, 'results-isolation.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 1));
const failed = results.filter((r) => !r.pass).length;
console.log(`SUMMARY ${results.length - failed}/${results.length} pass`);
process.exit(failed ? 1 : 0);
