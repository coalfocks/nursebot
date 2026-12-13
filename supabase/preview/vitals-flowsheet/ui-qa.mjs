// ISOLATED p87vit PREVIEW ONLY. Browser QA for the vitals flowsheet against the disposable vit-db stack (synthetic data).
// Usage: node ui-qa.mjs <accounts.json> <outDir> [baseUrl]
// Requires playwright-core (PW_CORE env = path to the package) and a local Chrome (CHROME env).
// Prints one line per check; writes results.json and screenshots to outDir. Never prints passwords.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const [accountsPath, outDir, baseArg] = process.argv.slice(2);
const BASE = (baseArg ?? 'https://skribert.tail12cdf0.ts.net/p87vit').replace(/\/$/, '');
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
const shot = async (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: true });

const ROOM_B = 3102;
const A = {
  completedA: { who: 'testuser.a', id: 'a7000000-0000-4000-8000-0000000000a0', room: 3102 },
  inProgressA: { who: 'testuser.a', id: 'a7000000-0000-4000-8000-0000000000a1', room: 3102 },
  notStartedB: { who: 'learner.b', id: 'a7000000-0000-4000-8000-0000000000b1', room: 3102 },
  otherSchoolC: { who: 'learner.c', id: 'a7000000-0000-4000-8000-0000000000c1', room: 3102 },
  stageA: { who: 'testuser.a', id: 'a7000000-0000-4000-8000-0000000000a2', room: 3101 },
  roomY: { who: 'testuser.a', id: 'a7000000-0000-4000-8000-0000000000f1', room: 3201 },
};
const T1 = '2026-12-12T08:00:00', T2 = '2026-12-12T09:00:00', T3 = '2026-12-12T10:00:00';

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
      if (attempt >= 3) throw error; // Funnel hiccup: retry the sign-in
    }
  }
}

async function openEmr(page, query) {
  await page.goto(`${BASE}/emr?${query}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('tab', { name: /Overview/ }).first().waitFor();
}

async function readOverview(page) {
  await page.getByRole('tab', { name: /Overview/ }).first().click();
  await page.getByTestId('overview-vitals-hr').waitFor();
  const t = async (id) => (await page.getByTestId(id).textContent())?.trim();
  return {
    collectedTitle: await page.getByTestId('overview-vitals-collected').locator('span[title]').getAttribute('title'),
    hr: await t('overview-vitals-hr'), pain: await t('overview-vitals-pain'), rr: await t('overview-vitals-rr'), spo2: await t('overview-vitals-spo2'),
  };
}

async function openFlowsheet(page) {
  await page.getByRole('tab', { name: /^Vitals/ }).first().click();
  await page.getByRole('tab', { name: 'Flowsheet View' }).click();
  await page.getByTestId('vitals-flowsheet').waitFor();
}

async function readGrid(page) {
  const grid = page.getByTestId('flowsheet-grid');
  await grid.waitFor();
  const cols = await page.getByTestId('flowsheet-time-column').evaluateAll((els) => els.map((e) => ({ at: e.getAttribute('data-collected-at'), latest: e.textContent.includes('(latest)') })));
  const rows = await page.locator('[data-testid^="flowsheet-row-"]').evaluateAll((trs) => trs.map((tr) => ({
    key: tr.getAttribute('data-testid').replace('flowsheet-row-', ''),
    label: tr.querySelector('th').textContent.trim(),
    cells: [...tr.querySelectorAll('[data-testid="cell-value"]')].map((c) => c.textContent.trim()),
  })));
  const cell = (key, at) => { const i = cols.findIndex((c) => c.at.startsWith(at)); const r = rows.find((x) => x.key === key); return i < 0 || !r ? undefined : r.cells[i]; };
  return { cols, rows, cell, latest: cols.find((c) => c.latest)?.at, hash: sha(JSON.stringify({ cols, rows })) };
}

async function learnerSnapshot(key) {
  const a = A[key];
  const { ctx, page } = await login(a.who);
  await openEmr(page, `assignmentId=${a.id}&roomId=${a.room}`);
  const overview = await readOverview(page);
  await openFlowsheet(page);
  const grid = await readGrid(page);
  const readOnly = {
    addButtons: await page.getByTestId('flowsheet-add-observation').count(),
    cellButtons: await page.getByTestId('flowsheet-grid').locator('button').count(),
  };
  await shot(page, `learner-${key}`);
  await ctx.close();
  return { overview, grid, readOnly, hash: sha(JSON.stringify({ overview, cols: grid.cols, rows: grid.rows })) };
}

const learnerKeys = Object.keys(A);
const before = {};
for (const k of learnerKeys) before[k] = await learnerSnapshot(k);

// ---- Learner view (item 4): read-only, active attempt only, Overview == flowsheet latest
{
  const s = before.inProgressA;
  check('learner', 'in-progress attempt: flowsheet read-only (no add, no cell editors)', s.readOnly.addButtons === 0 && s.readOnly.cellButtons === 0, JSON.stringify(s.readOnly));
  check('learner', 'Overview latest == flowsheet latest (collection time)', s.overview.collectedTitle === s.grid.latest, `${s.overview.collectedTitle} vs ${s.grid.latest}`);
  check('learner', 'Overview values match flowsheet latest column (HR, pain)', s.overview.hr === `${s.grid.cell('heartRate', s.grid.latest)} bpm` && s.overview.pain === `${s.grid.cell('pain', s.grid.latest)}/10`, `${s.overview.hr} ${s.overview.pain}`);
  check('learner', 'no other room (Y 07:30) column in room X view', !s.grid.cols.some((c) => c.at.startsWith('2026-12-12T07:30')), s.grid.cols.map((c) => c.at.slice(11, 16)).join(','));
  check('learner', 'stage A attempt sees only stage A reading', before.stageA.grid.cols.length === 1 && before.stageA.grid.cols[0].at.startsWith('2026-12-12T06:00'), before.stageA.grid.cols.map((c) => c.at).join(','));
  check('learner', 'room Y attempt sees only room Y reading', before.roomY.grid.cols.length === 1 && before.roomY.grid.cols[0].at.startsWith('2026-12-12T07:30'), before.roomY.grid.cols.map((c) => c.at).join(','));
}

// ---- Super Admin flowsheet (item 2) + Overview repro (item 3)
const sa = await login('superadmin');
const p = sa.page;
const rpcCalls = [];
p.on('request', (r) => { if (/rpc\/emr_vitals_flowsheet_(correct|add)/.test(r.url())) rpcCalls.push({ fn: r.url().split('/rpc/')[1].split('?')[0], at: Date.now() }); });
await openEmr(p, `roomId=${ROOM_B}`);
const ovBefore = await readOverview(p);
check('overview', 'before: Overview latest = t3 (HR 92, pain 0 shown as 0)', ovBefore.collectedTitle?.startsWith(T3) && ovBefore.hr === '92 bpm' && ovBefore.pain === '0/10', JSON.stringify(ovBefore));
await shot(p, 'sa-overview-before');
await openFlowsheet(p);
let g = await readGrid(p);
const asc = g.cols.map((c) => c.at);
check('flowsheet', 'MAR-style time columns ascending by collection time', asc.length >= 3 && asc.every((v, i) => i === 0 || v >= asc[i - 1]), asc.map((a) => a.slice(11, 16)).join(','));
const labels = g.rows.map((r) => r.label).join(' | ');
check('flowsheet', 'rows include SpO2, O2 device, O2 flow, pain, BP, HR, RR, temp', ['heartRate', 'bloodPressure', 'respiratoryRate', 'temperatureRaw', 'oxygenSaturation', 'oxygenDevice', 'oxygenFlowLpm', 'pain'].every((k) => g.rows.some((r) => r.key === k)), labels);
check('flowsheet', 'zero pain at t3 renders "0" (not blank/—)', g.cell('pain', T3) === '0', g.cell('pain', T3));
check('flowsheet', 'zero O2 flow at t3 renders "0"', g.cell('oxygenFlowLpm', T3) === '0', g.cell('oxygenFlowLpm', T3));
check('flowsheet', 'SpO2 + device + flow at t1 shown', g.cell('oxygenSaturation', T1) === '93' && /Nasal cannula/.test(g.cell('oxygenDevice', T1) ?? '') && g.cell('oxygenFlowLpm', T1) === '2', `${g.cell('oxygenSaturation', T1)} ${g.cell('oxygenDevice', T1)} ${g.cell('oxygenFlowLpm', T1)}`);
check('flowsheet', 'latest column = t3', g.latest?.startsWith(T3), g.latest);
await shot(p, 'sa-flowsheet-before');

// Inline correction of t1 HR (112 -> 110)
await p.getByRole('button', { name: `Correct Heart rate at ${g.cols.find((c) => c.at.startsWith(T1)).at}` }).click();
const editor = p.getByRole('textbox', { name: 'Correct Heart rate' });
check('correction', 'inline editor opens prefilled with prior value 112', (await editor.inputValue()) === '112', await editor.inputValue());
check('correction', 'inline editor is distinct from Add observation (no dialog open)', (await p.getByTestId('add-observation-dialog').count()) === 0);
await editor.fill('110');
const before1 = rpcCalls.length;
// duplicate-save guard: Enter + click Save in quick succession -> one RPC
await editor.press('Enter');
await p.getByRole('button', { name: /Save correction|Saving…/ }).click({ trial: false, force: true, timeout: 2000 }).catch(() => {});
await p.getByTestId('flowsheet-readback').waitFor();
await p.waitForTimeout(500);
check('guard', 'single-flight: Enter + Save click -> exactly 1 correct RPC', rpcCalls.length - before1 === 1, `${rpcCalls.length - before1} calls`);
const rb = (await p.getByTestId('flowsheet-readback').textContent()) ?? '';
check('correction', 'readback (re-fetched): correction, version 2, editor + time, HR 110', /correction/.test(rb) && /version 2/.test(rb) && /edited by \S+/.test(rb) && /at 20\d\d-/.test(rb) && (await p.getByTestId('readback-heartRate').textContent()) === '110', rb.slice(0, 200));
await shot(p, 'sa-flowsheet-after-correction');
g = await readGrid(p);
check('correction', 'grid shows corrected t1 HR 110 and latest still t3', g.cell('heartRate', T1) === '110' && g.latest?.startsWith(T3), `${g.cell('heartRate', T1)} latest ${g.latest}`);
await p.getByTestId('correction-marker').first().click();
const hist = (await p.getByTestId('correction-history').first().textContent()) ?? '';
check('correction', 'correction marker shows prior value 112, editor, time, version', /112/.test(hist) && /by \S+/.test(hist) && /v2/.test(hist) && /20\d\d-/.test(hist), hist);
await shot(p, 'sa-correction-history');

// Add observation (distinct dialog) at an EARLIER time with zero pain/flow
await p.getByTestId('flowsheet-add-observation').click();
const dlg = p.getByTestId('add-observation-dialog');
check('add', 'Add observation opens a separate dialog (role=dialog, own title)', (await p.getByRole('dialog', { name: 'Add observation' }).count()) === 1 && /new collection time/.test((await dlg.textContent()) ?? ''));
await shot(p, 'sa-add-dialog');
await dlg.getByLabel('Collection time').fill('2026-12-12T07:00:00Z');
await dlg.getByLabel('New Heart rate').fill('80');
await dlg.getByLabel('New Pain score').fill('0');
await dlg.getByLabel('New O₂ flow').fill('0');
const before2 = rpcCalls.length;
await dlg.getByRole('button', { name: 'Save new observation' }).dblclick();
await p.getByTestId('flowsheet-readback').filter({ hasText: 'new observation' }).waitFor();
await p.waitForTimeout(500);
check('guard', 'double-click Save new observation -> exactly 1 add RPC', rpcCalls.length - before2 === 1, `${rpcCalls.length - before2} calls`);
check('add', 'readback new observation pain 0 and flow 0 (re-fetched)', (await p.getByTestId('readback-pain').textContent()) === '0' && (await p.getByTestId('readback-oxygenFlowLpm').textContent()) === '0');
g = await readGrid(p);
check('add', 'new 07:00 column added; earlier observation does not displace latest t3', g.cols.some((c) => c.at.startsWith('2026-12-12T07:00')) && g.latest?.startsWith(T3), g.cols.map((c) => c.at.slice(11, 16)).join(','));
await shot(p, 'sa-flowsheet-after-add');

// Overview after correcting t1: still t3 (reload page so Overview is re-fetched from server)
await openEmr(p, `roomId=${ROOM_B}`);
const ovAfter = await readOverview(p);
check('overview', 'after correcting t1: Overview still t3 (HR 92, pain 0)', ovAfter.collectedTitle?.startsWith(T3) && ovAfter.hr === '92 bpm' && ovAfter.pain === '0/10', JSON.stringify(ovAfter));
await shot(p, 'sa-overview-after');

// ---- CAS 409 (item 6): two Super Admin tabs edit t2 HR from the same base version
const sa2 = await login('superadmin');
for (const pg of [p, sa2.page]) { await openEmr(pg, `roomId=${ROOM_B}`); await openFlowsheet(pg); }
const t2At = (await readGrid(p)).cols.find((c) => c.at.startsWith(T2)).at;
for (const pg of [p, sa2.page]) await pg.getByRole('button', { name: `Correct Heart rate at ${t2At}` }).click();
await p.getByRole('textbox', { name: 'Correct Heart rate' }).fill('101');
await sa2.page.getByRole('textbox', { name: 'Correct Heart rate' }).fill('99');
await p.getByRole('button', { name: 'Save correction' }).click();
await p.getByTestId('flowsheet-readback').waitFor();
await sa2.page.getByRole('button', { name: 'Save correction' }).click();
const alert = sa2.page.getByRole('alert').filter({ hasText: /changed this reading/ });
await alert.waitFor().catch(async (e) => { await shot(sa2.page, 'debug-cas'); console.log('DEBUG alerts:', await sa2.page.getByRole('alert').allTextContents()); throw e; });
check('cas', 'second editor gets conflict (409) message', /Someone else changed/.test((await alert.textContent()) ?? ''));
check('cas', 'losing editor draft retained (99)', (await sa2.page.getByRole('textbox', { name: 'Correct Heart rate' }).inputValue()) === '99');
await shot(sa2.page, 'sa2-conflict');
await sa2.page.reload();
await sa2.page.getByRole('tab', { name: /Overview/ }).first().waitFor();
await openFlowsheet(sa2.page);
check('cas', 'winner value 101 persisted (no fork/overwrite)', (await readGrid(sa2.page)).cell('heartRate', T2) === '101');
// Network failure keeps draft
await sa2.page.getByRole('button', { name: `Correct Heart rate at ${t2At}` }).click();
await sa2.page.getByRole('textbox', { name: 'Correct Heart rate' }).fill('97');
await sa2.page.route('**/rpc/emr_vitals_flowsheet_correct*', (route) => route.abort('failed'));
await sa2.page.getByRole('button', { name: 'Save correction' }).click();
await sa2.page.getByRole('alert').first().waitFor();
check('cas', 'network error: error shown, draft retained (97)', (await sa2.page.getByRole('textbox', { name: 'Correct Heart rate' }).inputValue()) === '97', (await sa2.page.getByRole('alert').first().textContent())?.slice(0, 100));
await sa2.ctx.close();

// Data Table edit (legacy editor) must also be an audited, prospective correction: t3 RR 18 -> 17
await openEmr(p, `roomId=${ROOM_B}`);
await p.getByRole('tab', { name: /^Vitals/ }).first().click();
await p.getByRole('tab', { name: 'Data Table' }).click();
const before3 = rpcCalls.length;
await p.locator('tr', { has: p.getByRole('cell', { name: '92', exact: true }) }).getByRole('button', { name: 'Edit' }).click();
await p.locator('label', { hasText: 'Respiratory rate (/min)' }).locator('input').fill('17');
await p.getByRole('button', { name: 'Save', exact: true }).click();
await p.getByText(/Correction saved \(version 2\)/).waitFor();
check('datatable', 'Data Table edit goes through the audited correct RPC (1 call, version 2)', rpcCalls.length - before3 === 1 && rpcCalls.at(-1).fn === 'emr_vitals_flowsheet_correct', `${rpcCalls.length - before3} calls`);
await p.getByRole('tab', { name: 'Flowsheet View' }).click();
g = await readGrid(p);
check('datatable', 'flowsheet shows t3 RR 17 (re-fetched), latest still t3', g.cell('respiratoryRate', T3) === '17' && g.latest?.startsWith(T3), `${g.cell('respiratoryRate', T3)} ${g.latest}`);
await shot(p, 'sa-flowsheet-after-datatable-edit');
await sa.ctx.close();

// ---- Prospective + room/stage scope (item 5): learner views after the Super Admin edits
// notStartedB has no Case Start yet: fails closed (no flowsheet edits) until it starts.
const nbUnstarted = await learnerSnapshot('notStartedB');
check('scope', 'notStartedB before Case Start: fails closed, unchanged after edits (hash)', before.notStartedB.hash === nbUnstarted.hash, `${before.notStartedB.hash} -> ${nbUnstarted.hash}`);
// Case Start after the edits (preview DB only; same column the app sets when the learner starts the case)
execFileSync('docker', ['exec', 'vit-db', 'psql', '-q', '-U', 'postgres', '-c', "update public.student_room_assignments set case_started_at = now(), status = 'in_progress' where id = 'a7000000-0000-4000-8000-0000000000b1'"]);
const after = {};
for (const k of learnerKeys) after[k] = await learnerSnapshot(k);
for (const k of ['completedA', 'inProgressA', 'otherSchoolC', 'stageA', 'roomY']) {
  check('scope', `${k}: unchanged after edits (hash)`, before[k].hash === after[k].hash, `${before[k].hash} -> ${after[k].hash}`);
}
check('scope', 'notStartedB started after the edits: picks them up (hash changed)', before.notStartedB.hash !== after.notStartedB.hash, `${before.notStartedB.hash} -> ${after.notStartedB.hash}`);
check('scope', 'notStartedB: sees t1 HR 110, t2 HR 101, new 07:00 column; latest t3', after.notStartedB.grid.cell('heartRate', T1) === '110' && after.notStartedB.grid.cell('heartRate', T2) === '101' && after.notStartedB.grid.cols.some((c) => c.at.startsWith('2026-12-12T07:00')) && after.notStartedB.grid.latest?.startsWith(T3));
check('scope', 'inProgressA: keeps pinned t1 HR 112, t3 RR 18 and no 07:00 column', after.inProgressA.grid.cell('heartRate', T1) === '112' && after.inProgressA.grid.cell('respiratoryRate', T3) === '18' && !after.inProgressA.grid.cols.some((c) => c.at.startsWith('2026-12-12T07:00')));
check('scope', 'notStartedB: sees Data Table edit t3 RR 17; Overview RR 17', after.notStartedB.grid.cell('respiratoryRate', T3) === '17' && after.notStartedB.overview.rr === '17 /min', after.notStartedB.overview.rr);
check('learner', 'after edits: in-progress Overview latest == flowsheet latest', after.inProgressA.overview.collectedTitle === after.inProgressA.grid.latest);
check('learner', 'after edits: not-started Overview HR matches flowsheet latest', after.notStartedB.overview.hr === `${after.notStartedB.grid.cell('heartRate', after.notStartedB.grid.latest)} bpm`, after.notStartedB.overview.hr);

await browser.close();
const hashes = Object.fromEntries(learnerKeys.map((k) => [k, { before: before[k].hash, after: after[k].hash }]));
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ base: BASE, at: new Date().toISOString(), hashes, results }, null, 1));
const failed = results.filter((r) => !r.pass).length;
console.log(`SUMMARY ${results.length - failed}/${results.length} pass`);
process.exit(failed ? 1 : 0);
