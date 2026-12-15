// Headless-Chrome QA of lab generation idempotency on the ISOLATED p95emr preview (lab source-order work, PR 95).
// Synthetic data only. Usage: node qa-labs.mjs <app-url> <label>. Needs lab-source-order-preview-schema.sql and
// lab-source-order-preview.sql (learner A ACTIVE attempt 16160000-..a1: BMP 11 failed WITH results, BMP 12 failed repeat
// +6h without results, CBC 13 failed without results). Re-runs the fixture first and at the end. Prints PASS/FAIL/INFO only.
// Flows (one browser at a time): Retry labs on both BMPs (repeat panel generated separately, existing panel not
// duplicated); then the CBC with its result lookup made to FAIL by network interception (HTTP 503 PGRST error, network
// abort, never-answering read past the 15 s bound) -> zero lab_results writes; then a normal retry generates once.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP, LABEL = 'labs'] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p95emr-backend/accounts.json'));
const cred = (k) => accounts.users.find((u) => u.email === `p95emr.${k}@example.test`);
const T201 = '200bc59a-63e0-4b65-84d7-9782bcdd92a3'; // Chart T-201, room 53
const T205 = '9d746b37-0283-4dec-8e38-bf82fe9e9fed'; // Chart T-205, room 3
const GRADE = `/emr?assignmentId=95e00000-0000-4000-8000-0000000000a1&roomId=53&patientId=${T201}&tab=orders`; // learner A, COMPLETED
const ACTIVE = '/emr?assignmentId=16160000-0000-4000-8000-0000000000a1&roomId=212&tab=orders'; // learner A, in_progress
const READ_RPCS = /^(admin_list_school_patients|emr_vitals_flowsheet_attempt_rows|get_mar_eligible_case_version|get_.*|list_.*|read_.*)$/; // STABLE/read-only RPCs
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const check = (name, ok, detail = '') => console.log(`${ok ? 'PASS' : 'FAIL'} [${LABEL}] ${name}${detail ? ` (${detail})` : ''}`);
const info = (name, detail) => console.log(`INFO [${LABEL}] ${name}: ${detail}`);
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
async function withUser(user, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  const net = { writes: [], rpcs: [] };
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (['GET', 'HEAD', 'OPTIONS'].includes(r.method())) return;
    const rpc = u.pathname.match(/\/rest\/v1\/rpc\/([^/?]+)/);
    if (rpc) { (READ_RPCS.test(rpc[1]) ? net.rpcs : net.writes).push(`${r.method()} rpc/${rpc[1]}`); return; }
    if (/\/rest\/v1\/|\/functions\/v1\//.test(u.pathname)) net.writes.push(`${r.method()} ${u.pathname.replace(/^.*\/(rest|functions)\/v1\//, '')}`);
  });
  try { await login(page, user); await fn(page, net); } catch (e) { check(`${user}: flow error`, false, String(e?.message ?? e).slice(0, 160)); } finally { await ctx.close(); }
}
const openOrders = async (page, path) => {
  await page.goto(APP + path);
  await page.waitForSelector('[data-testid=emr-patient-header]', { timeout: 30000 });
  const tab = page.getByRole('tab', { name: /orders/i }).first();
  if (await tab.count()) await tab.click();
  await page.getByText('Medical Orders').first().waitFor({ timeout: 15000 });
};

import { execFileSync } from 'node:child_process';
const HERE = new URL('.', import.meta.url).pathname;
const psql = (sql) => execFileSync('docker', ['exec', '-i', 'emr95-db', 'psql', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim();
const fixture = () => psql(fs.readFileSync(HERE + 'lab-source-order-preview.sql'));
const Q = (n) => `95e0b000-0000-4000-8000-0000000000${n}`;
const counts = () => Object.fromEntries(psql(`select right(o.id::text, 2), count(l.id) from medical_orders o left join lab_results l on l.source_order_id = o.id and l.deleted_at is null where o.id in ('${Q('11')}', '${Q('12')}', '${Q('13')}') group by o.id`).split('\n').map((l) => l.split('|')).map(([k, v]) => [k, Number(v)]));
fixture();
const before = counts();
info('lab rows per order before (11 BMP with results / 12 repeat BMP / 13 CBC)', JSON.stringify(before));
const retryButtons = (page, name) => page.locator('tr', { hasText: name }).getByRole('button', { name: 'Retry labs' });
const labWrites = (net) => net.writes.filter((w) => /lab_results|medical_orders|functions\/v1\/lab-results/.test(w));
await withUser('learner', async (page, net) => {
  const lookups = [];
  page.on('request', (r) => { const m = r.url().match(/\/rest\/v1\/lab_results\?.*source_order_id=eq\.([0-9a-f-]+)/); if (m && r.method() === 'GET') lookups.push(m[1].slice(-2)); });
  await openOrders(page, ACTIVE);
  await sleep(4000);
  check('learner ACTIVE attempt: zero writes while viewing (failed orders are not auto-retried)', net.writes.length === 0, net.writes.join(', '));
  // 0) Failed lookup on the BMP that ALREADY has its panel (11, second BMP row): reopening must not try a duplicate.
  {
    const pattern = new RegExp(`/rest/v1/lab_results\\?.*source_order_id=eq\\.${Q('11')}`);
    const dupStatus = [];
    page.on('response', (r) => { if (r.request().method() === 'POST' && /\/rest\/v1\/lab_results/.test(r.url())) dupStatus.push(r.status()); });
    await page.route(pattern, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST000', message: 'injected QA failure' }) }) : route.continue()));
    net.writes.length = 0;
    await retryButtons(page, 'BMP').nth(1).click();
    await sleep(5000);
    const c0 = counts();
    check('BMP 11 (has results) reopened after a failed lookup: zero writes, no duplicate attempt', labWrites(net).length === 0 && c0['11'] === 8, `${labWrites(net).join(', ') || 'no writes'}; POST lab_results statuses=${dupStatus.join(',') || 'none'}; rows11=${c0['11']}`);
    await page.unroute(pattern);
    net.writes.length = 0;
  }
  // 1) Repeat panels: both BMP rows (DOM order = newest first: 12 then 11).
  const bmp = retryButtons(page, 'BMP');
  const nBmp = await bmp.count();
  for (let i = 0; i < nBmp; i += 1) { await retryButtons(page, 'BMP').first().click(); await sleep(5000); }
  const c1 = counts();
  check('repeat BMP (12, +6h): its own panel was generated (8 results tied to order 12)', c1['12'] === 8, JSON.stringify(c1));
  check('first BMP (11): existing panel found by a successful lookup, NOT duplicated (still 8)', c1['11'] === 8, `lookups=${lookups.join(',')}`);
  check('Learner lab generation POSTed lab_results for the active attempt', net.writes.some((w) => w === 'POST lab_results'), labWrites(net).join(', '));
  // 2) Failed result lookups for the CBC order (13): no generation, zero writes.
  for (const [mode, handler] of [
    ['HTTP 503 PGRST error', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'PGRST000', message: 'injected QA failure' }) })],
    ['network abort', (route) => route.abort('failed')],
    ['never-answering read (timeout)', () => {}],
  ]) {
    const pattern = new RegExp(`/rest/v1/lab_results\\?.*source_order_id=eq\\.${Q('13')}`);
    await page.route(pattern, (route) => (route.request().method() === 'GET' ? handler(route) : route.continue()));
    net.writes.length = 0;
    await retryButtons(page, 'CBC with differential').first().click();
    await sleep(mode.includes('timeout') ? 18000 : 4000);
    const shown = await page.getByText(/could not check existing results/i).count();
    const c2 = counts();
    check(`CBC reopen after ${mode}: zero lab_results / order / generator writes, 0 lab rows`, labWrites(net).length === 0 && c2['13'] === 0, `${labWrites(net).join(', ') || 'no writes'}; rows13=${c2['13']}`);
    check(`CBC reopen after ${mode}: retry state shown (message + Retry labs)`, shown > 0 && (await retryButtons(page, 'CBC with differential').count()) > 0, `message=${shown}`);
    await page.unroute(pattern);
  }
  // 3) Normal retry once the read works: exactly one panel for the CBC.
  net.writes.length = 0;
  await retryButtons(page, 'CBC with differential').first().click();
  await sleep(6000);
  const c3 = counts();
  check('CBC retry after the read recovers: exactly one panel (6 results tied to order 13)', c3['13'] === 6, JSON.stringify(c3));
  info('writes during the recovered CBC retry', labWrites(net).join(', '));
});
await browser.close();
fixture();
info('fixture restored; lab rows per order', JSON.stringify(counts()));
