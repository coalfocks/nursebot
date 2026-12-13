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
} finally {
  await browser.close();
  const end = await get();
  console.log(`end: room ${ROOM} version ${end.version}; config equals original: ${JSON.stringify(end.config) === JSON.stringify(ORIGINAL)}; versions created: ${createdVersions.filter(Boolean).join(', ')}`);
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exitCode = failed ? 1 : 0;
}
