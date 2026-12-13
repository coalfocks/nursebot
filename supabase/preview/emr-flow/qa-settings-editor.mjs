// QA for the Super Admin monitoring SETTINGS EDITOR on the p85mon isolated preview (synthetic only, NON-destructive:
// no reset, no deletes). Every editor save here creates a new settings version on room 2005 (SYN-LD05A); the script ends
// by saving the original config back, so the final config equals the starting config (only the version number grows).
// Usage: ACCOUNTS=~/p85mon-backend/accounts.json node qa-settings-editor.mjs https://<host>/p85mon [groups e.g. A,B,C]
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');

const BASE = process.argv[2].replace(/\/+$/, ''); const API = `${BASE}/api`;
const GROUPS = (process.argv[3] ?? 'REPRO').split(',');
const acc = JSON.parse(fs.readFileSync(process.env.ACCOUNTS));
const user = (frag) => acc.users.find((u) => u.email.includes(frag));
const ROOM = 2005, ROOM_B = 2006, LABEL_A = 'SYN-LD05A', LABEL_B = 'SYN-NOMON';
let failed = 0; const results = [];
const ok = (name, cond, detail = '') => { results.push({ name, ok: !!cond }); if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function login(u) {
  const r = await fetch(`${API}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) });
  return (await r.json()).access_token;
}
async function mon(token, path, body, method) {
  const r = await fetch(`${API}/monitoring/v1${path}`, { method: method ?? (body === undefined ? 'GET' : 'POST'), headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json };
}
const SA = user('superadmin');
const saTok = await login(SA);
const get = async () => (await mon(saTok, `/rooms/${ROOM}/config`)).json;
const put = (config, expectedVersion) => mon(saTok, `/rooms/${ROOM}/config`, { config, expectedVersion }, 'PUT');
const start = await get();
const ORIGINAL = structuredClone(start.config);
const createdVersions = [];
console.log(`start: room ${ROOM} version ${start.version}`);

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
async function saPage(u = SA) {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  page.on('dialog', (d) => { page.__dialogs = (page.__dialogs ?? 0) + 1; (page.__dialogAnswer ?? true) ? d.accept() : d.dismiss(); });
  await page.goto(`${BASE}/login`); await page.fill('#email', u.email); await page.fill('#password', u.password); await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20000 });
  return { ctx, page };
}
const tab = (page, label) => page.getByRole('tab', { name: new RegExp(label) });
const seedInput = (page) => page.getByLabel(/Seed \(same seed/);
const saveBtn = (page) => page.getByRole('button', { name: 'Save stage' });
const configPath = new RegExp(`/monitoring/v1/rooms/${ROOM}/config$`);
const pathFor = (room) => new RegExp(`/monitoring/v1/rooms/${room}/config$`);

try {
  if (GROUPS.includes('REPRO') || GROUPS.includes('A')) {
    // A: delayed A -> B -> A read. The FIRST read of room A is held in the browser; meanwhile another editor saves v+1;
    // the held read is released after the second A read has filled the draft.
    for (const order of ['A>B>A', 'A>B>A rapid']) {
      const before = await get();
      const { ctx, page } = await saPage();
      let release; const held = new Promise((r) => { release = r; }); let first = true;
      await page.route(configPath, async (route) => {
        if (route.request().method() === 'GET' && first) { first = false; await held; return route.continue(); }
        return route.continue();
      });
      await page.goto(`${BASE}/superadmin/monitoring`);
      await tab(page, LABEL_A).waitFor();
      await tab(page, LABEL_B).click(); await sleep(order.includes('rapid') ? 50 : 800);
      if (order.includes('rapid')) { await tab(page, LABEL_A).click(); await tab(page, LABEL_B).click(); await sleep(50); }
      await tab(page, LABEL_A).click();
      await seedInput(page).waitFor({ timeout: 15000 });
      // Another editor (API, same Super Admin) saves a newer version that changes maternal variability.
      const other = structuredClone(before.config); other.maternal.variabilityBpm = before.config.maternal.variabilityBpm === 7 ? 8 : 7;
      const r = await put(other, before.version); createdVersions.push(r.json?.version); const otherVersion = r.json?.version;
      release(); await sleep(2000); // the stale read now completes, reading the NEWER version
      // The user edits the (older) draft and saves.
      const seed = Number(await seedInput(page).inputValue()); await seedInput(page).fill(String(seed + 1));
      const reqs = []; page.on('request', (q) => { if (q.method() === 'PUT' && configPath.test(q.url())) reqs.push(JSON.parse(q.postData())); });
      await saveBtn(page).click(); await sleep(2500);
      const after = await get();
      const lost = after.config.maternal.variabilityBpm !== other.maternal.variabilityBpm;
      console.log(`  [${order}] other editor saved v${otherVersion}; UI PUT expectedVersion=${reqs[0]?.expectedVersion}; server now v${after.version}; other editor's change ${lost ? 'OVERWRITTEN (lost update)' : 'kept'}`);
      if (after.version > otherVersion) createdVersions.push(after.version);
      ok(`A ${order}: stale read does not overwrite the draft base; newer server version is not overwritten`, !lost && after.version === otherVersion);
      if (!lost) {
        const body = await page.textContent('body');
        ok(`A ${order}: conflict is shown and the draft is kept`, /changed by someone else|newer version/i.test(body) && Number(await seedInput(page).inputValue()) === seed + 1);
      }
      // restore the original config
      const cur = await get(); const back = await put(ORIGINAL, cur.version); createdVersions.push(back.json?.version);
      await ctx.close();
    }
  }

  if (GROUPS.includes('B')) {
    // B: two Super Admin sessions open the same version; editor 1 saves; editor 2 saves -> 409, draft kept, no overwrite.
    const before = await get();
    const e1 = await saPage(); const e2 = await saPage();
    for (const { page } of [e1, e2]) { await page.goto(`${BASE}/superadmin/monitoring`); await seedInput(page).waitFor({ timeout: 15000 }); }
    const s0 = Number(await seedInput(e1.page).inputValue());
    await seedInput(e1.page).fill(String(s0 + 1)); await saveBtn(e1.page).click();
    await e1.page.getByText(new RegExp(`Saved as version ${before.version + 1}\\. Applies to new attempts only`)).waitFor({ timeout: 10000 });
    createdVersions.push(before.version + 1);
    await seedInput(e2.page).fill(String(s0 + 2)); await saveBtn(e2.page).click();
    await e2.page.getByTestId('save-conflict').waitFor({ timeout: 10000 });
    const mid = await get();
    ok('B second editor on a stale version gets a conflict; server keeps editor 1', mid.version === before.version + 1 && mid.config.seed === s0 + 1);
    ok('B conflict keeps editor 2 draft visible', Number(await seedInput(e2.page).inputValue()) === s0 + 2);
    await e2.page.getByTestId('conflict-server').waitFor({ timeout: 5000 });
    ok('B conflict shows server version', (await e2.page.getByTestId('conflict-server').textContent()).includes(`version ${before.version + 1}`));
    e2.page.__dialogAnswer = false; await e2.page.getByRole('button', { name: /Reload server version/ }).click(); await sleep(800);
    ok('B declining the reload keeps the draft', Number(await seedInput(e2.page).inputValue()) === s0 + 2);
    e2.page.__dialogAnswer = true; await e2.page.getByRole('button', { name: /Reload server version/ }).click(); await sleep(1500);
    ok('B confirmed reload shows the server version', Number(await seedInput(e2.page).inputValue()) === s0 + 1 && (await e2.page.getByTestId('editing-version').textContent()) === String(before.version + 1));
    // Simultaneous saves from both editors on the same base: exactly one wins.
    for (const { page } of [e1, e2]) { await page.reload(); await seedInput(page).waitFor({ timeout: 15000 }); }
    await seedInput(e1.page).fill(String(s0 + 3)); await seedInput(e2.page).fill(String(s0 + 4));
    const puts = []; for (const { page } of [e1, e2]) page.on('response', (r) => { if (r.request().method() === 'PUT' && configPath.test(r.url())) puts.push(r.status()); });
    await Promise.all([saveBtn(e1.page).click(), saveBtn(e2.page).click()]); await sleep(2500);
    ok('B simultaneous saves: one 200, one 409', puts.sort().join(',') === '200,409', puts.join(','));
    createdVersions.push((await get()).version);
    // Double click: one request.
    await e1.page.reload(); await seedInput(e1.page).waitFor({ timeout: 15000 });
    const n0 = puts.length; await seedInput(e1.page).fill(String(s0 + 5)); await saveBtn(e1.page).dblclick(); await sleep(2500);
    ok('B double click sends one save', puts.length - n0 === 1, `${puts.length - n0} PUTs`);
    createdVersions.push((await get()).version);
    // C: save -> reload -> persisted; label + wording present.
    const cur = await get();
    await e1.page.reload(); await seedInput(e1.page).waitFor({ timeout: 15000 });
    ok('C after reload the editor shows the saved config and version', Number(await seedInput(e1.page).inputValue()) === cur.config.seed && (await e1.page.getByTestId('editing-version').textContent()) === String(cur.version));
    ok('C label names the room and version', /Editing Room SYN-LD05A · saved settings version/.test(await e1.page.getByTestId('editing-label').textContent()));
    ok('C frozen-at-Case-Start wording', /frozen at Case Start for each attempt\. Saving applies to new attempts only/.test(await e1.page.getByTestId('frozen-note').textContent()));
    // D: network failure and 500 on save keep the draft; retry succeeds.
    let mode = 'abort';
    await e1.page.route(configPath, (route) => {
      if (route.request().method() !== 'PUT' || mode === 'pass') return route.continue();
      if (mode === 'abort') return route.abort('failed');
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'server_error', message: 'Something went wrong.' }) });
    });
    await seedInput(e1.page).fill(String(s0 + 6)); await saveBtn(e1.page).click(); await sleep(1200);
    ok('D network failure keeps the draft', /Not saved:/.test(await e1.page.textContent('body')) && Number(await seedInput(e1.page).inputValue()) === s0 + 6);
    mode = '500'; await saveBtn(e1.page).click(); await sleep(1200);
    ok('D 500 keeps the draft', /Not saved: Something went wrong/.test(await e1.page.textContent('body')) && Number(await seedInput(e1.page).inputValue()) === s0 + 6);
    mode = 'pass'; await saveBtn(e1.page).click(); await sleep(1500);
    const afterD = await get(); ok('D retry saves', afterD.config.seed === s0 + 6); createdVersions.push(afterD.version);
    // E: dirty switch asks; declining keeps the draft.
    await seedInput(e1.page).fill(String(s0 + 7)); e1.page.__dialogs = 0; e1.page.__dialogAnswer = false;
    await tab(e1.page, LABEL_B).click(); await sleep(500);
    ok('E dirty room switch asks and declining keeps the draft', e1.page.__dialogs === 1 && Number(await seedInput(e1.page).inputValue()) === s0 + 7);
    e1.page.__dialogAnswer = true;
    await e1.ctx.close(); await e2.ctx.close();
    const r = await put(ORIGINAL, (await get()).version); createdVersions.push(r.json?.version);
  }

  if (GROUPS.includes('G')) {
    const roles = { 'test_user': user('testuser.a'), 'learner B': user('learner.b'), 'learner C': user('learner.c'), 'school-1 admin': user('admin.school1'), 'school-2 admin': user('admin.school2') };
    const cur = await get();
    for (const [name, u] of Object.entries({ ...roles, anon: null })) {
      const t = u ? await login(u) : null;
      const g = await mon(t, `/rooms/${ROOM}/config`); const p = await mon(t, `/rooms/${ROOM}/config`, { config: ORIGINAL, expectedVersion: cur.version }, 'PUT'); const l = await mon(t, '/rooms');
      ok(`G ${name}: read/save/list settings denied`, [g.status, p.status, l.status].every((x) => x === 401 || x === 403), `${g.status}/${p.status}/${l.status}`);
    }
    ok('G no save landed from denied roles', (await get()).version === cur.version);
    for (const [name, u] of Object.entries(roles)) {
      const { ctx, page } = await saPage(u); await page.goto(`${BASE}/superadmin/monitoring`); await sleep(2500);
      ok(`G ${name}: UI does not render the editor`, (await page.getByLabel(/Seed \(same seed/).count()) === 0 && !/Monitoring settings by room/.test(await page.textContent('body')), new URL(page.url()).pathname);
      await ctx.close();
    }
    ok('G Super Admin signs in and reads settings', (await mon(saTok, `/rooms/${ROOM}/config`)).status === 200);
  }
} finally {
  await browser.close();
  const end = await get();
  console.log(`end: room ${ROOM} version ${end.version}; config equals original: ${JSON.stringify(end.config) === JSON.stringify(ORIGINAL)}; versions created: ${createdVersions.filter(Boolean).join(', ')}`);
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
