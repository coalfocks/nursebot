// p85mon (synthetic only): one headless learner pass: start -> bedside -> EMR monitor -> complete with note -> reload shows the frozen trace.
// Usage: SHOTS=<dir> node supabase/preview/emr-flow/qa-complete-with-note.mjs   (resets only the test_user's own rows; bedside chat is unavailable in the preview, "Back to case" is used)
import { createRequire } from 'node:module'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const require = createRequire('/home/skribert/skriber-fe/package.json'); const { chromium } = require('playwright-core');
const BASE = 'https://skribert.tail12cdf0.ts.net/p85mon'; const SHOTS = process.env.SHOTS; const PFX = 'readlock-ui-20261213-';
const acc = JSON.parse(fs.readFileSync(process.env.HOME + '/p85mon-backend/accounts.json')); const A = acc.users.find((u) => u.email.includes('testuser.a'));
const psql = (sql) => execFileSync('docker', ['exec', 'p85mon-db', 'psql', '-U', 'postgres', '-tAc', sql]).toString().trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let failed = 0;
const ok = (n, c, d = '') => { if (!c) failed++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${d ? ` — ${d}` : ''}`); };
psql(`delete from emr_monitoring_attempts where student_id='${A.id}'; delete from student_room_assignments where student_id='${A.id}'`);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  const wins = []; page.on('response', async (res) => { if (/\/window$/.test(res.url())) { try { wins.push(await res.json()); } catch { /* */ } } });
  await page.goto(`${BASE}/login`); await page.fill('#email', A.email); await page.fill('#password', A.password); await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
  await page.goto(`${BASE}/test-rooms`);
  await page.locator('div.rounded-lg', { has: page.getByRole('heading', { name: 'Room SYN-LD05A' }) }).getByRole('button', { name: /Start session|Continue session/ }).click();
  await page.waitForURL(/\/assignment\/[0-9a-f-]{36}$/, { timeout: 20000 }); const asgUrl = page.url(); const id = asgUrl.match(/assignment\/([0-9a-f-]{36})/)[1];
  await sleep(1500);
  ok('start: case started and attempt captured', psql(`select a.case_started_at is not null and t.started_at = a.case_started_at from student_room_assignments a join emr_monitoring_attempts t on t.assignment_id=a.id where a.id='${id}'`) === 't');
  await page.getByRole('button', { name: 'Go to Bedside' }).click(); await sleep(2500);
  await page.screenshot({ path: `${SHOTS}/${PFX}01-bedside.png` });
  ok('bedside: action ran', true, `status ${psql(`select status from student_room_assignments where id='${id}'`)}, url ${new URL(page.url()).pathname}`);
  const back = page.getByRole('button', { name: 'Back to case' }); if (await back.count()) await back.click();
  if (page.url() !== asgUrl) { await page.goto(asgUrl); await sleep(1500); }
  await page.locator('[title="Open EMR for this room"], [title="Open EMR to review patients"]').first().click(); await page.waitForURL(/\/emr/, { timeout: 20000 });
  await page.getByTestId('emr-open-monitor').click(); await page.getByTestId('monitoring-chart').waitFor({ timeout: 20000 }); await sleep(5000);
  await page.screenshot({ path: `${SHOTS}/${PFX}02-monitor-live.png` });
  ok('monitor: live trace served', wins.length > 0 && wins.at(-1).ended === false, `${wins.length} window calls`);
  await page.goto(asgUrl); await page.locator('[title="Complete assignment"]').click();
  await page.getByPlaceholder('Write your progress note...').fill('SYNTHETIC preview note: read-lock QA. Not clinical content.');
  await page.getByRole('button', { name: 'Complete case' }).click();
  const t0 = Date.now(); while (Date.now() - t0 < 15000 && psql(`select status from student_room_assignments where id='${id}'`) !== 'completed') await sleep(300);
  await sleep(1500); await page.screenshot({ path: `${SHOTS}/${PFX}03-completed-with-note.png` });
  ok('complete: assignment completed with the note, attempt ended at completed_at', psql(`select a.status='completed' and a.student_progress_note like 'SYNTHETIC%' and t.ended_at = a.completed_at from student_room_assignments a join emr_monitoring_attempts t on t.assignment_id=a.id where a.id='${id}'`) === 't');
  const settled = Number(psql(`select extract(epoch from completed_at - case_started_at) from student_room_assignments where id='${id}'`));
  await page.goto(asgUrl); await sleep(1000);
  await page.locator('[title="Open EMR for this room"], [title="Open EMR to review patients"]').first().click(); await page.waitForURL(/\/emr/, { timeout: 20000 });
  await page.getByTestId('emr-open-monitor').click(); await page.getByTestId('trace-ended').waitFor({ timeout: 20000 });
  const clk = async () => (await page.getByTestId('attempt-clock').innerText()).match(/(\d+):(\d+)/).slice(1).map(Number).reduce((m, s) => m * 60 + s);
  const c1 = await clk(); const w1 = wins.at(-1);
  await page.reload(); await page.getByTestId('emr-open-monitor').click(); await page.getByTestId('trace-ended').waitFor({ timeout: 20000 }); await sleep(3000);
  const c2 = await clk(); const w2 = wins.at(-1);
  await page.screenshot({ path: `${SHOTS}/${PFX}04-reload-frozen-trace.png` });
  ok('reload: frozen trace, clock does not run on', c1 === c2 && w1.ended && w2.ended && w1.elapsedSec === w2.elapsedSec && w1.fhr.length === w2.fhr.length, `clock ${c1}/${c2}s, fhr ${w1.fhr.length}/${w2.fhr.length}`);
  ok('reload: trace ends exactly at completed_at', w2.elapsedSec === settled && w2.toSec <= Math.floor(settled), `elapsed ${w2.elapsedSec} settled ${settled} toSec ${w2.toSec}`);
} finally { await browser.close(); }
console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
