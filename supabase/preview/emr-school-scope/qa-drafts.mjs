// Headless-Chrome QA of per-chart drafts/dialogs on the ISOLATED p95emr preview. Synthetic data only, no saves.
// Usage: node qa-drafts.mjs <app-url> <label>. Prints PASS/FAIL/INFO lines only; never prints credentials.
// Flash check: a MutationObserver (runs after each React commit, before effects/paint) records any moment where the
// header shows the NEW chart while the old chart's draft text / Save sections / dialog is still in the DOM.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP, LABEL = 'drafts'] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p95emr-backend/accounts.json'));
const cred = (k) => accounts.users.find((u) => u.email === `p95emr.${k}@example.test`);
const T201 = '200bc59a-63e0-4b65-84d7-9782bcdd92a3'; // Chart T-201, room id 53
const T205 = '9d746b37-0283-4dec-8e38-bf82fe9e9fed'; // Chart T-205, room id 3
const DRAFT = 'Troponin-QA-201-unsaved';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const writes = [];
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
async function withContext(name, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method()) && /\/rest\/v1\/(?!rpc\/)/.test(u.pathname)) writes.push(`${name} ${r.method()} ${u.pathname}`);
  });
  try { await fn(page); } catch (e) { check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 160)); } finally { await ctx.close(); }
}
const header = (page) => page.evaluate(() => (document.querySelector('[data-testid=emr-patient-header]')?.textContent ?? '').replace(/\s+/g, ' ').slice(0, 60));
const pick = async (page, id) => {
  await page.click(`[data-testid=emr-patient-item][data-patient-id="${id}"]`);
};
const waitHeader = (page, re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('[data-testid=emr-patient-header]')?.textContent ?? ''), re, { timeout: 15000 });
const dom = (page) => page.evaluate((draft) => {
  const text = document.body.innerText;
  return {
    draft: Array.from(document.querySelectorAll('input, textarea')).some((el) => el.value === draft),
    labValue: document.querySelector('input[placeholder="Lab name"]')?.value ?? null,
    saveSections: /Save sections/.test(text),
    customEditor: /Custom Overview Sections/.test(text),
    io: /Edit intake & output/.test(text),
    vitals: !!document.querySelector('[data-testid=overview-vitals-editor]'),
    medDialog: Array.from(document.querySelectorAll('h3')).some((h) => h.textContent === 'Add medication'),
  };
}, DRAFT);
/** Start recording commits where the header names `re` while any old-chart leftover is in the DOM. */
const armFlash = (page, re) => page.evaluate(([src, draft]) => {
  window.__flash = { commits: 0, bad: [] };
  const rx = new RegExp(src);
  const mo = new MutationObserver(() => {
    const h = document.querySelector('[data-testid=emr-patient-header]')?.textContent ?? '';
    if (!rx.test(h)) return;
    window.__flash.commits += 1;
    const text = document.body.innerText;
    const left = [];
    if (Array.from(document.querySelectorAll('input, textarea')).some((el) => el.value === draft)) left.push('draft');
    if (/Save sections|Custom Overview Sections/.test(text)) left.push('sections');
    if (/Edit intake & output/.test(text)) left.push('io');
    if (document.querySelector('[data-testid=overview-vitals-editor]')) left.push('vitals');
    if (left.length) window.__flash.bad.push(left.join('+'));
  });
  mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  window.__flashStop = () => mo.disconnect();
}, [re, DRAFT]);
const flash = (page) => page.evaluate(() => { window.__flashStop?.(); return window.__flash; });
async function openSuper(page) {
  await login(page, 'superadmin');
  await page.goto(`${APP}/emr`);
  await page.waitForSelector(`[data-testid=emr-patient-item][data-patient-id="${T201}"]`, { timeout: 20000 });
  await pick(page, T201);
  await waitHeader(page, 'T-201');
  await page.waitForSelector('input[placeholder="Lab name"]', { timeout: 15000 });
}
async function makeDrafts(page) {
  await page.fill('input[placeholder="Lab name"]', DRAFT);
  await page.getByRole('button', { name: 'Add custom section' }).click();
  await page.waitForSelector('text=Save sections', { timeout: 5000 });
}

await withContext("Connor repro (super admin): T-201 lab draft + Add custom section -> T-205", async (page) => {
  await openSuper(page);
  await makeDrafts(page);
  const before = await dom(page);
  check('setup: draft typed and Save sections shown on T-201', before.draft && before.saveSections, JSON.stringify(before));
  await armFlash(page, 'T-205');
  await pick(page, T205);
  await waitHeader(page, 'T-205');
  await sleep(1500);
  const after = await dom(page);
  const f = await flash(page);
  check('T-205 header; 201 lab text and Save sections gone', /T-205/.test(await header(page)) && !after.draft && !after.saveSections && !after.customEditor && after.labValue === '', JSON.stringify(after));
  check('no commit of T-205 ever showed 201 leftovers (MutationObserver, pre-paint)', f.commits > 0 && f.bad.length === 0, `commits=${f.commits} leftovers=${f.bad.slice(0, 3).join(',') || 'none'}`);
  // A -> B -> A
  await pick(page, T201);
  await waitHeader(page, 'T-201');
  await sleep(1000);
  const back = await dom(page);
  check('A->B->A: back on T-201 the old unsaved draft/sections are not resurrected', !back.draft && !back.saveSections && back.labValue === '', JSON.stringify(back));
});

await withContext('dialogs close on chart switch (super admin)', async (page) => {
  await openSuper(page);
  // I&O dialog
  await page.getByRole('button', { name: 'Edit intake/output' }).click();
  await page.waitForSelector('text=Edit intake & output', { timeout: 5000 });
  await armFlash(page, 'T-205');
  // The fixed overlay covers the sidebar for a real user; the switch here stands in for a direct-link/back navigation.
  await page.evaluate((id) => document.querySelector(`[data-testid=emr-patient-item][data-patient-id="${id}"]`).click(), T205);
  await waitHeader(page, 'T-205');
  await sleep(800);
  let d = await dom(page); let f = await flash(page);
  check('I&O dialog closed after switching to T-205', !d.io && f.bad.length === 0, `io=${d.io} leftovers=${f.bad.slice(0, 2).join(',') || 'none'} commits=${f.commits}`);
  await pick(page, T201);
  await waitHeader(page, 'T-201');
  await sleep(800);
  // medication dialog: only offered when the chart has active medications
  const med = page.getByRole('button', { name: 'Add medication' });
  if (await med.count()) {
    await med.first().click();
    await page.evaluate((id) => document.querySelector(`[data-testid=emr-patient-item][data-patient-id="${id}"]`).click(), T205);
    await waitHeader(page, 'T-205');
    await sleep(800);
    check('medication dialog closed after chart switch', !(await dom(page)).medDialog);
  } else info('medication dialog', 'T-201 has no active medications in the preview seed: button not offered (covered by component test)');
});

// Overview "Edit vitals" is enabled only for a room-linked chart (sidebar rows carry no room id): open T-201 by its room link.
await withContext('vitals editor closes on chart switch (super admin)', async (page) => {
  await login(page, 'superadmin');
  await page.goto(`${APP}/emr?roomId=53`);
  await waitHeader(page, 'T-201');
  await page.getByRole('button', { name: 'Edit vitals' }).click({ timeout: 10000 });
  await page.waitForSelector('[data-testid=overview-vitals-editor]', { timeout: 5000 });
  await armFlash(page, 'T-205');
  await page.evaluate((id) => document.querySelector(`[data-testid=emr-patient-item][data-patient-id="${id}"]`).click(), T205);
  await waitHeader(page, 'T-205');
  await sleep(800);
  const d = await dom(page); const f = await flash(page);
  check('vitals editor (opened on room-linked T-201) closed after switching to T-205', !d.vitals && f.bad.length === 0, `vitals=${d.vitals} leftovers=${f.bad.slice(0, 2).join(',') || 'none'} commits=${f.commits}`);
});

await withContext('same chart: tab switch keeps drafts (super admin)', async (page) => {
  await openSuper(page);
  await makeDrafts(page);
  await page.getByRole('tab', { name: 'Labs' }).click();
  await sleep(800);
  await page.getByRole('tab', { name: 'Overview' }).click();
  await sleep(800);
  const d = await dom(page);
  check('Overview -> Labs -> Overview on T-201 keeps lab draft and Save sections', d.draft && d.saveSections, JSON.stringify(d));
  await pick(page, T201); // same chart re-click: not an identity change
  await sleep(600);
  const d2 = await dom(page);
  check('re-clicking the open chart in the sidebar keeps the draft', d2.draft && d2.saveSections, JSON.stringify(d2));
});

// Late direct link vs sidebar choice: delay the link's chart read (rooms?...patient:patient_id(*)&id=eq.<room>).
async function lateLink(user, roomId, linkRe, pickId, pickRe) {
  await withContext(`late link ${user} room ${roomId}`, async (page) => {
    await login(page, user);
    let delayed = 0;
    await page.route((u) => /\/rest\/v1\/rooms$/.test(u.pathname) && decodeURIComponent(u.search).includes('patient:patient_id') && u.search.includes(`id=eq.${roomId}`), async (route) => {
      delayed += 1;
      await sleep(5000);
      return route.continue().catch(() => {});
    });
    await page.goto(`${APP}/emr?roomId=${roomId}`);
    await page.waitForSelector(`[data-testid=emr-patient-item][data-patient-id="${pickId}"]`, { timeout: 20000 });
    await pick(page, pickId);
    await waitHeader(page, pickRe);
    const seen = new Set(); const t0 = Date.now();
    while (Date.now() - t0 < 8000) { const h = await header(page); if (h) seen.add(h); await sleep(100); }
    const final = await header(page);
    check(`${user}: link roomId=${roomId} resolving ~5s after the sidebar pick does not override it`, delayed > 0 && new RegExp(pickRe).test(final) && ![...seen].some((h) => new RegExp(linkRe).test(h)), `delayed reads=${delayed} final="${final}" headers seen=${[...seen].join(' | ')}`);
  });
}
await lateLink('superadmin', 55, 'T-203', T205, 'T-205');
await lateLink('admin.a', 53, 'T-201', T205, 'T-205');

// Undelayed control: the direct link still opens when the user does not pick anything.
await withContext('direct link control', async (page) => {
  await login(page, 'superadmin');
  await page.goto(`${APP}/emr?roomId=55`);
  await waitHeader(page, 'T-203').catch(() => {});
  check('superadmin: direct link roomId=55 opens T-203 without a sidebar pick', /T-203/.test(await header(page)), await header(page));
});

check('no REST writes during the run', writes.length === 0, writes.slice(0, 3).join('; ') || 'none');
await browser.close();
