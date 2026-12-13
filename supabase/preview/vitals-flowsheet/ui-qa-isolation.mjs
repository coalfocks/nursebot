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

// ---- 5. Super Admin Overview > Edit vitals: late save / late reload for chart A never lands on chart B
const ov = await login('superadmin');
const op = ov.page;
const spo2 = async () => ((await op.getByTestId('overview-vitals-spo2').textContent()) ?? '').trim();
const waitSpo2 = async (want, label) => {
  for (let i = 0; i < 60; i += 1) {
    if ((await spo2().catch(() => '')) === want) return want;
    await op.waitForTimeout(250);
  }
  throw new Error(`timed out waiting for ${label}: ${await spo2().catch(() => '?')}`);
};
const ovEditor = () => op.getByRole('dialog', { name: 'Edit vitals' });
const ovSnapshot = async () => sha(JSON.stringify(await op.locator('[data-testid^="overview-vitals-"]').evaluateAll((els) => els.map((e) => `${e.dataset.testid}=${e.textContent.trim()}`))));
await openEmr(op, 'roomId=3201');
await waitSpo2('95%', 'chart B (room Y) overview');
await switchChart(op, 'roomId=3102');
await op.getByTestId('overview-vitals-spo2').waitFor();
await op.waitForTimeout(1500);
const xBefore = await spo2();
// 5a. delayed SAVE
let releaseOv;
const heldOv = new Promise((r) => { releaseOv = r; });
let ovSaveStatus = null;
await op.route('**/rpc/emr_vitals_flowsheet_*', async (route) => {
  if (!/emr_vitals_flowsheet_(correct|add)/.test(route.request().url())) return route.continue();
  await heldOv;
  const response = await route.fetch().catch(() => null);
  ovSaveStatus = response?.status() ?? 'aborted';
  if (response) await route.fulfill({ response }).catch(() => {});
  else await route.abort().catch(() => {});
});
await op.getByRole('button', { name: 'Edit vitals' }).click();
await ovEditor().getByLabel('O2 Sat').fill('91');
await ovEditor().getByRole('button', { name: 'Save' }).click();
await ovEditor().getByRole('button', { name: 'Cancel' }).click();
check('overview', 'setup: chart A (room X) save sent and held, editor cancelled', (await ovEditor().count()) === 0, `A before=${xBefore}`);
await switchChart(op, 'roomId=3201');
await waitSpo2('95%', 'chart B overview');
await op.getByRole('button', { name: 'Edit vitals' }).click();
await ovEditor().getByLabel('Heart Rate').fill('77');
const bBefore = await ovSnapshot();
releaseOv();
for (let i = 0; i < 40 && ovSaveStatus === null; i += 1) await op.waitForTimeout(250);
await op.waitForTimeout(1500);
check('overview', 'delayed chart-A save completed (or was aborted by the switch)', ovSaveStatus === 200 || ovSaveStatus === 'aborted', String(ovSaveStatus));
check('overview', 'chart B still shows 95% after the late chart-A save', (await spo2()) === '95%' && (await ovSnapshot()) === bBefore, await spo2());
check('overview', "chart B's editor stays open with B's values and draft (O2 95, HR 77)", (await ovEditor().count()) === 1 && (await ovEditor().getByLabel('O2 Sat').inputValue()) === '95' && (await ovEditor().getByLabel('Heart Rate').inputValue()) === '77');
check('overview', 'no saved notice from chart A on chart B', (await op.getByTestId('overview-vitals-notice').count()) === 0);
await shot(op, 'iso-5a-overview-late-save');
await ovEditor().getByRole('button', { name: 'Cancel' }).click();
await op.unroute('**/rpc/emr_vitals_flowsheet_*');
if (ovSaveStatus === 200) {
  await switchChart(op, 'roomId=3102');
  await waitSpo2('91%', 'chart A after its late save');
  check('overview', 'the late save landed on chart A only (A shows 91%)', (await spo2()) === '91%');
}
// 5b. delayed RELOAD (the read after a successful save)
await switchChart(op, 'roomId=3102');
await op.getByTestId('overview-vitals-spo2').waitFor();
await op.waitForTimeout(1000);
let armed = false;
let heldReads = 0;
await op.route('**/rest/v1/vital_signs?*', async (route) => {
  if (armed && route.request().method() === 'GET' && heldReads === 0) {
    heldReads += 1;
    await new Promise((r) => setTimeout(r, 4000)); // chart A's post-save reload is slow
  }
  await route.continue().catch(() => {});
});
await op.getByRole('button', { name: 'Edit vitals' }).click();
await ovEditor().getByLabel('O2 Sat').fill('92');
armed = true;
await ovEditor().getByRole('button', { name: 'Save' }).click();
for (let i = 0; i < 40 && heldReads === 0; i += 1) await op.waitForTimeout(100);
await ovEditor().getByRole('button', { name: 'Cancel' }).click();
await switchChart(op, 'roomId=3201');
await waitSpo2('95%', 'chart B overview (reload case)');
await op.getByRole('button', { name: 'Edit vitals' }).click();
await ovEditor().getByLabel('Heart Rate').fill('66');
const b2Before = await ovSnapshot();
await op.waitForTimeout(5000); // chart A's slow reload lands now
check('overview', 'slow chart-A reload landing after chart B opened does not replace chart B (95%, hash)', heldReads === 1 && (await spo2()) === '95%' && (await ovSnapshot()) === b2Before, `held=${heldReads} ${await spo2()}`);
check('overview', "chart B's editor/draft unchanged after the late reload (O2 95, HR 66)", (await ovEditor().count()) === 1 && (await ovEditor().getByLabel('O2 Sat').inputValue()) === '95' && (await ovEditor().getByLabel('Heart Rate').inputValue()) === '66');
await shot(op, 'iso-5b-overview-late-reload');
await ovEditor().getByRole('button', { name: 'Cancel' }).click();
await op.unroute('**/rest/v1/vital_signs?*');
// 5c. same chart still applies normally
await switchChart(op, 'roomId=3201');
await waitSpo2('95%', 'chart B overview (same-chart case)');
await op.getByRole('button', { name: 'Edit vitals' }).click();
await ovEditor().getByLabel('O2 Sat').fill('97');
await ovEditor().getByRole('button', { name: 'Save' }).click();
await waitSpo2('97%', 'chart B after its own save');
check('overview', 'same chart: save applies, editor closes, audited correction notice shown', (await ovEditor().count()) === 0 && /Correction saved \(version \d+\)/.test((await op.getByTestId('overview-vitals-notice').textContent()) ?? ''));
await shot(op, 'iso-5c-overview-same-chart');
await ov.ctx.close();

await browser.close();
fs.writeFileSync(path.join(outDir, 'results-isolation.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 1));
const failed = results.filter((r) => !r.pass).length;
console.log(`SUMMARY ${results.length - failed}/${results.length} pass`);
process.exit(failed ? 1 : 0);
