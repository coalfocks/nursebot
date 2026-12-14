// Headless-Chrome QA of the learner review display fixes (synthetic preview only).
// Usage: ACCOUNTS=<accounts.json> [HOST_MAP=<funnel public ip>] [PLAYWRIGHT_FROM=<dir with playwright-core>] [OUT=<dir>] \
//   node ui-qa-display.mjs <app-base-url> <gateway-base-url>
// Every scenario: (a) normal view, (b) print to PDF with the PDF text extracted and checked, (c) page reload.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire((process.env.PLAYWRIGHT_FROM ?? process.env.HOME + '/skriber-fe') + '/package.json');
const { chromium } = require('playwright-core');
const pdfjs = await import(new URL('../../../node_modules/pdfjs-dist/legacy/build/pdf.mjs', import.meta.url).href);
const [APP, GW] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.ACCOUNTS ?? process.env.HOME + '/p85-backend/accounts.json'));
const cred = (needle) => accounts.users.find((u) => u.email.includes(needle));
const learner = cred('learner.a1'), admin = cred('superadmin');
const IDS = [1, 2, 3, 4, 5].map((n) => `c3000000-0000-4000-8000-00000000000${n}`);
const out = process.env.OUT ?? process.env.HOME + '/p83ui-backend/qa-display'; fs.mkdirSync(out, { recursive: true });
const results = [];
const check = (scenario, part, name, ok, detail) => { results.push({ scenario, part, name, ok, detail: ok ? undefined : detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  S${scenario} ${part}  ${name}${ok ? '' : '  -> ' + JSON.stringify(detail).slice(0, 600)}`); };

const gwLogin = async (u) => (await (await fetch(GW + '/auth/v1/token?grant_type=password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) })).json()).access_token;
const reset = async (n) => { const t = await gwLogin(admin); const r = await fetch(`${GW}/harness/api/reset/${IDS[n - 1]}`, { method: 'POST', headers: { authorization: 'Bearer ' + t } }); const j = await r.json().catch(() => ({})); check(n, 'setup', 'harness reset verified by read-back', r.ok && j.ok === true && j.receipt?.runs === 0 && j.receipt?.row_matches_initial === true, j); };
const dbRow = async (n) => { const t = await gwLogin(learner); const r = await fetch(`${GW}/rest/v1/student_room_assignments?id=eq.${IDS[n - 1]}&select=feedback_status,feedback_error,communication_score,mdm_score,technical_incomplete,updated_at`, { headers: { authorization: 'Bearer ' + t, apikey: t } }); return (await r.json())[0]; };

const pdfText = async (file) => {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), useSystemFonts: true }).promise;
  let s = '';
  for (let i = 1; i <= doc.numPages; i++) { const p = await doc.getPage(i); const c = await p.getTextContent(); s += c.items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join('') + '\n'; }
  await doc.destroy();
  return s.replace(/[ \t]+/g, ' ');
};
const flat = (s) => s.replace(/\s+/g, ' ');
const squash = (s) => s.replace(/\s+/g, '');
const pdfHas = (hay, needle) => squash(hay).includes(squash(needle));

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', ...(process.env.HOST_MAP ? ['--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ' + process.env.HOST_MAP] : [])] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  const writes = []; const calls = [];
  page.on('request', (r) => { const u = r.url(); if (/\/rest\/v1\/student_room_assignments/.test(u) && !['GET', 'HEAD', 'OPTIONS'].includes(r.method())) writes.push(`${r.method()} ${u}`); if (/functions\/v1\/generate-feedback/.test(u) && r.method() === 'POST') calls.push(u); });
  const shot = (name) => page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  const text = async () => page.locator('body').innerText();
  const waitText = (t, ms = 30000) => page.waitForFunction((x) => document.body.innerText.includes(x), t, { timeout: ms }).then(() => true).catch(() => false);
  const reviewButtons = () => page.getByRole('button', { name: /review your feedback|view full review/i }).count();
  const settle = async () => { await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(800); };
  const openCase = async (n) => { await page.goto(`${APP}/assignment/${IDS[n - 1]}`); await settle(); };
  const openReview = async (n) => { await page.goto(`${APP}/assignment/${IDS[n - 1]}/feedback`); await settle(); };
  const printPdf = async (name) => { const file = `${out}/${name}.pdf`; await page.emulateMedia({ media: 'print' }); await page.pdf({ path: file, format: 'Letter', printBackground: true }); await page.emulateMedia({ media: 'screen' }); return flat(await pdfText(file)); };

  const UNGRADED = 'No learner actions were recorded after the first nurse page, so this attempt was not scored. No learner score was assigned.';
  const DENIED_TITLE = 'Feedback retry not allowed';
  const DENIED_BODY = 'The feedback service refused your last retry for this attempt (not authorized). Nothing was changed and no feedback was generated.';
  const GENERIC = 'Something went wrong generating feedback';

  await page.goto(APP + '/login'); await page.waitForSelector('input[type=email], input[name=email]', { timeout: 30000 });
  await page.fill('input[type=email], input[name=email]', learner.email); await page.fill('input[type=password]', learner.password); await page.click('button[type=submit]');
  await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30000 }).catch(() => {});

  // ---- graded/ungraded checks shared by normal + reload
  const caseChecks = async (n, part, expect) => {
    const t = await text();
    if (expect === 'ungraded') {
      check(n, part, 'case page: "No score assigned" + explanation, no "Feedback ready", no generic error', t.includes('No score assigned') && flat(t).includes(UNGRADED) && !t.includes('Feedback ready') && !t.includes(GENERIC), t.slice(0, 500));
    } else if (expect === 'graded') {
      check(n, part, 'case page: "Feedback ready", no "No score assigned", no generic error', t.includes('Feedback ready') && !t.includes('No score assigned') && !t.includes(GENERIC), t.slice(0, 500));
    } else if (expect === 'denied') {
      check(n, part, 'case page: specific denied message, NOT the generic error, Retry still offered', t.includes(DENIED_TITLE) && flat(t).includes(DENIED_BODY) && !t.includes(GENERIC) && await page.getByRole('button', { name: 'Retry feedback generation' }).isVisible(), t.slice(0, 500));
    }
    const buttons = await reviewButtons();
    check(n, part, `case page: exactly ${expect === 'denied' ? 0 : 1} review button(s)`, buttons === (expect === 'denied' ? 0 : 1), { buttons });
  };
  const reviewChecks = async (n, part, expect, scores) => {
    const t = flat(await text());
    if (expect === 'ungraded') check(n, part, 'review page: ungraded explanation shown, no "/5" score, no error', t.includes('No score assigned') && t.includes(UNGRADED) && !/\d\/5/.test(t) && !/something went wrong/i.test(t), t.slice(0, 600));
    else check(n, part, `review page: graded ${scores.join(' / ')}, no ungraded wording`, scores.every((s) => t.includes(s)) && !t.includes('No score assigned') && !t.includes('No learner score was assigned'), t.slice(0, 600));
  };
  const printChecks = async (n, part, expect, scores, label) => {
    const reviewPdf = await printPdf(`s${n}-${label}-review-print`);
    if (expect === 'ungraded') check(n, part, 'review PRINT (PDF text): "No score assigned" + explanation + "Not scored", no "/5"', pdfHas(reviewPdf, 'No score assigned') && pdfHas(reviewPdf, UNGRADED) && pdfHas(reviewPdf, 'Not scored') && !/\d\/5/.test(reviewPdf), reviewPdf.slice(0, 700));
    else check(n, part, `review PRINT (PDF text): ${scores.join(' / ')}, no ungraded wording`, scores.every((s) => pdfHas(reviewPdf, s)) && !pdfHas(reviewPdf, 'No score assigned') && !pdfHas(reviewPdf, 'No learner score was assigned'), reviewPdf.slice(0, 700));
  };
  const casePrint = async (n, part, expect, label) => {
    const pdf = await printPdf(`s${n}-${label}-case-print`);
    const noButtons = !/Review your feedback|View full review|Retry feedback generation/.test(pdf);
    if (expect === 'ungraded') check(n, part, 'case PRINT (PDF text): "No score assigned" + explanation, no buttons', pdfHas(pdf, 'No score assigned') && pdfHas(pdf, UNGRADED) && !pdfHas(pdf, 'Feedback ready') && noButtons, pdf.slice(0, 600));
    else if (expect === 'graded') check(n, part, 'case PRINT (PDF text): "Feedback ready", no ungraded wording, no buttons', pdfHas(pdf, 'Feedback ready') && !pdfHas(pdf, 'No score assigned') && noButtons, pdf.slice(0, 600));
    else check(n, part, 'case PRINT (PDF text): denied title + message, no generic error, no buttons', pdfHas(pdf, DENIED_TITLE) && pdfHas(pdf, DENIED_BODY) && !pdfHas(pdf, GENERIC) && noButtons, pdf.slice(0, 600));
  };

  const runCompleted = async (n, expect, scores) => {
    // (a) normal
    await caseChecks(n, '(a) normal', expect); await shot(`s${n}-a-case`);
    await page.getByRole('button', { name: /review your feedback|view full review/i }).click(); await page.waitForURL(/\/feedback$/); await settle();
    await reviewChecks(n, '(a) normal', expect, scores); await shot(`s${n}-a-review`);
    // (b) print: review page and case page
    await printChecks(n, '(b) print', expect, scores, 'b');
    await openCase(n); await casePrint(n, '(b) print', expect, 'b');
    // (c) reload: case page and review page
    await page.reload(); await settle(); await caseChecks(n, '(c) reload', expect); await shot(`s${n}-c-case-reload`);
    await openReview(n); await page.reload(); await settle(); await reviewChecks(n, '(c) reload', expect, scores); await printChecks(n, '(c) reload', expect, scores, 'c');
  };

  // ---- S1: failed opener -> Retry -> ungraded
  await reset(1); writes.length = 0; calls.length = 0; await openCase(1);
  check(1, 'setup', 'starts on the failed state with Retry', await waitText(GENERIC) && await page.getByRole('button', { name: 'Retry feedback generation' }).isVisible(), (await text()).slice(0, 300));
  await page.getByRole('button', { name: 'Retry feedback generation' }).click();
  check(1, 'action', 'Retry -> "No score assigned"', await waitText('No score assigned', 40000), (await text()).slice(0, 300));
  await runCompleted(1, 'ungraded', []);
  check(1, 'action', 'one function call, no browser status writes; DB row completed + ungraded + no scores', calls.length === 1 && writes.length === 0 && JSON.stringify((({ feedback_status, communication_score, mdm_score, technical_incomplete }) => ({ feedback_status, communication_score, mdm_score, technical_incomplete }))(await dbRow(1))) === JSON.stringify({ feedback_status: 'completed', communication_score: null, mdm_score: null, technical_incomplete: true }), { calls, writes, row: await dbRow(1) });

  // ---- S2: genuine 0/5
  await reset(2); writes.length = 0; calls.length = 0; await openCase(2); await waitText('Feedback ready');
  await runCompleted(2, 'graded', ['Communication 0/5', 'Clinical Reasoning 0/5']);
  check(2, 'action', 'no writes, no function calls', writes.length === 0 && calls.length === 0, { writes, calls });

  // ---- S3: lost response, result saved
  await reset(3); writes.length = 0; calls.length = 0; await openCase(3);
  await waitText(GENERIC); await page.getByRole('button', { name: 'Retry feedback generation' }).click();
  check(3, 'action', 'reply lost, page ends on "Feedback ready" with no error', await waitText('Feedback ready', 45000) && !(await text()).includes(GENERIC), (await text()).slice(0, 300));
  await runCompleted(3, 'graded', ['Communication 4/5', 'Clinical Reasoning 3/5']);
  const r3 = await dbRow(3); check(3, 'action', 'server saved 4/3; browser wrote nothing; one call', r3?.communication_score === 4 && r3?.mdm_score === 3 && writes.length === 0 && calls.length === 1, { r3, writes, calls });

  // ---- S4: denied retry
  await reset(4); writes.length = 0; calls.length = 0; await openCase(4);
  const before4 = await dbRow(4);
  check(4, 'setup', 'starts on the generic failed state with Retry', await waitText(GENERIC) && await page.getByRole('button', { name: 'Retry feedback generation' }).isVisible(), (await text()).slice(0, 300));
  await page.getByRole('button', { name: 'Retry feedback generation' }).click();
  check(4, '(a) normal', 'denied message appears', await waitText(DENIED_TITLE, 20000), (await text()).slice(0, 300));
  await caseChecks(4, '(a) normal', 'denied'); await shot('s4-a-case');
  const after4 = await dbRow(4);
  check(4, '(a) normal', 'DB row untouched by the denial (same failed row, same updated_at), browser wrote nothing', JSON.stringify(after4) === JSON.stringify(before4) && after4.feedback_status === 'failed' && writes.length === 0 && calls.length === 1, { before4, after4, writes, calls });
  await casePrint(4, '(b) print', 'denied', 'b');
  await page.reload(); await settle(); await waitText(DENIED_TITLE, 15000);
  await caseChecks(4, '(c) reload', 'denied'); await shot('s4-c-case-reload');
  await casePrint(4, '(c) reload', 'denied', 'c');
  // Observation only: a different tab/session has no record of the refusal (the server stores none), so it shows the
  // generic failed state. That is the honest answer, not a defect.
  const other = await ctx.newPage(); await other.goto(`${APP}/assignment/${IDS[3]}`); await other.waitForLoadState('networkidle').catch(() => {}); await other.waitForTimeout(1500);
  const otherText = await other.locator('body').innerText(); await other.close();
  console.log(`INFO  S4 new tab (no sessionStorage record): ${otherText.includes(DENIED_TITLE) ? 'denied message' : otherText.includes(GENERIC) ? 'generic failed state (server keeps no refusal record)' : 'other'}`);

  // ---- S5: saved 4/3 control
  await reset(5); writes.length = 0; calls.length = 0; await openCase(5); await waitText('Feedback ready');
  await runCompleted(5, 'graded', ['Communication 4/5', 'Clinical Reasoning 3/5']);
  check(5, 'action', 'no writes, no function calls', writes.length === 0 && calls.length === 0, { writes, calls });

  await ctx.close();
} finally {
  await browser.close();
}
fs.writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 1));
const failed = results.filter((r) => !r.ok); console.log(`\n${results.length - failed.length}/${results.length} checks passed`); process.exit(failed.length ? 1 : 0);
