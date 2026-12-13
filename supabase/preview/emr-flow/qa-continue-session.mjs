// p85mon (synthetic only) Continue-session ordering QA. NON-DESTRUCTIVE: no deletes/resets; it only uses Start fresh + Complete-with-note through the app (adds attempts).
// Usage: SHOTS=<dir> node supabase/preview/emr-flow/qa-continue-session.mjs   (expects 60-assignment-ordering-parity.sql applied; data from the 2026-12-13 preview: old completion 3cbf4c7d)
import { createRequire } from 'node:module'; import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const require = createRequire('/home/skribert/skriber-fe/package.json'); const { chromium } = require('playwright-core');
const BASE = 'https://skribert.tail12cdf0.ts.net/p85mon'; const SHOTS = process.env.SHOTS; const PFX = 'continue-20261213-';
const acc = JSON.parse(fs.readFileSync(process.env.HOME + '/p85mon-backend/accounts.json')); const A = acc.users.find((u) => u.email.includes('testuser.a'));
const psql = (sql) => execFileSync('docker', ['exec', 'p85mon-db', 'psql', '-U', 'postgres', '-tAc', sql]).toString().trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let failed = 0; const s8 = (x) => (x || '').slice(0, 8);
const ok = (n, c, d = '') => { if (!c) failed++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${d ? ` — ${d}` : ''}`); };
const ROOM = { LD: 2005, NOMON: 2006 }; const NAME = { 2005: 'Room SYN-LD05A', 2006: 'Room SYN-NOMON' };
const newest = (room) => psql(`select id from student_room_assignments where student_id='${A.id}' and room_id=${room} order by created_at desc limit 1`);
const card = (page, room) => page.locator('div.rounded-lg', { has: page.getByRole('heading', { name: NAME[room], exact: true }) });
async function rooms(page, reload = false) { await page.goto(`${BASE}/test-rooms`); if (reload) { await sleep(500); await page.reload(); } await card(page, ROOM.LD).getByRole('button', { name: /Continue session|Start session/ }).waitFor({ timeout: 20000 }); await sleep(800); }
async function cont(page, room, reload = false) {
  await rooms(page, reload); await card(page, room).getByRole('button', { name: 'Continue session' }).click();
  await page.waitForURL(/\/assignment\/[0-9a-f-]{36}$/, { timeout: 20000 }); return page.url().match(/assignment\/([0-9a-f-]{36})/)[1];
}
async function fresh(page, room) {
  await rooms(page); await card(page, room).getByRole('button', { name: /Start fresh/ }).click();
  await page.waitForURL(/\/assignment\/[0-9a-f-]{36}$/, { timeout: 20000 }); const id = page.url().match(/assignment\/([0-9a-f-]{36})/)[1];
  const t0 = Date.now(); while (Date.now() - t0 < 15000 && psql(`select status from student_room_assignments where id='${id}'`) !== 'in_progress') await sleep(300); return id;
}
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); const p1 = await ctx.newPage();
  await p1.goto(`${BASE}/login`); await p1.fill('#email', A.email); await p1.fill('#password', A.password); await p1.click('button[type="submit"]');
  await p1.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
  // Phase 0: current data (newest SYN-LD05A attempt = Connor's latest, already completed)
  let exp = newest(ROOM.LD); let got = await cont(p1, ROOM.LD);
  ok('existing data: Continue = newest SYN-LD05A attempt', got === exp, `got ${s8(got)} expected ${s8(exp)} (old 0:07 completion 3cbf4c7d)`);
  const tab0 = await ctx.newPage(); got = await cont(tab0, ROOM.LD); ok('existing data: separate tab Continue = newest', got === exp, s8(got));
  got = await cont(tab0, ROOM.LD, true); ok('existing data: after reload Continue = newest', got === exp, s8(got)); await tab0.close();
  // Phase 1: Start fresh -> active
  const n1 = await fresh(p1, ROOM.LD); ok('start fresh N1 is newest by created_at', newest(ROOM.LD) === n1, `N1 ${s8(n1)} created_at ${psql(`select created_at from student_room_assignments where id='${n1}'`)}`);
  const tab1 = await ctx.newPage(); got = await cont(tab1, ROOM.LD); await sleep(1000);
  await tab1.screenshot({ path: `${SHOTS}/${PFX}01-continue-active-separate-tab.png` });
  ok('active: separate tab Continue = N1', got === n1, s8(got));
  got = await cont(tab1, ROOM.LD, true); await sleep(800); await tab1.screenshot({ path: `${SHOTS}/${PFX}02-continue-active-after-reload.png` });
  ok('active: after reload Continue = N1', got === n1, s8(got)); await tab1.close();
  // Phase 2: complete N1 with note via the app
  await p1.goto(`${BASE}/assignment/${n1}`); await p1.locator('[title="Complete assignment"]').click();
  await p1.getByPlaceholder('Write your progress note...').fill('SYNTHETIC preview note: continue-session ordering QA. Not clinical content.');
  await p1.getByRole('button', { name: 'Complete case' }).click();
  let t0 = Date.now(); while (Date.now() - t0 < 15000 && psql(`select status from student_room_assignments where id='${n1}'`) !== 'completed') await sleep(300);
  ok('N1 completed with note; monitoring attempt ended at completed_at', psql(`select a.status='completed' and a.student_progress_note like 'SYNTHETIC%' and t.ended_at = a.completed_at from student_room_assignments a join emr_monitoring_attempts t on t.assignment_id=a.id where a.id='${n1}'`) === 't');
  const tab2 = await ctx.newPage(); got = await cont(tab2, ROOM.LD); await sleep(1000);
  await tab2.screenshot({ path: `${SHOTS}/${PFX}03-continue-after-completion-separate-tab.png` });
  ok('after completion: separate tab Continue = N1', got === n1, s8(got));
  got = await cont(tab2, ROOM.LD, true); await sleep(800); await tab2.screenshot({ path: `${SHOTS}/${PFX}04-continue-after-completion-reload.png` });
  ok('after completion: after reload Continue = N1', got === n1, s8(got)); await tab2.close();
  // old 0:07 completion reachable by its direct link
  const old = '3cbf4c7d-5124-4292-a820-d8206aa667a1'; await p1.goto(`${BASE}/assignment/${old}`); await sleep(2500);
  await p1.screenshot({ path: `${SHOTS}/${PFX}05-old-completion-direct-link.png` });
  ok('old completion direct link stays on /assignment/<old>', new URL(p1.url()).pathname.endsWith(old), new URL(p1.url()).pathname);
  // Phase 3: Start fresh again
  const n2 = await fresh(p1, ROOM.LD); const tab3 = await ctx.newPage(); got = await cont(tab3, ROOM.LD);
  await tab3.screenshot({ path: `${SHOTS}/${PFX}06-continue-second-fresh.png` });
  ok('second Start fresh: Continue = N2', got === n2 && n2 !== n1, `N2 ${s8(n2)} got ${s8(got)}`); await tab3.close();
  // Phase 4: SYN-NOMON
  exp = newest(ROOM.NOMON); got = await cont(p1, ROOM.NOMON); ok('SYN-NOMON existing: Continue = newest', got === exp, s8(got));
  const m1 = await fresh(p1, ROOM.NOMON); const tab4 = await ctx.newPage(); got = await cont(tab4, ROOM.NOMON);
  await tab4.screenshot({ path: `${SHOTS}/${PFX}07-nomon-continue-fresh.png` });
  ok('SYN-NOMON Start fresh: Continue = M1 (separate tab)', got === m1, `M1 ${s8(m1)} got ${s8(got)}`);
  got = await cont(tab4, ROOM.LD, true); ok('SYN-LD05A unaffected by NOMON: Continue = N2', got === n2, s8(got)); await tab4.close();
  console.log(JSON.stringify({ n1, n2, m1 }));
} finally { await browser.close(); }
console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
