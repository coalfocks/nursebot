// ISOLATED p89fm PREVIEW ONLY. Browser QA for learner staff-identity redaction (Overview delivery note, Notes) and the
// learner Recent Vitals card (no Collected row), against the disposable fm-db stack with SYNTHETIC staff names (seed.sql).
// Usage: bash reset.sh && PW_CORE=<path to playwright-core> node chart-qa.mjs <accounts.json> <outDir> [baseUrl]
// One headless Chrome, one flow at a time. Never prints passwords.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const [accountsPath, outDir, baseArg] = process.argv.slice(2);
const BASE = (baseArg ?? 'https://skribert.tail12cdf0.ts.net/p89fm').replace(/\/$/, '');
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PW_CORE ?? 'playwright-core');
const accounts = JSON.parse(fs.readFileSync(accountsPath, 'utf8')).users;
const acct = (tag) => accounts.find((u) => u.email.includes(tag));
fs.mkdirSync(outDir, { recursive: true });
const results = [];
const check = (name, pass, detail = '') => { results.push({ name, pass: Boolean(pass), detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${String(detail).slice(0, 200)}` : ''}`); };

const STAFF = ['Synthea Staffwell', 'Staffwell', 'Morrow Vantly', 'Vantly', 'Torvin Pelsing', 'Pelsing', 'Quill Ashgrove', 'Ashgrove', 'Kestrel Dunmore', 'Dunmore', '@example.test'];
const KEEP = [
  'Synthetic Fetal Monitor Patient resting, FHR baseline 140, moderate variability. Contractions q3 min.',
  'Cervix 6/90/0. Plan: expectant management.',
  'Plan: continue.',
];
const LEARNER_REDACTED = [
  'Electronically signed by [staff] on 12/14/2026 at 04:30',
  'Attending: [staff]',
  'Discussed plan with [staff] at 04:10; questions to [staff].',
  'Delivering provider: [staff] 04:12',
  'Nursing Note — [staff]',
];
const ADMIN_RAW = ['Electronically signed by Synthea Staffwell, RN on 12/14/2026 at 04:30', 'Nursing Note — Synthea Staffwell, RN', 'Kestrel Dunmore'];

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
async function login(tag) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const u = acct(tag);
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', u.email);
  await page.fill('input[type="password"]', u.password);
  await Promise.all([page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000, waitUntil: 'commit' }), page.click('button[type="submit"]')]);
  return { ctx, page };
}
const bodyText = (page) => page.evaluate(() => `${document.body.innerText}\n${document.body.textContent}`);

const FLOWS = [
  { tag: 'learner.a', learner: true, url: '/emr?assignmentId=a8900000-0000-4000-8000-0000000000a1&roomId=8901' },
  { tag: 'testuser.b', learner: true, url: '/emr?assignmentId=a8900000-0000-4000-8000-0000000000b1&roomId=8901' },
  { tag: 'superadmin', learner: false, url: '/emr?roomId=8901' },
  { tag: 'admin.school1', learner: false, url: '/emr?roomId=8901' },
];
for (const f of FLOWS) {
  const { ctx, page } = await login(f.tag);
  try {
    await page.goto(`${BASE}${f.url}`, { waitUntil: 'domcontentloaded' });
    await page.getByText('Recent Vitals').first().waitFor();
    await page.getByTestId('overview-delivery-note').waitFor();
    await page.getByTestId('overview-vitals-spo2').waitFor();
    const overview = await bodyText(page);
    const delivery = await page.getByTestId('overview-delivery-note').textContent();
    const collected = await page.getByTestId('overview-vitals-collected').count();
    await page.screenshot({ path: path.join(outDir, `${f.tag}-overview.png`), fullPage: true });
    const tab = page.getByRole('tab', { name: /^Notes/ }).first();
    await tab.evaluate((el) => { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); el.click(); });
    await page.getByText('Clinical Notes').first().waitFor();
    await page.getByText('Plan: continue.', { exact: false }).first().waitFor();
    const notes = await bodyText(page);
    const notesInner = await page.evaluate(() => document.body.innerText);
    await page.screenshot({ path: path.join(outDir, `${f.tag}-notes.png`), fullPage: true });
    const all = `${overview}\n${notes}`;
    const leaked = STAFF.filter((s) => all.includes(s));
    check(`${f.tag}: delivery note keeps prose + patient name`, delivery.includes('Synthetic Fetal Monitor Patient delivered a viable female infant at 04:12, Apgars 8/9. EBL 300 mL.'));
    check(`${f.tag}: notes keep clinical prose`, KEEP.every((k) => notes.includes(k)), KEEP.filter((k) => !notes.includes(k)).join(' | '));
    check(`${f.tag}: signed state shown (2 Signed, 1 Pending)`, (notesInner.match(/^Signed$/gm) ?? []).length === 2 && (notesInner.match(/^Pending$/gm) ?? []).length === 1,
      `${(notesInner.match(/^Signed$/gm) ?? []).length}/${(notesInner.match(/^Pending$/gm) ?? []).length}`);
    check(`${f.tag}: patient name in banner`, overview.includes('Synthetic Fetal Monitor Patient'));
    if (f.learner) {
      check(`${f.tag}: no synthetic staff name/email anywhere in Overview or Notes DOM text`, leaked.length === 0, leaked.join(', '));
      check(`${f.tag}: neutral placeholders with times kept`, LEARNER_REDACTED.every((k) => all.includes(k)), LEARNER_REDACTED.filter((k) => !all.includes(k)).join(' | '));
      check(`${f.tag}: delivery note redacted with times`, delivery.includes('Nurse: [staff] 04:20') && delivery.includes('Electronically signed by [staff] on 12/14/2026 at 05:00'));
      check(`${f.tag}: Recent Vitals has no Collected row`, collected === 0 && !/\nCollected\n/.test(overview), `rows=${collected}`);
    } else {
      check(`${f.tag}: staff names still shown (admin unchanged)`, ADMIN_RAW.every((k) => notes.includes(k)) && delivery.includes('Delivering provider: Quill Ashgrove, CNM'), ADMIN_RAW.filter((k) => !notes.includes(k)).join(' | '));
      check(`${f.tag}: Recent Vitals Collected row present`, collected === 1, `rows=${collected}`);
    }
  } catch (e) {
    check(`${f.tag}: flow ran`, false, e.message);
    await page.screenshot({ path: path.join(outDir, `${f.tag}-error.png`), fullPage: true }).catch(() => {});
  } finally { await ctx.close(); }
}
await browser.close();
fs.writeFileSync(path.join(outDir, 'chart-qa.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.pass).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
