// Headless-Chrome QA of the ISOLATED p95emr preview (EMR admin school scope). Synthetic data only. One flow at a time.
// Usage: node qa.mjs <app-url> <label> [counts]   e.g. node qa.mjs http://127.0.0.1:55864/p95emr fix
// Prints PASS/FAIL/INFO lines only; never prints credentials. Reads accounts from ~/p95emr-backend (mode 600).
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP, LABEL = 'run', MODE = 'full'] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p95emr-backend/accounts.json'));
const cred = (k) => accounts.users.find((u) => u.email === `p95emr.${k}@example.test`);
const SCHOOL = { A: 'a0000000-0000-4000-8000-00000000000a', B: 'a0000000-0000-4000-8000-00000000000b' };
const P = {
  bMarker: 'ddb16258-8248-419f-83bd-3f295b594ccd', // Academy B private chart linked to B-only room 208 (B-PRIV)
  bPrivUnlinked: 'b597b7aa-1b6c-42f7-baf9-2d2f443477c7',
  aOwn: 'a37b4727-6ae8-45b4-a324-3e0e4413e023',
  aArchivedLink: 'a20d8c21-e474-4f76-9c72-8925e0fceea3', // owned by A, only linked by archived room 215
  shared201: '200bc59a-63e0-4b65-84d7-9782bcdd92a3', // Content Library teaching chart, room 53 "201", all schools
  qa: 'fa59a946-f1dd-49a3-8a43-57c5eb3dafff',
  deletedA: 'e4941195-12c3-48a5-af1b-638803d0cc27',
  none: '00000000-0000-4000-8000-000000000000',
};
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const out = [];
const log = (s) => { out.push(s); console.log(s); };
const check = (name, ok, detail = '') => log(`${ok ? 'PASS' : 'FAIL'} [${LABEL}] ${name}${detail ? ` (${detail})` : ''}`);
const info = (name, detail) => log(`INFO [${LABEL}] ${name}: ${detail}`);
const writes = [];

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
  const bodyReads = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method()) && /\/rest\/v1\/(?!rpc\/)/.test(u.pathname)) writes.push(`${name} ${r.method()} ${u.pathname}`);
    if (/\/rest\/v1\/(patients|rooms)$/.test(u.pathname)) bodyReads.push(decodeURIComponent(u.search));
  });
  try {
    await fn(page, bodyReads);
  } catch (e) {
    check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 160));
  } finally {
    await ctx.close();
  }
}

const SIDEBAR = '.patient-sidebar .overflow-y-auto > *';
const sidebarNames = (page) => page.$$eval(SIDEBAR, (els) => els.map((e) => (e.querySelector('p')?.textContent ?? '').trim()));
async function stableCount(page, selector, ms = 1500, timeout = 20000) {
  const t0 = Date.now(); let last = -1; let since = Date.now();
  while (Date.now() - t0 < timeout) {
    const loading = await page.evaluate(() => Array.from(document.querySelectorAll('p')).some((p) => /Loading patients/.test(p.textContent ?? '')));
    const n = await page.locator(selector).count();
    if (n !== last || loading) { last = n; since = Date.now(); } else if (Date.now() - since >= ms) return n;
    await page.waitForTimeout(150);
  }
  return last;
}
async function emrList(page, path = '/ehr') {
  await page.goto(APP + path);
  await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
  return stableCount(page, SIDEBAR);
}
async function patientsDirectory(page) {
  await page.goto(APP + '/admin/patients');
  return stableCount(page, '[data-testid=admin-patient-row]');
}
async function search(page, term) {
  await page.fill('input[placeholder="Search patients..."]', term);
  await page.waitForTimeout(300);
  return sidebarNames(page);
}
// Direct link: wait for the chart header or the "unable to open" state; report whether the chart body was fetched.
async function directLink(page, bodyReads, query) {
  bodyReads.length = 0;
  await page.goto(`${APP}/emr?${query}`);
  await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
  await page.waitForFunction(() => document.querySelector('[data-testid=emr-patient-header]') || /Unable to open this EHR|Select a Patient/.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const header = await page.locator('[data-testid=emr-patient-header]').first().textContent().catch(() => null);
  const msg = await page.evaluate(() => { const h = Array.from(document.querySelectorAll('h2')).find((x) => /Unable to open this EHR|Select a Patient/.test(x.textContent ?? '')); return h ? `${h.textContent} | ${h.nextElementSibling?.textContent ?? ''}` : null; });
  // Chart body reads for the linked chart only: patients?select=*...id=eq.<id> or rooms?...patient:patient_id(*)&id=eq.<room>.
  const params = new URLSearchParams(query);
  const pid = params.get('patientId'), rid = params.get('roomId');
  const fetchedBodies = bodyReads.filter((q) =>
    (pid && /select=\*/.test(q) && q.includes(`id=eq.${pid}`)) || (rid && /patient:patient_id\(\*\)/.test(q) && q.includes(`id=eq.${rid}`)));
  return { opened: Boolean(header), header: (header ?? '').replace(/\s+/g, ' ').slice(0, 60), msg, fetchedBodies: fetchedBodies.length };
}
const showDL = (r) => (r.opened ? `OPENED "${r.header}"` : `NOT OPENED: ${r.msg ?? '(no message)'}`) + `; chart-body reads=${r.fetchedBodies}`;

// ---------- counts per role (both builds) ----------
const counts = {};
for (const [user, key] of [['admin.a', 'adminA'], ['admin.b', 'adminB'], ['superadmin', 'super']]) {
  await withContext(`${key} counts`, async (page) => {
    await login(page, user);
    const dir = await patientsDirectory(page);
    const emr = await emrList(page);
    const names = await sidebarNames(page);
    counts[key] = { patients: dir, emr, hasBMarker: names.some((n) => n.startsWith('B Private Room')) };
    info(`${key} counts`, `Admin > Patients=${dir} EMR sidebar=${emr} B-marker-in-EMR=${counts[key].hasBMarker}`);
    if (key !== 'super') check(`${key}: EMR list matches Patients directory`, dir === emr, `${emr} vs ${dir}`);
  });
}
for (const [user, key] of [['learner', 'learnerA'], ['student.b', 'learnerB']]) {
  await withContext(`${key} counts`, async (page) => {
    await login(page, user);
    const emr = await emrList(page, '/emr');
    info(`${key} counts`, `EMR sidebar=${emr} names=${(await sidebarNames(page)).join(' / ')}`);
  });
}
await withContext('adminA search+links', async (page, bodyReads) => {
  await login(page, 'admin.a');
  await emrList(page);
  const s1 = await search(page, 'B Private');
  check('adminA search "B Private" finds no school B private chart', !s1.some((n) => n.startsWith('B Private Room') || n.startsWith('Patient B')), s1.join(' / ') || 'no results');
  const s2 = await search(page, 'Chart T-201');
  check('adminA search finds shared teaching chart', s2.some((n) => n.startsWith('Chart T-201')), s2.join(' / '));
  for (const [label, q, expectOpen] of [
    ['B marker by patientId', `patientId=${P.bMarker}`, false],
    ['B marker by roomId (B-PRIV 208)', 'roomId=208', false],
    ['B marker roomId+patientId', `roomId=208&patientId=${P.bMarker}`, false],
    ['B private unlinked by patientId', `patientId=${P.bPrivUnlinked}`, false],
    ['QA-school chart', `patientId=${P.qa}`, false],
    ['QA room Q-101 (203)', 'roomId=203', false],
    ['deleted chart', `patientId=${P.deletedA}`, false],
    ['unknown patient id', `patientId=${P.none}`, false],
    ['unknown room id', 'roomId=999999', false],
    ['archived room A-I17-ARCH (215)', 'roomId=215', false],
    ['own chart by patientId', `patientId=${P.aOwn}`, true],
    ['owned chart linked only by archived room (in Patients directory)', `patientId=${P.aArchivedLink}`, true],
    ['shared teaching chart by patientId', `patientId=${P.shared201}`, true],
    ['shared teaching chart by roomId 53', 'roomId=53', true],
  ]) {
    const r = await directLink(page, bodyReads, q);
    check(`adminA direct link: ${label} -> ${expectOpen ? 'opens' : 'not available'}`, r.opened === expectOpen && (expectOpen || r.fetchedBodies === 0), showDL(r));
  }
});
if (MODE === 'full') {
  await withContext('school switch A->B', async (page) => {
    await login(page, 'admin.a');
    const a = await emrList(page);
    await page.click('[title="Sign out"]');
    await page.waitForURL((x) => /\/login/.test(x.pathname) || x.pathname.endsWith('/p95emr/') || x.pathname === '/p95emr', { timeout: 20000 });
    await login(page, 'admin.b');
    await page.goto(APP + '/ehr');
    await page.waitForSelector('.patient-sidebar', { timeout: 20000 });
    const seen = new Set();
    const t0 = Date.now();
    while (Date.now() - t0 < 4000) { for (const n of await sidebarNames(page)) seen.add(n); await page.waitForTimeout(100); }
    const b = await stableCount(page, SIDEBAR);
    const aOnly = [...seen].filter((n) => /^(Patient A1|Patient A2|Owned Linked Chart|Chart A, Local|Packet)/.test(n));
    check('switch: admin A then admin B (same profile): B list never shows A-only charts', aOnly.length === 0 && b === counts.adminB?.patients, `A=${a} then B=${b}; A-only names seen=${aOnly.length}`);
    const ls = await page.evaluate(() => Object.keys(localStorage));
    info('switch localStorage keys', ls.join(', '));
  });
  await withContext('super admin scope switch', async (page, bodyReads) => {
    await login(page, 'superadmin');
    const sel = 'select';
    for (const [label, value] of [['All schools', 'all'], ['Academy A', SCHOOL.A], ['Academy B', SCHOOL.B], ['All schools again', 'all']]) {
      await page.goto(APP + '/admin/patients');
      await page.waitForSelector(sel, { timeout: 20000 });
      await page.selectOption(sel, value);
      const dir = await stableCount(page, '[data-testid=admin-patient-row]');
      const emr = await emrList(page);
      check(`super admin scope ${label}: EMR list matches Patients`, dir === emr, `Patients=${dir} EMR=${emr}`);
    }
    await page.goto(APP + '/admin/patients');
    await page.selectOption(sel, SCHOOL.A);
    await stableCount(page, '[data-testid=admin-patient-row]');
    const r = await directLink(page, bodyReads, `patientId=${P.bMarker}`);
    check('super admin scoped to A keeps full direct-link access (B marker opens)', r.opened, showDL(r));
    await page.goto(APP + '/admin/patients');
    await page.selectOption(sel, 'all');
  });
  await withContext('learner A', async (page, bodyReads) => {
    await login(page, 'learner');
    const r = await directLink(page, bodyReads, `patientId=${P.bMarker}`);
    check('learner A direct link to B marker -> not available', !r.opened, showDL(r));
    const g = await directLink(page, bodyReads, `assignmentId=95e00000-0000-4000-8000-0000000000a1&roomId=53&patientId=${P.shared201}`);
    check('learner A own completed assignment chart opens', g.opened, showDL(g));
  });
  await withContext('grading admin A', async (page, bodyReads) => {
    await login(page, 'admin.a');
    const g = await directLink(page, bodyReads, `assignmentId=95e00000-0000-4000-8000-0000000000a1&roomId=53&patientId=${P.shared201}`);
    check('admin A opens own learner assignment on SHARED teaching chart (grading)', g.opened, showDL(g));
    const x = await directLink(page, bodyReads, `assignmentId=95e00000-0000-4000-8000-0000000000b2&roomId=208&patientId=${P.bMarker}`);
    check('admin A cannot open school B learner assignment (B marker)', !x.opened, showDL(x));
  });
  await withContext('grading admin B', async (page, bodyReads) => {
    await login(page, 'admin.b');
    const g = await directLink(page, bodyReads, `assignmentId=95e00000-0000-4000-8000-0000000000b2&roomId=208&patientId=${P.bMarker}`);
    check('admin B opens own learner assignment on B marker chart', g.opened, showDL(g));
    const r = await directLink(page, bodyReads, `patientId=${P.bMarker}`);
    check('admin B direct link to own private marker opens', r.opened, showDL(r));
  });
}
await browser.close();
info('non-GET table writes during QA', writes.length ? writes.join('; ') : 'none');
fs.writeFileSync(`${process.env.HOME}/clawd/backups/emr-school-scope-20261215/qa-${LABEL}.txt`, out.join('\n') + '\n', { mode: 0o600 });
