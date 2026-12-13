// ISOLATED p87vit PREVIEW QA (browser): confirm-after-save. Synthetic data only; resets the disposable vit-db between
// scenarios. Never point at a shared/production deployment.
// usage: PW_CORE=<playwright-core> node ui-qa-confirm.mjs <accounts.json> <outDir> [baseUrl]
// For each of the four writes (Flowsheet correct, Flowsheet add, Overview > Edit vitals, Data Table edit):
//   false-success : the write succeeds (200 + new row id) but the fresh read is stale (new row filtered out)
//                   -> no success, editor + draft kept, "Couldn't confirm" notice; Recheck (real read) confirms; 1 write.
//   lost-after    : the server writes, the response is lost (network error) -> notice; Recheck confirms; 1 write, 1 row.
//   lost-before   : the request never reaches the server -> notice; Recheck finds nothing -> Retry save appears;
//                   Retry resends the SAME request key -> confirmed; exactly 1 keyed row.
// Plus: an unconfirmed notice on chart A never shows on chart B after an in-app switch.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const [accountsPath, outDir, baseArg] = process.argv.slice(2);
const BASE = (baseArg ?? 'https://skribert.tail12cdf0.ts.net/p87vit').replace(/\/$/, '');
const MOUNT = new URL(BASE).pathname;
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright-core');
const accounts = JSON.parse(fs.readFileSync(accountsPath, 'utf8')).users;
const RESET = path.join(path.dirname(new URL(import.meta.url).pathname), 'reset.sh');
fs.mkdirSync(outDir, { recursive: true });

const results = [];
const check = (group, name, pass, detail = '') => {
  results.push({ group, name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} [${group}] ${name}${detail ? ' — ' + detail : ''}`);
};
const sql = (q) => execFileSync('docker', ['exec', 'vit-db', 'psql', '-At', '-U', 'postgres', '-c', q]).toString().trim();
const reset = () => execFileSync('bash', [RESET], { stdio: 'ignore' });
const counts = () => { const [total, keyed] = sql('select count(*), count(client_request_id) from public.vital_signs').split('|').map(Number); return { total, keyed }; };
const keyedRow = () => sql("select heart_rate||','||coalesce(oxygen_saturation::text,'')||','||coalesce(respiratory_rate::text,'')||','||client_request_id from public.vital_signs where client_request_id is not null");
const visible = async (loc, ms) => { try { await loc.first().waitFor({ state: 'visible', timeout: ms }); return true; } catch { return false; } };

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
const p = await ctx.newPage();
p.setDefaultTimeout(15000);
{
  const u = accounts.find((x) => x.email.includes('superadmin'));
  for (let attempt = 1; ; attempt += 1) {
    try {
      await p.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
      await p.fill('input[type="email"]', u.email);
      await p.fill('input[type="password"]', u.password);
      await Promise.all([p.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000, waitUntil: 'commit' }), p.click('button[type="submit"]')]);
      break;
    } catch (error) { if (attempt >= 3) throw error; }
  }
}

// ---- network control ------------------------------------------------------------------------------------------
const net = { mode: 'pass', stale: false, newIds: new Set(), writes: [], staleServed: 0 };
await p.route('**/rpc/emr_vitals_flowsheet_*', async (route) => {
  const req = route.request();
  if (!/emr_vitals_flowsheet_(correct|add)/.test(req.url())) return route.continue();
  const body = req.postDataJSON?.() ?? null;
  net.writes.push({ fn: req.url().split('/rpc/')[1].split('?')[0], key: body?.p_client_request_id ?? null, at: Date.now() });
  const mode = net.mode; net.mode = 'pass';
  if (mode === 'lost-before') return route.abort('failed');
  if (mode === 'lost-after') { await route.fetch().catch(() => null); return route.abort('failed'); }
  if (mode === 'false-success') {
    const r = await route.fetch();
    const json = await r.json().catch(() => null);
    if (json?.id) net.newIds.add(json.id);
    net.stale = true;
    return route.fulfill({ response: r, body: JSON.stringify(json) });
  }
  return route.continue();
});
await p.route('**/rest/v1/vital_signs?*', async (route) => {
  if (!net.stale || route.request().method() !== 'GET') return route.continue();
  const r = await route.fetch();
  let json = await r.json().catch(() => null);
  if (Array.isArray(json)) json = json.filter((row) => !net.newIds.has(row.id));
  net.staleServed += 1;
  const headers = { ...r.headers() }; delete headers['content-length']; delete headers['content-encoding'];
  return route.fulfill({ status: r.status(), headers, body: JSON.stringify(json) });
});

// ---- views -----------------------------------------------------------------------------------------------------
const openEmr = async (query) => {
  await p.goto(`${BASE}/emr?${query}`, { waitUntil: 'domcontentloaded' });
  await p.getByRole('tab', { name: /Overview/ }).first().waitFor();
};
const openFlowsheet = async () => {
  await p.getByRole('tab', { name: /^Vitals/ }).first().click();
  await p.getByRole('tab', { name: 'Flowsheet View' }).click();
  await p.getByTestId('vitals-flowsheet').waitFor();
  await p.getByTestId('flowsheet-time-column').first().waitFor();
};
const spo2 = async () => ((await p.getByTestId('overview-vitals-spo2').textContent().catch(() => '')) ?? '').trim();
const ovEditor = () => p.getByRole('dialog', { name: 'Edit vitals' });
const VIEWS = {
  'flowsheet-correct': {
    async open() { await openEmr('roomId=3102'); await openFlowsheet(); },
    async edit() {
      const t1 = await p.getByTestId('flowsheet-time-column').evaluateAll((els) => els.map((e) => e.getAttribute('data-collected-at')).find((c) => c.startsWith('2026-12-12T08:00')));
      await p.getByRole('button', { name: `Correct Heart rate at ${t1}` }).click();
      await p.getByRole('textbox', { name: 'Correct Heart rate' }).fill('110');
      await p.getByRole('button', { name: /Save correction/ }).click();
    },
    draft: () => p.getByRole('textbox', { name: 'Correct Heart rate' }).inputValue({ timeout: 2000 }).catch(() => null),
    want: '110',
    success: () => p.getByTestId('flowsheet-readback'),
    stored: (row) => row.startsWith('110,'),
  },
  'flowsheet-add': {
    async open() { await openEmr('roomId=3102'); await openFlowsheet(); },
    async edit() {
      await p.getByTestId('flowsheet-add-observation').click();
      const dlg = p.getByTestId('add-observation-dialog');
      await dlg.getByLabel('Collection time').fill('2026-12-12T11:45:00Z');
      await dlg.getByLabel('New Heart rate').fill('124');
      await dlg.getByRole('button', { name: 'Save new observation' }).click();
    },
    draft: () => p.getByTestId('add-observation-dialog').getByLabel('New Heart rate').inputValue({ timeout: 2000 }).catch(() => null),
    want: '124',
    success: () => p.getByTestId('flowsheet-readback'),
    stored: (row) => row.startsWith('124,'),
  },
  overview: {
    async open() {
      await openEmr('roomId=3201');
      for (let i = 0; i < 60 && (await spo2()) !== '95%'; i += 1) await p.waitForTimeout(250);
    },
    async edit() {
      await p.getByRole('button', { name: 'Edit vitals' }).click();
      await ovEditor().getByLabel('O2 Sat').fill('91');
      await ovEditor().getByRole('button', { name: 'Save' }).click();
    },
    draft: () => ovEditor().getByLabel('O2 Sat').inputValue({ timeout: 2000 }).catch(() => null),
    want: '91',
    success: () => p.getByTestId('overview-vitals-notice').filter({ hasText: /Correction saved/ }),
    stored: (row) => row.split(',')[1] === '91',
  },
  'datatable': {
    async open() {
      await openEmr('roomId=3102');
      await p.getByRole('tab', { name: /^Vitals/ }).first().click();
      await p.getByRole('tab', { name: 'Data Table' }).click();
    },
    async edit() {
      await p.locator('tr', { has: p.getByRole('cell', { name: '92', exact: true }) }).getByRole('button', { name: 'Edit' }).click();
      await p.locator('label', { hasText: 'Respiratory rate (/min)' }).locator('input').fill('17');
      await p.getByRole('button', { name: 'Save', exact: true }).click();
    },
    draft: () => p.locator('label', { hasText: 'Respiratory rate (/min)' }).locator('input').inputValue({ timeout: 2000 }).catch(() => null),
    want: '17',
    success: () => p.getByText(/Correction saved \(version 2\)/),
    stored: (row) => row.split(',')[2] === '17',
  },
};

const notice = () => p.getByTestId('vital-save-unconfirmed');
async function scenario(viewName, mode) {
  const v = VIEWS[viewName];
  const g = `${viewName}:${mode}`;
  try {
    reset();
    Object.assign(net, { mode: 'pass', stale: false, newIds: new Set(), writes: [], staleServed: 0 });
    await v.open();
    const base = counts();
    net.mode = mode;
    await v.edit();
    const shown = await visible(notice(), 8000);
    const falseOk = await v.success().count();
    check(g, 'save not reported as success; "Couldn’t confirm" notice shown', shown && falseOk === 0, `notice=${shown} success=${falseOk}${mode === 'false-success' ? ` staleReads=${net.staleServed}` : ''}`);
    const draft = await v.draft();
    check(g, 'editor and draft kept', draft === v.want, `draft=${draft}`);
    await p.screenshot({ path: path.join(outDir, `confirm-${viewName}-${mode}.png`), fullPage: true });
    net.stale = false;
    const before = net.writes.length;
    await p.getByTestId('vital-save-recheck').click({ timeout: 3000 });
    if (mode === 'lost-before') {
      const retry = await visible(p.getByTestId('vital-save-retry'), 8000);
      check(g, 'Recheck finds nothing recorded, sends no write; Retry save appears', retry && net.writes.length === before && counts().keyed === 0, `retry=${retry} writes+${net.writes.length - before}`);
      await p.getByTestId('vital-save-retry').click({ timeout: 3000 });
    }
    const confirmed = await visible(v.success(), 10000);
    const n = counts();
    const keys = net.writes.map((w) => w.key);
    check(g, mode === 'lost-before' ? 'Retry confirmed by a fresh read; notice gone' : 'Recheck (read only) confirms the save; notice gone', confirmed && (await notice().count()) === 0, `confirmed=${confirmed}`);
    const expectWrites = mode === 'lost-before' ? 2 : 1;
    check(g, `${expectWrites} write(s) sent, all with one non-empty request key`, net.writes.length === expectWrites && !!keys[0] && keys.every((k) => k === keys[0]), `${net.writes.length} writes, keys ${[...new Set(keys)].map((k) => String(k).slice(0, 8)).join(',')}`);
    const row = n.keyed === 1 ? keyedRow() : '';
    check(g, 'exactly one new row, keyed with that request key, with the submitted value', n.total === base.total + 1 && n.keyed === 1 && v.stored(row) && row.endsWith(keys[0] ?? '-'), `rows ${base.total}->${n.total} keyed ${n.keyed} ${row.slice(0, 24)}`);
  } catch (error) {
    check(g, 'scenario ran to completion', false, String(error?.message ?? error).split('\n')[0].slice(0, 160));
    await p.screenshot({ path: path.join(outDir, `confirm-${viewName}-${mode}-error.png`), fullPage: true }).catch(() => {});
  }
}

for (const view of Object.keys(VIEWS)) for (const mode of ['false-success', 'lost-after', 'lost-before']) await scenario(view, mode);

// Chart switch while unconfirmed: A's notice/draft never appear on chart B, and are not resurrected on A.
try {
  reset();
  Object.assign(net, { mode: 'false-success', stale: false, newIds: new Set(), writes: [], staleServed: 0 });
  await VIEWS['flowsheet-correct'].open();
  await VIEWS['flowsheet-correct'].edit();
  const shown = await visible(notice(), 8000);
  await p.evaluate(([mount]) => { window.history.pushState({}, '', `${mount}/emr?roomId=3201`); window.dispatchEvent(new PopStateEvent('popstate')); }, [MOUNT]);
  await p.waitForTimeout(1500);
  check('switch', 'unconfirmed notice on chart A is not shown on chart B', shown && (await notice().count()) === 0 && (await p.getByRole('textbox', { name: 'Correct Heart rate' }).count()) === 0, `shownOnA=${shown}`);
  net.stale = false;
} catch (error) {
  check('switch', 'scenario ran to completion', false, String(error?.message ?? error).split('\n')[0].slice(0, 160));
}

await ctx.close();
await browser.close();
reset();
fs.writeFileSync(path.join(outDir, 'results-confirm.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), results }, null, 1));
const failed = results.filter((r) => !r.pass).length;
console.log(`SUMMARY ${results.length - failed}/${results.length} pass`);
process.exit(failed ? 1 : 0);
