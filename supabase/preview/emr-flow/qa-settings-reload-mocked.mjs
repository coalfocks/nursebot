// Playwright QA for the Super Admin monitoring settings editor: "Reload server version" after a save conflict (409).
// MOCKED NETWORK ONLY — nothing here can create a settings version or touch an attempt on p85mon:
//  - the page's HTML/JS is served from a LOCAL build dir (DIST) at the p85mon origin (so the app's baked same-origin API URLs work);
//  - every /monitoring/v1/* call is answered by an in-memory compare-and-set server for two SCRATCH rooms (9001/9002);
//  - /auth/v1/token (the preview's stateless synthetic login) and other GETs pass through; ANY other non-GET is aborted
//    and counted (must be 0).
// Usage: ACCOUNTS=~/p85mon-backend/accounts.json DIST=<build dir> TEMPLATE=<config json> node qa-settings-reload-mocked.mjs https://<host>/p85mon
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');

const BASE = process.argv[2].replace(/\/+$/, ''); const MOUNT = new URL(BASE).pathname; const ORIGIN = new URL(BASE).origin;
const DIST = path.resolve(process.env.DIST); const TEMPLATE = JSON.parse(fs.readFileSync(process.env.TEMPLATE, 'utf8'));
const acc = JSON.parse(fs.readFileSync(process.env.ACCOUNTS)); const SA = acc.users.find((u) => u.email.includes('superadmin'));
let failed = 0; const results = []; const blockedWrites = [];
const ok = (name, cond, detail = '') => { results.push({ name, ok: !!cond }); if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json', '.mjs': 'text/javascript' };

/** Scratch compare-and-set server. `plan[room]` controls the next GETs: 'hold' (returns a release fn), 500, or 'abort'. */
function scratchServer() {
  const rows = { 9001: { config: { ...structuredClone(TEMPLATE), seed: 22 }, version: 2 }, 9002: { config: { ...structuredClone(TEMPLATE), seed: 2 }, version: 5 } };
  const plan = { 9001: [], 9002: [] }; const log = []; const held = [];
  const handle = async (route) => {
    const req = route.request(); const u = new URL(req.url()); const p = u.pathname.replace(/^.*\/monitoring\/v1/, '');
    const json = (status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/rooms' && req.method() === 'GET') return json(200, [9001, 9002].map((id) => ({ room_id: id, room_number: id === 9001 ? 'SCRATCH-A' : 'SCRATCH-B', has_config: true, config_version: rows[id].version, enabled: true })));
    if (p.startsWith('/harness/') && req.method() === 'GET') return json(200, []);
    const m = p.match(/^\/rooms\/(\d+)\/config$/);
    if (m && req.method() === 'GET') {
      const id = Number(m[1]); const step = plan[id].shift(); log.push({ method: 'GET', id, step: step ?? 'ok' });
      if (step === 'hold') await new Promise((r) => held.push(r));
      if (step === 500) return json(500, { message: 'Something went wrong.' });
      if (step === 'abort') return route.abort('failed');
      return json(200, structuredClone(rows[id])); // read when answered: the CURRENT state
    }
    if (m && req.method() === 'PUT') {
      const id = Number(m[1]); const body = req.postDataJSON(); log.push({ method: 'PUT', id, expectedVersion: body.expectedVersion, seed: body.config?.seed });
      if (rows[id].version !== body.expectedVersion) return json(409, { message: 'This room was changed by someone else. Reload and try again.', version: rows[id].version });
      rows[id] = { config: body.config, version: rows[id].version + 1 }; return json(200, { version: rows[id].version });
    }
    blockedWrites.push(`${req.method()} ${u.pathname}`); return route.abort('blockedbyclient');
  };
  return { rows, plan, log, held, handle };
}

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
async function editor(srv) {
  const ctx = await browser.newContext();
  await ctx.route((url) => url.href.startsWith(`${ORIGIN}${MOUNT}/`) || url.href === `${ORIGIN}${MOUNT}`, async (route) => {
    const req = route.request(); let p = new URL(req.url()).pathname.slice(MOUNT.length) || '/';
    if (p.startsWith('/api/monitoring/v1')) return srv.handle(route);
    if (p.startsWith('/api/')) {
      if (req.method() === 'GET' || p === '/api/auth/v1/token' || p === '/api/auth/v1/logout' || req.method() === 'OPTIONS' || req.method() === 'HEAD') return route.continue();
      blockedWrites.push(`${req.method()} ${p}`); return route.abort('blockedbyclient');
    }
    let file = path.join(DIST, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!file.startsWith(DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
    return route.fulfill({ status: 200, contentType: types[path.extname(file)] ?? 'application/octet-stream', body: fs.readFileSync(file) });
  });
  const page = await ctx.newPage(); page.__dialogs = [];
  page.on('dialog', (d) => { page.__dialogs.push(d.type()); if (d.type() === 'beforeunload') return d.dismiss(); return (page.__dialogAnswer ?? true) ? d.accept() : d.dismiss(); });
  await page.goto(`${BASE}/login`); await page.fill('#email', SA.email); await page.fill('#password', SA.password); await page.click('button[type="submit"]');
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 20000 });
  await page.goto(`${BASE}/superadmin/monitoring`); await page.getByLabel(/Seed \(same seed/).waitFor({ timeout: 20000 });
  return { ctx, page };
}
const seed = (page) => page.getByLabel(/Seed \(same seed/);
const version = async (page) => (await page.getByTestId('editing-version').textContent()).trim();
const state = (page) => page.getByTestId('editor-state').getAttribute('data-state', { timeout: 500 }).catch(() => null); // null on builds without the state marker
const reloadBtn = (page) => page.getByRole('button', { name: /reload(ing)? server version/i });
const saveBtn = (page) => page.getByRole('button', { name: 'Save stage' });
const until = async (fn, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(100); } return false; };

/** Editor 2 opens SCRATCH-A v2 (seed 22); editor 1 saves 11 -> v3 through the same CAS server; editor 2 edits and saves: 409. */
async function twoEditorConflict(srv, e2draft = '23') {
  const e1 = await editor(srv); const e2 = await editor(srv);
  await seed(e1.page).fill('11'); await saveBtn(e1.page).click(); await e1.page.getByText(/Saved as version 3/).waitFor();
  await e1.ctx.close();
  await seed(e2.page).fill(e2draft); await saveBtn(e2.page).click();
  await e2.page.getByTestId('save-conflict').waitFor();
  await e2.page.getByTestId('conflict-server').waitFor();
  return e2;
}

const scenario = async (name, fn) => { try { await fn(); } catch (e) { failed++; console.log(`FAIL ${name} exception: ${String(e?.message ?? e).split('\n')[0]}`); } };
try {
  await scenario('A1', async () => { // Regression A1: reload GET delayed; typing 33 is impossible; then the server version (11, v3) loads.
    const srv = scratchServer(); const { ctx, page } = await twoEditorConflict(srv);
    ok('A1 setup: 409 kept draft 23 at version 2', (await seed(page).inputValue()) === '23' && (await version(page)) === '2', JSON.stringify(srv.log.filter((l) => l.method === 'PUT')));
    srv.plan[9001].push('hold');
    await reloadBtn(page).click();
    await until(() => srv.held.length === 1);
    ok('A1 reloading state + locked input', (await state(page)) === 'reloading' && (await seed(page).isDisabled()) && !(await seed(page).isEditable()));
    // Try hard to type 33: click into the field, press keys on it, and type on the keyboard.
    await seed(page).click({ timeout: 1500 }).catch(() => {}); await seed(page).pressSequentially('33', { timeout: 1500 }).catch(() => {}); await page.keyboard.type('33');
    const during = await seed(page).inputValue();
    ok('A1 typing 33 impossible during reload (value unchanged)', during === '23', `value during reload: ${during}`);
    const getsBefore = srv.log.filter((l) => l.method === 'GET').length;
    ok('A1 second reload click disabled (single-flight)', await reloadBtn(page).isDisabled());
    ok('A1 room tab disabled during reload', await page.getByRole('tab', { name: /SCRATCH-B/ }).isDisabled());
    srv.held.shift()();
    ok('A1 after release: server version 11 at v3 shown, unlocked, idle', await until(async () => (await seed(page).inputValue()) === '11' && (await version(page)) === '3' && !(await seed(page).isDisabled()) && (await state(page)) === 'idle'));
    ok('A1 exactly one reload GET', srv.log.filter((l) => l.method === 'GET').length === getsBefore);
    await seed(page).fill('12'); await saveBtn(page).click(); await page.getByText(/Saved as version 4/).waitFor();
    ok('A1 next save based on v3', srv.log.filter((l) => l.method === 'PUT').at(-1).expectedVersion === 3);
    await ctx.close();
  });
  await scenario('A2', async () => { // Regression A2 (defense in depth): a programmatic change during the delayed reload is kept; server version only announced.
    const srv = scratchServer(); const { ctx, page } = await twoEditorConflict(srv);
    srv.plan[9001].push('hold'); await reloadBtn(page).click(); await until(() => srv.held.length === 1);
    await seed(page).evaluate((el) => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, '33'); el.dispatchEvent(new Event('input', { bubbles: true })); });
    ok('A2 programmatic edit landed (33)', (await seed(page).inputValue()) === '33');
    srv.held.shift()();
    await page.getByTestId('server-newer-notice').waitFor({ timeout: 8000 }).catch(() => {});
    const notice = await page.getByTestId('server-newer-notice').textContent().catch(() => '');
    ok('A2 draft 33 kept, base still v2, conflict kept, notice "server has version 3"', (await seed(page).inputValue()) === '33' && (await version(page)) === '2' && (await page.getByTestId('save-conflict').isVisible()) && /server has version 3/i.test(notice), notice);
    await saveBtn(page).click(); await until(() => srv.log.filter((l) => l.method === 'PUT').length === 3);
    const put = srv.log.filter((l) => l.method === 'PUT').at(-1);
    ok('A2 save from kept draft sends base 2 and is refused; server keeps v3/11', put.expectedVersion === 2 && srv.rows[9001].version === 3 && srv.rows[9001].config.seed === 11, JSON.stringify(put));
    await ctx.close();
  });
  await scenario('B', async () => { // Regression B: reload 500 then network abort; draft/conflict/base kept; Discard can't restore v2; save still 409; retry works.
    const srv = scratchServer(); const { ctx, page } = await twoEditorConflict(srv);
    srv.plan[9001].push(500); await reloadBtn(page).click();
    await page.getByTestId('reload-error').waitFor();
    ok('B 500: draft 23, base v2, conflict kept, reload-failed', (await seed(page).inputValue()) === '23' && (await version(page)) === '2' && (await page.getByTestId('save-conflict').isVisible()) && (await state(page)) === 'reload-failed');
    ok('B Discard disabled while base is stale', await page.getByRole('button', { name: /Discard changes/ }).isDisabled());
    await page.getByRole('button', { name: /Discard changes/ }).click({ force: true }).catch(() => {});
    ok('B forced Discard click restores nothing', (await seed(page).inputValue()) === '23' && (await version(page)) === '2');
    await saveBtn(page).click(); await until(() => srv.log.filter((l) => l.method === 'PUT').length === 3);
    ok('B save from preserved draft sends old base 2 -> 409, server untouched', srv.log.filter((l) => l.method === 'PUT').at(-1).expectedVersion === 2 && srv.rows[9001].version === 3 && srv.rows[9001].config.seed === 11);
    srv.plan[9001].push('abort'); await page.getByTestId('save-conflict').waitFor(); await reloadBtn(page).click();
    ok('B network abort: still failed, still kept', await until(async () => (await state(page)) === 'reload-failed' && (await seed(page).inputValue()) === '23' && (await version(page)) === '2'));
    await reloadBtn(page).click();
    ok('B retry succeeds: 11 at v3', await until(async () => (await seed(page).inputValue()) === '11' && (await version(page)) === '3' && (await state(page)) === 'idle'));
    await seed(page).fill('44'); await page.getByRole('button', { name: /Discard changes/ }).click();
    ok('B Discard now returns to last loaded server pair (11, v3)', (await seed(page).inputValue()) === '11' && (await version(page)) === '3');
    await seed(page).fill('45'); await saveBtn(page).click(); await page.getByText(/Saved as version 4/).waitFor();
    ok('B next save uses base 3', srv.log.filter((l) => l.method === 'PUT').at(-1).expectedVersion === 3);
    await ctx.close();
  });
  await scenario('G', async () => { // Guards: tab close during reload asks (beforeunload); late answer after the page moved on is harmless.
    const srv = scratchServer(); const { ctx, page } = await twoEditorConflict(srv);
    srv.plan[9001].push('hold'); await reloadBtn(page).click(); await until(() => srv.held.length === 1);
    await page.close({ runBeforeUnload: true }); await sleep(800);
    ok('G tab close during reload asks first (beforeunload dialog)', page.__dialogs.includes('beforeunload') && !page.isClosed());
    srv.held.shift()();
    ok('G after release: loaded', await until(async () => (await seed(page).inputValue()) === '11'));
    await ctx.close();
  });
  ok('no writes escaped the mock (aborted non-GET outside /monitoring mock)', blockedWrites.length === 0, blockedWrites.join(', '));
} catch (e) { failed++; console.log('FAIL exception', e?.stack ?? e); }
finally { await browser.close(); }
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
