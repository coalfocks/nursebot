// p85mon (synthetic only): real MAR in the learner EMR. Start SYN-LD05A -> MAR (4 PLACEHOLDER events) -> complete with note ->
// reopen/reload (same snapshot hash) -> Start fresh (retake: own snapshot) -> SYN-NOMON control. Resets only the test_user's rows.
// Usage: SHOTS=<dir> node supabase/preview/emr-flow/qa-mar.mjs
import { createRequire } from 'node:module'; import fs from 'node:fs'; import crypto from 'node:crypto'; import { execFileSync } from 'node:child_process';
const require = createRequire('/home/skribert/skriber-fe/package.json'); const { chromium } = require('playwright-core');
const BASE = 'https://skribert.tail12cdf0.ts.net/p85mon'; const SHOTS = process.env.SHOTS; const PFX = 'mar-real-20261213-';
const acc = JSON.parse(fs.readFileSync(process.env.HOME + '/p85mon-backend/accounts.json')); const A = acc.users.find((u) => u.email.includes('testuser.a'));
const psql = (sql) => execFileSync('docker', ['exec', 'p85mon-db', 'psql', '-U', 'postgres', '-qtAc', sql]).toString().trim();
const psqlIn = (sql) => execFileSync('docker', ['exec', '-i', 'p85mon-db', 'psql', '-U', 'postgres', '-qtA', '-v', 'ON_ERROR_STOP=1'], { input: sql }).toString().trim();
const asUser = (uid, expr) => psqlIn(`begin; set local role authenticated; select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true) \\g /dev/null
select (${expr})::text; commit;`).split('\n').filter(Boolean).at(-1);
const PAT = { 2005: '9a000000-0000-4000-8000-000000002005', 2006: '9a000000-0000-4000-8000-000000002006' };
const marView = (aid, room) => asUser(A.id, `jsonb_build_object('reader', public.get_mar_assignment_reader('${aid}'), 'packet', public.get_manual_mar_packet('${PAT[room]}', ${room}, '${aid}', 'syn-mar-v1'))`);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); let failed = 0;
const ok = (n, c, d = '') => { if (!c) failed++; console.log(`${c ? 'ok  ' : 'FAIL'} ${n}${d ? ` — ${d}` : ''}`); };
psql(`delete from emr_monitoring_attempts where student_id='${A.id}'; delete from student_room_assignments where student_id='${A.id}'`);
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
const rpcErrors = [];
try {
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 1100 } })).newPage();
  page.on('response', async (res) => { if (/\/rpc\//.test(res.url()) && res.status() >= 400) rpcErrors.push(`${res.status()} ${res.url().split('/rpc/')[1]} ${(await res.text().catch(() => '')).slice(0, 160)}`); });
  await page.goto(`${BASE}/login`); await page.fill('#email', A.email); await page.fill('#password', A.password); await page.click('button[type="submit"]');
  await page.waitForURL((u) => !u.pathname.endsWith('/login'), { timeout: 20000 });
  const start = async (room, label) => {
    await page.goto(`${BASE}/test-rooms`);
    await page.locator('div.rounded-lg', { has: page.getByRole('heading', { name: `Room ${room}` }) }).getByRole('button', { name: label }).click();
    await page.waitForURL(/\/assignment\/[0-9a-f-]{36}$/, { timeout: 20000 }); await sleep(1500);
    return { url: page.url(), id: page.url().match(/assignment\/([0-9a-f-]{36})/)[1] };
  };
  const emrUrls = {};
  const openMar = async (asgUrl) => {
    if (emrUrls[asgUrl]) { await page.goto(emrUrls[asgUrl]); await page.getByRole('tab', { name: 'MAR' }).waitFor({ timeout: 20000 }); await page.getByRole('tab', { name: 'MAR' }).click(); await sleep(2500); return; }
    if (page.url() !== asgUrl) { await page.goto(asgUrl); await sleep(1200); }
    await page.locator('[title="Open EMR for this room"], [title="Open EMR to review patients"]').first().click(); await page.waitForURL(/\/emr/, { timeout: 20000 }); emrUrls[asgUrl] = page.url();
    await page.getByRole('tab', { name: 'MAR' }).click(); await sleep(2500);
  };
  const marChecks = async (tag, names) => {
    const text = await page.locator('main, body').first().innerText();
    const seen = names.filter((n) => text.includes(n)).length;
    const badges = await page.locator('span', { hasText: /^\d+h$/ }).allInnerTexts();
    ok(`${tag}: MAR tab shows the 4 PLACEHOLDER events`, seen === 4, `${seen}/4 names; offset badges ${JSON.stringify(badges.filter((b) => !['12h', '24h', '36h', '48h', '72h'].includes(b) || names.length))}`);
    ok(`${tag}: no missing-function / unavailable message`, !/get_mar_assignment_reader|Could not find|unavailable|no immutable MAR snapshot/i.test(text));
    return badges;
  };
  const LD = ['PLACEHOLDER Med A', 'PLACEHOLDER Med B', 'PLACEHOLDER Med C', 'PLACEHOLDER Med D'];
  const NM = ['PLACEHOLDER Control Med A', 'PLACEHOLDER Control Med B', 'PLACEHOLDER Control Med C', 'PLACEHOLDER Control Med D'];

  // 1. fresh SYN-LD05A
  const s1 = await start('SYN-LD05A', /Start session|Continue session/);
  const v1 = marView(s1.id, 2005); const h1 = sha(v1); const r1 = JSON.parse(v1);
  ok('fresh LD05A: real reader returns the manual snapshot', r1.reader.reader === 'manual' && r1.reader.eventCount === 4 && r1.packet.events.length === 4, `caseVersion ${r1.reader.caseVersion} hash ${r1.reader.contentHash}`);
  ok('fresh LD05A: 4 distinct offsets', new Set(r1.packet.events.map((e) => e.relativeOffsetHours)).size === 4, JSON.stringify(r1.packet.events.map((e) => e.relativeOffsetHours)));
  ok('fresh LD05A: case started + monitoring attempt captured', psql(`select a.case_started_at is not null and t.started_at = a.case_started_at from student_room_assignments a join emr_monitoring_attempts t on t.assignment_id=a.id where a.id='${s1.id}'`) === 't');
  await openMar(s1.url); await marChecks('fresh LD05A', LD); await page.screenshot({ path: `${SHOTS}/${PFX}01-ld05a-fresh-mar.png`, fullPage: true });
  await page.getByRole('tab', { name: 'Overview' }).click(); await page.getByTestId('emr-open-monitor').click(); await page.getByTestId('monitoring-chart').waitFor({ timeout: 20000 }); await sleep(3000);
  await page.screenshot({ path: `${SHOTS}/${PFX}02-ld05a-monitor-live.png` });
  ok('fresh LD05A: monitoring live alongside MAR', true);

  // 2. complete with note
  await page.goto(s1.url); await page.locator('[title="Complete assignment"]').click();
  await page.getByPlaceholder('Write your progress note...').fill('SYNTHETIC preview note: real MAR QA. Not clinical content.');
  await page.getByRole('button', { name: 'Complete case' }).click();
  const t0 = Date.now(); while (Date.now() - t0 < 15000 && psql(`select status from student_room_assignments where id='${s1.id}'`) !== 'completed') await sleep(300);
  await sleep(1500);
  ok('complete: completed with note; monitoring attempt ended at completed_at', psql(`select a.status='completed' and a.student_progress_note like 'SYNTHETIC%' and t.ended_at = a.completed_at from student_room_assignments a join emr_monitoring_attempts t on t.assignment_id=a.id where a.id='${s1.id}'`) === 't');
  const v2 = marView(s1.id, 2005); ok('complete: reader output byte-identical', sha(v2) === h1, sha(v2).slice(0, 12));
  await openMar(s1.url); await marChecks('completed LD05A', LD); await page.screenshot({ path: `${SHOTS}/${PFX}03-ld05a-completed-mar.png`, fullPage: true });

  // 3. reopen + reload
  await page.reload(); await page.getByRole('tab', { name: 'MAR' }).click(); await sleep(2500);
  await marChecks('reopened+reloaded LD05A', LD); await page.screenshot({ path: `${SHOTS}/${PFX}04-ld05a-reopened-mar.png`, fullPage: true });
  const v3 = marView(s1.id, 2005); ok('reopen: reader byte-identical after reload', sha(v3) === h1);
  await page.getByRole('tab', { name: 'Overview' }).click(); await page.getByTestId('emr-open-monitor').click(); await page.getByTestId('trace-ended').waitFor({ timeout: 20000 });
  ok('reopen: monitoring trace frozen (trace-ended)', true);

  // 4. retake (Start fresh, preserve history)
  psql(`update emr_monitoring_room_configs set config = jsonb_set(config, '{fhr,baselineBpm}', '150'), config_version = config_version + 1 where room_id = 2005`);
  const s2 = await start('SYN-LD05A', /Start fresh/);
  ok('retake: new assignment id', s2.id !== s1.id, s2.id);
  const v4 = marView(s2.id, 2005); const r4 = JSON.parse(v4);
  ok('retake: own snapshot, same authored content, separate row', r4.reader.reader === 'manual' && r4.packet.events.length === 4 && psql(`select count(*) from manual_mar_assignment_snapshots where assignment_id in ('${s1.id}','${s2.id}')`) === '2');
  ok('retake: old attempt snapshot unchanged', sha(marView(s1.id, 2005)) === h1);
  ok('retake: monitoring picks up current settings; old frozen config unchanged', psql(`select (select (frozen_config->'fhr'->>'baselineBpm') from emr_monitoring_attempts where assignment_id='${s2.id}')||'/'||(select (frozen_config->'fhr'->>'baselineBpm') from emr_monitoring_attempts where assignment_id='${s1.id}')`) === '150/140',
    psql(`select (select (frozen_config->'fhr'->>'baselineBpm') from emr_monitoring_attempts where assignment_id='${s2.id}')||'/'||(select (frozen_config->'fhr'->>'baselineBpm') from emr_monitoring_attempts where assignment_id='${s1.id}')`));
  await openMar(s2.url); await marChecks('retake LD05A', LD); await page.screenshot({ path: `${SHOTS}/${PFX}05-ld05a-retake-mar.png`, fullPage: true });

  // 5. SYN-NOMON control
  const s3 = await start('SYN-NOMON', /Start session|Continue session/);
  const r5 = JSON.parse(marView(s3.id, 2006));
  ok('NOMON: own reader/snapshot', r5.reader.reader === 'manual' && r5.packet.events.length === 4 && r5.packet.events[0].medicationName.startsWith('PLACEHOLDER Control'), JSON.stringify(r5.packet.events.map((e) => e.relativeOffsetHours)));
  await openMar(s3.url); await marChecks('NOMON', NM); await page.screenshot({ path: `${SHOTS}/${PFX}06-nomon-fresh-mar.png`, fullPage: true });
  ok('NOMON: no Monitoring tab', (await page.getByRole('tab', { name: /Monitoring/ }).count()) === 0);
  console.log('IDS', JSON.stringify({ ld05a: s1.id, retake: s2.id, nomon: s3.id, h1 }));
} finally { await browser.close(); }
ok('no failing RPC responses', rpcErrors.length === 0, rpcErrors.join(' | '));
console.log(failed ? `${failed} failed` : 'all passed'); process.exit(failed ? 1 : 0);
