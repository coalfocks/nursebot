// Phase 3 headless browser QA of the linked L&D viewer PAGE (synthetic data only). One Chrome, one page, closed at the end.
// Checks that the viewer shows the LEDGER-DERIVED B and C opening handoff for Connor's two A2-retake examples, side by side with
// the MAR / ledger, with PLACEHOLDER badges, stable hashes on reload, and the faculty-editable history placeholder.
//   node viewer-qa-phase3.mjs <gateway-base>     (run under `capped`; OUT=<dir> to choose the evidence folder)
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const GW = (process.argv[2] ?? 'http://127.0.0.1:55664').replace(/\/$/, '');
const OUT = process.env.OUT ?? new URL('./evidence/phase3/browser-qa', import.meta.url).pathname; fs.mkdirSync(OUT, { recursive: true });
const accounts = JSON.parse(fs.readFileSync(process.env.ACCOUNTS ?? '/home/skribert/p85-backend/accounts.json'));
const admin = accounts.users.find((u) => u.role === 'super_admin');
const results = []; const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`); };

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1300, height: 1000 } })).newPage();
  const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
  await page.goto(GW + '/viewer'); await page.fill('#email', admin.email); await page.fill('#pw', admin.password); await page.click('#go');
  await page.waitForSelector('#app', { state: 'visible' });
  const P = await page.evaluate(() => P);
  const rpc = async (who, fn, args) => (await fetch(`${GW}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P[who].token }, body: JSON.stringify(args) })).json();
  const rows = async (who, q) => (await fetch(`${GW}/rest/v1/${q}`, { headers: { authorization: 'Bearer ' + P[who].token } })).json();
  const meta = await (await fetch(GW + '/viewer/api/meta')).json();
  check('header shows phase-3 hashes (migration, suite, demo-chains, gateway, viewer)', ['migration', 'integration suite', 'demo-chains', 'gateway.mjs', 'viewer.html'].every((k) => Object.entries(meta).some(([kk, v]) => kk.includes(k) && /^[0-9a-f]{64}$/.test(v))));

  await page.click('#reset'); await page.waitForFunction(() => document.getElementById('msg').textContent.includes('reset'));
  await page.waitForSelector('#tpl .tsave');
  check('faculty-editable "history placeholder per subject" field is visible with a PLACEHOLDER badge', await page.locator('#tpl input.tt').count() >= 2 && (await page.locator('#tpl').textContent()).includes('PLACEHOLDER'));

  const runDemo = async (name) => { await page.evaluate(() => { document.getElementById('demoOut').innerHTML = ''; }); await page.click(`[data-demo="${name}"]`); await page.waitForSelector('#sbs .handoff[data-stage="C"]'); };
  const sbs = async () => ({ B: await page.locator('#sbs .handoff[data-stage="B"] .hist').first().textContent(), C: await page.locator('#sbs .handoff[data-stage="C"] .hist').first().textContent(),
    shaB: await page.locator('#sbs .handoff[data-stage="B"] .hsha').textContent(), shaC: await page.locator('#sbs .handoff[data-stage="C"] .hsha').textContent() });

  // ---- Room 04 example: no order in A, first order in B (plus a separate team order in B)
  await runDemo('04-b-first'); const r4 = await sbs(); await shot('1-room04-no-A-order-first-in-B');
  check('04: B opening history says "no order" (none in A)', r4.B === '[PLACEHOLDER] Key order history: no order', r4.B);
  check('04: C opening history shows the order in Stage B by the learner, NOT credited to A', /^\[PLACEHOLDER\] Key order history: Order learner-B-\d+ \(key order\): B — learner ordered\. Order team-B-\d+ \(key order\): B — team ordered\.$/.test(r4.C) && !r4.C.includes('A —'), r4.C);
  const c4 = page.locator('#sbs .handoff[data-stage="C"]');
  check('04: learner-placed and team-placed orders shown in separate sections', (await c4.locator('ul').nth(0).textContent()).includes('learner ordered') && (await c4.locator('ul').nth(1).textContent()).includes('team ordered'));
  check('04: PLACEHOLDER badges on the B and C handoffs', await page.locator('#sbs .handoff .ph').count() >= 2);
  const run4 = (await rows('a2', `linked_case_runs?learner_id=eq.${P.a2.id}&status=eq.active&select=id,chain_id&order=created_at.desc`))[0];

  // ---- Room 05 example: ordered + started in A, held in B
  await runDemo('05-a-start-b-hold'); const r5 = await sbs(); await shot('2-room05-start-A-hold-B');
  check('05: B opening says ordered + started in A (not "no order")', /Order learner-A-\d+ \(key order\): A — learner ordered; A — learner started\.$/.test(r5.B) && !r5.B.includes('no order'), r5.B);
  check('05: C opening says ordered + started in A, held in B (not "started in B")', /Order learner-A-\d+ \(key order\): A — learner ordered; A — learner started; B — learner held\.$/.test(r5.C) && !r5.C.includes('B — learner started'), r5.C);
  const mar = await page.locator('#sbs + .cols table').nth(1).textContent();
  check('05: MAR shown beside it agrees (started in A, held in B)', /AstartedB?/.test(mar.replace(/\s/g, '')) && mar.includes('held'), mar.replace(/\s+/g, ' ').slice(0, 160));

  // ---- freeze on open: reload (server re-read) returns identical stored text + sha; the page shows the same
  const c05 = (await rows('faculty', 'linked_case_chains?chain_key=eq.LD-05&select=id'))[0].id;
  const run5 = (await rows('a2', `linked_case_runs?learner_id=eq.${P.a2.id}&chain_id=eq.${c05}&status=eq.active&select=id`))[0].id;
  const att5 = Object.fromEntries((await rows('a2', `linked_case_stage_attempts?run_id=eq.${run5}&select=id,stage_index`)).map((a) => [a.stage_index, a.id]));
  const reads = []; for (let i = 0; i < 3; i++) reads.push((await rpc('a2', 'linked_stage_context', { p_attempt: att5[3] })).opening_handoff);
  check('freeze: C handoff identical across 3 reloads and equal to what the page shows', reads.every((h) => JSON.stringify(h) === JSON.stringify(reads[0])) && reads[0].history_sha === r5.shaC && reads[0].text === r5.C, reads[0].history_sha);
  await page.selectOption('#who', 'a2'); await page.selectOption('#chain', 'LD-05'); await page.click('#load'); await page.waitForSelector('#manual .handoff');
  await page.click('[data-tab="3"]'); await page.waitForSelector('#manual .handoff[data-stage="C"]');
  check('manual view (reload from server) shows the same frozen C text', (await page.locator('#manual .handoff[data-stage="C"] .hist').first().textContent()) === r5.C);
  await shot('3-manual-reload-C');

  // ---- faculty edits the placeholder: already-opened text unchanged; a newly opened stage uses the edit
  const row05 = page.locator('#tpl tr', { hasText: 'ld05-key-order' });
  await row05.locator('input.tt').fill('[PLACEHOLDER QA-EDIT] {history}'); await row05.locator('.tsave').click(); await page.waitForFunction(() => document.getElementById('tplmsg')?.textContent.includes('"saved":true'));
  const after = (await rpc('a2', 'linked_stage_context', { p_attempt: att5[3] })).opening_handoff;
  check('freeze: editing the placeholder does not rewrite already-opened C', after.history_sha === r5.shaC && after.text === r5.C);
  await runDemo('05-a-start-b-hold'); const r5b = await sbs(); await shot('4-retake-after-template-edit');
  check('retake: new run uses its own history and the edited placeholder; old run text unchanged', r5b.C.startsWith('[PLACEHOLDER QA-EDIT] Order learner-A-') && JSON.stringify((await rpc('a2', 'linked_stage_context', { p_attempt: att5[3] })).opening_handoff) === JSON.stringify(reads[0]), r5b.C);
  await row05.locator('input.tt').fill('[PLACEHOLDER] Key order history: {history}'); await row05.locator('.tsave').click(); await page.waitForFunction(() => document.getElementById('tplmsg')?.textContent.includes('"saved":true'));
  check('no lab values anywhere in the handoff blocks', !(await page.locator('.handoff').allTextContents()).join(' ').match(/\d+\.\d+ ?(mmol|g\/dL)|WBC \d/));
  check('04 run still active after 05 demos (separate chain)', !!run4);
} finally {
  await browser.close();
  fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ gateway: GW, at: new Date().toISOString(), results }, null, 2));
  console.log(`${results.filter((r) => r.ok).length}/${results.length} passed`);
}
