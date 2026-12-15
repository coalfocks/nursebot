// Headless-Chrome QA of the EMR Orders tab write rules on the ISOLATED p95emr preview. Synthetic data only.
// Usage: node qa-orders.mjs <app-url> <label> [--writes]   (--writes also runs the Super Admin / learner order placements;
// the rows they create are QA-owned and removed afterwards with cleanup SQL). Prints PASS/FAIL/INFO only; no credentials.
// Network capture: every non-GET request to /rest/v1 (tables AND rpc) and /functions/v1 while each chart is open.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP, LABEL = 'orders', MODE] = process.argv.slice(2);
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
const controls = (page) => page.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('button'));
  const one = (re) => btns.filter((b) => re.test((b.textContent ?? '').trim()));
  const st = (re) => { const b = one(re); return b.length ? (b.every((x) => x.disabled) ? 'disabled' : 'enabled') : 'absent'; };
  return {
    newOrder: st(/^New Order$/), placeIv: st(/^Place IV order$/),
    complete: one(/^Complete$/).length, dc: one(/^D\/C$/).length, retry: one(/^Retry labs$/).length,
    notice: !!document.querySelector('[data-testid=orders-read-only-notice]'),
    rows: document.body.innerText.match(/CBC with differential|Basic Metabolic Panel|Synthetic [a-z ]*order[^\n]*/g)?.length ?? 0,
  };
});
const readOnlyView = async (page, net, name, path) => {
  net.writes.length = 0;
  await openOrders(page, path);
  await sleep(6000); // stale-lab recovery fires right after room context loads
  const c = await controls(page);
  check(`${name}: New Order / Place IV not usable`, c.newOrder !== 'enabled' && c.placeIv !== 'enabled', `new=${c.newOrder} iv=${c.placeIv}`);
  check(`${name}: no Complete / D-C / Retry`, c.complete + c.dc + c.retry === 0, `complete=${c.complete} dc=${c.dc} retry=${c.retry}`);
  check(`${name}: read-only notice shown`, c.notice);
  check(`${name}: orders listed (incl. stale lab)`, c.rows > 0, `rows=${c.rows}`);
  check(`${name}: zero writes while viewing`, net.writes.length === 0, net.writes.slice(0, 4).join(', '));
};

await withUser('admin.a', async (page, net) => {
  await readOnlyView(page, net, 'Admin A T-201', '/emr?roomId=53&tab=orders');
  await readOnlyView(page, net, 'Admin A T-205', '/emr?roomId=3&tab=orders');
  await readOnlyView(page, net, 'Admin A grading completed learner attempt (T-201)', GRADE);
  info('Admin A read RPCs', [...new Set(net.rpcs)].join(' '));
});
await withUser('admin.b', async (page, net) => {
  await readOnlyView(page, net, 'Admin B T-201', '/emr?roomId=53&tab=orders');
  await readOnlyView(page, net, 'Admin B T-205', '/emr?roomId=3&tab=orders');
});
await withUser('learner', async (page, net) => {
  await readOnlyView(page, net, 'Learner A COMPLETED attempt (T-201)', GRADE);
  net.writes.length = 0;
  await openOrders(page, ACTIVE);
  await sleep(4000);
  const c = await controls(page);
  check('Learner A ACTIVE attempt: New Order + Place IV enabled, Complete/D-C on own order', c.newOrder === 'enabled' && c.placeIv === 'enabled' && c.complete > 0 && c.dc > 0 && !c.notice, JSON.stringify(c));
  check('Learner A ACTIVE attempt: zero writes while viewing', net.writes.length === 0, net.writes.join(', '));
  if (MODE === '--writes') {
    const resp = page.waitForResponse((r) => r.request().method() === 'POST' && /\/rest\/v1\/medical_orders/.test(r.url()), { timeout: 15000 });
    await page.getByRole('button', { name: 'Place IV order' }).click();
    const r = await resp;
    const body = await r.json().catch(() => null);
    const row = Array.isArray(body) ? body[0] : body;
    check('Learner A ACTIVE attempt: Place IV saved on own attempt', r.status() === 201 && row?.assignment_id === '16160000-0000-4000-8000-0000000000a1', `HTTP ${r.status()}`);
    const patch = page.waitForResponse((x) => x.request().method() === 'PATCH' && /\/rest\/v1\/medical_orders/.test(x.url()), { timeout: 15000 });
    await page.getByRole('button', { name: /^Complete$/ }).first().click();
    const p = await patch;
    check('Learner A ACTIVE attempt: Complete own order', p.status() === 200 && /assignment_id|id=eq\./.test(p.url()), `HTTP ${p.status()}`);
  }
});
await withUser('superadmin', async (page, net) => {
  net.writes.length = 0;
  await openOrders(page, '/emr?roomId=53&tab=orders');
  await sleep(5000);
  const c = await controls(page);
  check('Super Admin T-201: authoring controls (New Order + Place IV enabled, no notice)', c.newOrder === 'enabled' && c.placeIv === 'enabled' && !c.notice, JSON.stringify(c));
  info('Super Admin T-201 automatic writes on view (case-level stale lab recovery, allowed for the author)', net.writes.join(', ') || 'none');
  if (MODE === '--writes') {
    const resp = page.waitForResponse((r) => r.request().method() === 'POST' && /\/rest\/v1\/medical_orders/.test(r.url()), { timeout: 15000 });
    await page.getByRole('button', { name: 'Place IV order' }).click();
    const r = await resp;
    const body = await r.json().catch(() => null);
    const row = Array.isArray(body) ? body[0] : body;
    check('Super Admin T-201: Place IV authored as case-level order', r.status() === 201 && row?.assignment_id === null && row?.override_scope === 'baseline', `HTTP ${r.status()}`);
  }
});
await browser.close();
