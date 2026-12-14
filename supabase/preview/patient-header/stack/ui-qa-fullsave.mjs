// Headless-Chrome QA of the PR 91 nurse-context merge fix on the p90hdr preview (synthetic data only; one flow per run).
// Usage: FLOW=create|edit|repeat|casebuilder node ui-qa-fullsave.mjs <app-url>
// Reads results back from the isolated hdr-db container (read-only selects). Credentials come from the backend dir and are
// never printed.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP] = process.argv.slice(2);
const FLOW = process.env.FLOW ?? 'create';
const B = process.env.HOME + '/p90hdr-backend';
const accounts = JSON.parse(fs.readFileSync(B + '/accounts.json'));
const admin = accounts.users.find((u) => u.email.includes('superadmin'));
const SCHOOL = '5c900000-0000-4000-8000-000000000001';
const MARKER = '[AUTHORED HOSPITAL COURSE]';
const sql = (q) => execFileSync('docker', ['exec', 'hdr-db', 'psql', '-U', 'postgres', '-tA', '-c', q], { encoding: 'utf8' }).trim();
const roomRow = (num) => JSON.parse(sql(`select coalesce(json_agg(json_build_object('id', r.id, 'nurse_context', r.nurse_context, 'context', r.context,
  'objective', r.objective, 'patient_id', r.patient_id, 'code_status', p.code_status, 'code_status_is_null', p.code_status is null))::text, '[]')
  from rooms r left join patients p on p.id = r.patient_id where r.room_number = '${num.replace(/'/g, "''")}'`))[0] ?? null;
const markers = (t) => String(t ?? '').split('\n').filter((l) => l.trim() === MARKER).length;
const summary = (r) => r && ({ id: r.id, objective: r.objective, code_status: r.code_status, code_status_is_null: r.code_status_is_null,
  nurse_len: r.nurse_context?.length, nurse_head: r.nurse_context?.slice(0, 80), standalone_markers: markers(r.nurse_context),
  context_equals_nurse: r.context === r.nurse_context });

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true,
  args: ['--no-sandbox', ...(process.env.HOST_MAP ? ['--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ' + process.env.HOST_MAP] : [])] });
const out = { flow: FLOW, dialogs: [], warnings: [], errors: [] };
try {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1100 } })).newPage();
  page.on('dialog', async (d) => { out.dialogs.push(d.message().slice(0, 220)); await d.accept(); });
  page.on('console', (m) => {
    if (m.type() === 'warning' && /CODE_STATUS/.test(m.text())) out.warnings.push(m.text().slice(0, 220));
    if (m.type() === 'error') (out.console_errors ??= []).push(m.text().slice(0, 220));
  });
  page.on('request', (r) => { if (/\/rest\/v1\/(rooms|patients|rpc)/.test(r.url()) && r.method() !== 'GET') (out.writes ??= []).push(`${r.method()} ${new URL(r.url()).pathname.replace(/^.*\/rest\/v1/, '')}`); });
  await page.goto(APP + '/login'); await page.waitForSelector('input[type=email]', { timeout: 30000 });
  await page.fill('input[type=email]', admin.email); await page.fill('input[type=password]', admin.password); await page.click('button[type=submit]');
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30000 });

  const openRooms = async () => { await page.goto(APP + '/admin/rooms'); await page.waitForLoadState('networkidle').catch(() => {}); };
  const editRoom = async (num) => {
    await openRooms();
    const li = page.locator('li', { has: page.getByRole('heading', { name: `Room ${num}`, exact: true }) });
    await li.first().waitFor({ timeout: 30000 });
    await li.first().locator('[title="Edit room"]').click();
    await page.locator('#nurseContext').waitFor({ timeout: 15000 });
    await page.waitForLoadState('networkidle').catch(() => {});
    await page.waitForTimeout(1000);
  };
  const save = async () => {
    await page.getByRole('button', { name: 'Save Room' }).click();
    await page.locator('#nurseContext').waitFor({ state: 'detached', timeout: 20000 }).catch(async () => {
      const invalid = await page.evaluate(() => [...document.querySelectorAll('form :invalid')].map((el) => el.id || el.getAttribute('name') || el.tagName));
      await page.screenshot({ path: `${B}/qa/fullsave-${FLOW}-save-failed.png`, fullPage: true });
      out.errors.push({ invalid, text: (await page.locator('.text-red-700, .text-red-600, .bg-red-50').allTextContents()).join(' | ').slice(0, 300) });
    });
  };

  if (FLOW === 'create') {
    const num = `QA-DNR-${Date.now().toString(36)}`;
    const nurse = 'Hi doctor, it is the synthetic night nurse (QA). Patient is DNR/DNI per signed POLST (synthetic).';
    await openRooms();
    await page.getByRole('button', { name: /New Room/ }).click();
    await page.locator('#nurseContext').waitFor({ timeout: 15000 });
    await page.selectOption('#school', SCHOOL);
    await page.fill('#roomNumber', num);
    await page.fill('#role', 'Synthetic role (QA)');
    await page.fill('#objective', 'Synthetic objective (QA)');
    await page.fill('#nurseContext', nurse);
    await page.fill('#style', 'Synthetic style (QA)');
    await page.getByRole('button', { name: 'Add entry' }).click();
    await page.getByRole('button', { name: 'Add entry' }).click();
    const types = page.locator('select').filter({ has: page.locator('option[value="nurse_page"]') }), hours = page.getByLabel('Hours prior'), content = page.getByLabel('Content / findings');
    await hours.nth(0).fill('12'); await content.nth(0).fill('Synthetic progress note (QA).');
    await types.nth(1).selectOption('nurse_page'); await hours.nth(1).fill('2'); await content.nth(1).fill('Synthetic page (QA).');
    await page.fill('#patientName', 'Synthetic Fullsave');
    await save();
    await page.waitForTimeout(1500);
    const r = roomRow(num);
    out.room = summary(r);
    out.nurse_text_intact = Boolean(r?.nurse_context?.startsWith(nurse + '\n\n' + MARKER));
    out.notes_materialized = r ? Number(sql(`select count(*) from clinical_notes where room_id = ${r.id} and timeline_entry_id is not null`)) : 0;
    out.room_number = num;
  } else if (FLOW === 'edit') {
    const before = roomRow('SYN-OPENER');
    await editRoom('SYN-OPENER');
    await page.fill('#objective', `Synthetic objective edited ${new Date().toISOString()}`);
    await save();
    await page.waitForTimeout(1000);
    const after = roomRow('SYN-OPENER');
    out.before = summary(before); out.after = summary(after);
    out.nurse_unchanged = before?.nurse_context === after?.nurse_context;
    out.code_status_unchanged = before?.code_status === after?.code_status;
  } else if (FLOW === 'repeat') {
    const num = process.env.ROOM;
    const seen = [];
    for (let i = 0; i < 3; i += 1) {
      await editRoom(num);
      await page.fill('#objective', `Synthetic objective repeat ${i}`);
      await save();
      await page.waitForTimeout(800);
      seen.push(roomRow(num));
    }
    // one more save with an edited timeline entry: the RPC path rewrites nurse_context; block replaced once, text kept
    await editRoom(num);
    await page.getByLabel('Content / findings').nth(0).fill('Synthetic progress note (QA, revised).');
    await save();
    await page.waitForTimeout(1200);
    const revised = roomRow(num);
    out.saves = seen.map(summary);
    out.three_saves_identical = seen.every((r) => r.nurse_context === seen[0].nurse_context);
    out.after_timeline_edit = summary(revised);
    out.timeline_edit_replaced_once = markers(revised?.nurse_context) === 1 && /revised/.test(revised?.nurse_context ?? '')
      && revised?.nurse_context.split('\n\n' + MARKER)[0] === seen[0].nurse_context.split('\n\n' + MARKER)[0];
  } else if (FLOW === 'casebuilder') {
    await page.goto(APP + '/admin/case-builder'); await page.waitForLoadState('networkidle').catch(() => {});
    const scope = page.locator('select').filter({ has: page.locator('option[value="all"]') }).first();
    await scope.selectOption(SCHOOL).catch(() => {});
    const card = page.locator('div', { hasText: 'SYN Case Builder DNR (preview)' }).filter({ has: page.getByRole('button', { name: /Publish/ }) }).last();
    await card.waitFor({ timeout: 30000 });
    await card.getByRole('button', { name: /Publish/ }).click();
    await page.getByText(/(Published|Reused) SYN Case Builder DNR/).waitFor({ timeout: 30000 }).catch(async () => {
      out.errors.push((await page.locator('body').innerText()).match(/\[CASE_[A-Z_]+\][^\n]*/)?.[0] ?? 'no publish message');
    });
    const r = roomRow('CB-501');
    out.room = summary(r);
    out.nurse_text_intact = /^Hi doctor, it is the synthetic night nurse calling about CB-501\.\n\nPatient is DNR\/DNI per signed POLST \(synthetic\)\.\n\n\[AUTHORED HOSPITAL COURSE\]\n/.test(r?.nurse_context ?? '');
  }
} finally { await browser.close(); }
console.log(JSON.stringify(out, null, 1));
