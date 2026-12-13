// ISOLATED p88notes PREVIEW ONLY. Browser QA for EMR opening notes against the disposable notes-db stack (synthetic data).
// Usage: BARE=1 bash reset.sh && PW_CORE=<path to playwright-core> node ui-qa.mjs <accounts.json> <outDir> [baseUrl]
// Flow: Super Admin authors stage B -> readback after reload -> stage A independent -> learner read-only view (expand +
// full view) -> past vs new attempt -> edit after start does not change the started attempt. Never prints passwords.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const [accountsPath, outDir, baseArg] = process.argv.slice(2);
const BASE = (baseArg ?? 'https://skribert.tail12cdf0.ts.net/p88notes').replace(/\/$/, '');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright-core');
const accounts = JSON.parse(fs.readFileSync(accountsPath, 'utf8')).users;
const acct = (tag) => accounts.find((u) => u.email.includes(tag));
fs.mkdirSync(outDir, { recursive: true });
const results = [];
const check = (name, pass, detail = '') => { results.push({ name, pass: Boolean(pass), detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, 160)}` : ''}`); };
const shot = (page, name) => page.screenshot({ path: path.join(outDir, `${name}.png`), fullPage: true });
const psql = (sql) => execFileSync('docker', ['exec', '-i', 'notes-db', 'psql', '-qtA', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-c', sql], { encoding: 'utf8' }).trim();
const start = (id) => psql(`update public.student_room_assignments set status = 'in_progress' where id = '${id}'`);

const S1 = '5c880000-0000-4000-8000-000000000001', P1 = '9b880000-0000-4000-8000-000000000001';
const ATT = { old: 'a8800000-0000-4000-8000-0000000000f0', a1: 'a8800000-0000-4000-8000-0000000000a1', a2: 'a8800000-0000-4000-8000-0000000000a2', b1: 'a8800000-0000-4000-8000-0000000000b1' };

let lastPage = null;
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
try {
  async function login(tag) {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(25000);
    lastPage = page;
    const u = acct(tag);
    for (let attempt = 1; ; attempt += 1) {
      try {
        await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
        await page.fill('input[type="email"]', u.email);
        await page.fill('input[type="password"]', u.password);
        await Promise.all([page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000, waitUntil: 'commit' }), page.click('button[type="submit"]')]);
        return { ctx, page };
      } catch (error) { if (attempt >= 3) throw error; }
    }
  }
  const openNotes = async (page, query) => {
    lastPage = page;
    await page.goto(`${BASE}/emr?${query}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('tab', { name: /Notes/ }).first().click();
  };
  const authoring = async (page, room) => {
    await openNotes(page, `roomId=${room}&patientId=${P1}`);
    await page.getByTestId('opening-notes-authoring').waitFor();
    await page.getByTestId('opening-notes-school').selectOption(S1);
    await page.getByTestId('opening-notes-editor').waitFor();
  };
  const fill = async (editor, title, body) => {
    await editor.getByLabel('Title').fill(title);
    await editor.getByLabel('Note text').fill(body);
  };
  const savedVersion = (page) => page.getByTestId('opening-notes-saved-version').textContent();

  // 1. Super Admin authors stage B (room 4102): opening Nursing note + completed earlier entry + plan-only entry.
  const sa = await login('superadmin');
  await authoring(sa.page, 4102);
  check('stage B starts empty', /none yet/.test(await savedVersion(sa.page)));
  await sa.page.getByTestId('opening-notes-start').click();
  await fill(sa.page.getByTestId('opening-entry-editor-opening'), 'SYNTHETIC opening B v1', 'PLACEHOLDER synthetic opening text for stage B.');
  await sa.page.getByTestId('opening-notes-add-earlier').click();
  await fill(sa.page.getByTestId('opening-entry-editor-earlier').nth(0), 'SYNTHETIC completed entry', 'PLACEHOLDER synthetic completed entry text.');
  await sa.page.getByTestId('opening-notes-add-earlier').click();
  const plan = sa.page.getByTestId('opening-entry-editor-earlier').nth(1);
  await fill(plan, 'SYNTHETIC plan entry', 'PLACEHOLDER synthetic plan text.');
  await plan.getByLabel('Plan only').check();
  await sa.page.getByTestId('opening-notes-save').click();
  const saved = await sa.page.getByTestId('opening-notes-saved').textContent();
  check('save confirmed by fresh readback (version 1)', /Saved version 1 \(read back/.test(saved), saved);
  check('learner preview keeps the plan in its own section', (await sa.page.getByTestId('opening-notes-plans').textContent()).includes('SYNTHETIC plan entry'));
  await shot(sa.page, '1-superadmin-saved-stage-b');

  // 2. Readback after a full reload.
  await authoring(sa.page, 4102);
  check('reload shows saved version 1', /Saved version: 1/.test(await savedVersion(sa.page)));
  check('reload shows the saved opening title', (await sa.page.getByTestId('opening-entry-editor-opening').getByLabel('Title').inputValue()) === 'SYNTHETIC opening B v1');
  check('reload keeps the plan flag', await sa.page.getByTestId('opening-entry-editor-earlier').nth(1).getByLabel('Plan only').isChecked());

  // 3. Stage A (room 4101, same patient) is independent.
  await authoring(sa.page, 4101);
  check('stage A (same patient) has no notes from stage B', /none yet/.test(await savedVersion(sa.page)));
  await sa.page.getByTestId('opening-notes-start').click();
  await fill(sa.page.getByTestId('opening-entry-editor-opening'), 'SYNTHETIC opening A v1', 'PLACEHOLDER synthetic opening text for stage A.');
  await sa.page.getByTestId('opening-notes-save').click();
  check('stage A save confirmed', /Saved version 1/.test(await sa.page.getByTestId('opening-notes-saved').textContent()));
  await authoring(sa.page, 4102);
  check('stage B unchanged after stage A save', (await sa.page.getByTestId('opening-entry-editor-opening').getByLabel('Title').inputValue()) === 'SYNTHETIC opening B v1');

  // 4. New attempts start now (Case Start freezes the current set).
  start(ATT.a1); start(ATT.a2);

  const learnerView = async (page, assignmentId, room) => {
    await openNotes(page, `assignmentId=${assignmentId}&roomId=${room}`);
    const view = page.getByTestId('opening-notes-view');
    await view.waitFor();
    return view;
  };
  const lr = await login('testuser.a');
  let view = await learnerView(lr.page, ATT.a1, 4102);
  const text = await view.textContent();
  check('learner sees the stage B set', text.includes('SYNTHETIC opening B v1') && text.includes('SYNTHETIC plan entry'));
  check('learner view has no inputs or save buttons', (await view.locator('input, textarea, select').count()) === 0 && (await view.getByRole('button', { name: /save|edit|delete|remove/i }).count()) === 0);
  check('learner page has no authoring card', (await lr.page.getByTestId('opening-notes-authoring').count()) === 0);
  check('plan shown apart, labelled not done', (await view.getByTestId('opening-notes-plans').textContent()).includes('Plan — not yet done'));
  const done = view.getByTestId('opening-note-completed').first();
  check('completed entry collapsed by default', !(await done.textContent()).includes('PLACEHOLDER synthetic completed entry text.'));
  await done.getByRole('button').click();
  check('completed entry expands in place', (await done.textContent()).includes('PLACEHOLDER synthetic completed entry text.'));
  await view.getByRole('button', { name: /Open full view/ }).click();
  const dialog = lr.page.getByRole('dialog');
  await dialog.waitFor();
  const box = await dialog.boundingBox();
  check('full view is a large dialog with every entry expanded', box.width > 900 && (await dialog.textContent()).includes('PLACEHOLDER synthetic plan text.'), `${Math.round(box.width)}px`);
  check('full view is read-only', (await dialog.locator('input, textarea, select').count()) === 0);
  await shot(lr.page, '2-learner-full-view');
  await lr.page.keyboard.press('Escape');

  view = await learnerView(lr.page, ATT.a2, 4101);
  const aText = await view.textContent();
  check('learner stage A attempt shows only stage A notes', aText.includes('SYNTHETIC opening A v1') && !aText.includes('SYNTHETIC opening B v1'));
  view = await learnerView(lr.page, ATT.old, 4102);
  check('past (completed) attempt unchanged: no opening notes', (await view.textContent()).includes('No opening notes'));
  await shot(lr.page, '3-learner-past-attempt');

  // 5. Super Admin edits stage B after a1 started: a1 keeps v1, a new attempt gets v2.
  await authoring(sa.page, 4102);
  await sa.page.getByTestId('opening-entry-editor-opening').getByLabel('Title').fill('SYNTHETIC opening B v2');
  await sa.page.getByTestId('opening-notes-save').click();
  check('stage B edit saved as version 2', /Saved version 2/.test(await sa.page.getByTestId('opening-notes-saved').textContent()));
  view = await learnerView(lr.page, ATT.a1, 4102);
  const a1Text = await view.textContent();
  check('started attempt still shows v1 after the edit', a1Text.includes('SYNTHETIC opening B v1') && !a1Text.includes('v2'));
  start(ATT.b1);
  const lb = await login('learner.b');
  view = await learnerView(lb.page, ATT.b1, 4102);
  check('new attempt started after the edit shows v2', (await view.textContent()).includes('SYNTHETIC opening B v2'));
  await shot(lb.page, '4-learner-new-attempt-v2');
  for (const c of [sa.ctx, lr.ctx, lb.ctx]) await c.close();
} catch (error) {
  if (lastPage) await shot(lastPage, 'error').catch(() => {});
  check('flow completed without error', false, error instanceof Error ? error.message.split('\n')[0] : String(error));
} finally {
  await browser.close();
}
const pass = results.filter((r) => r.pass).length;
console.log(`\n${pass}/${results.length} passed`);
fs.writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(results, null, 1));
process.exit(pass === results.length ? 0 : 1);
