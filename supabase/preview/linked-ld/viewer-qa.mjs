// Headless browser QA of the linked L&D test viewer PAGE (synthetic data only). One Chrome, one page, closed at the end.
//   EXPECT=bug   node viewer-qa.mjs <gateway-base>   -> confirms the old build lets "Sign a note" from the Stage A tab write into open B
//   EXPECT=fixed node viewer-qa.mjs <gateway-base>   -> confirms historical tabs are read-only, server rejects, A stays frozen, state clears
// Uses playwright-core from ~/skriber-fe and the system Chrome. Run it under `capped`.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const GW = (process.argv[2] ?? 'http://127.0.0.1:55664').replace(/\/$/, ''), EXPECT = process.env.EXPECT ?? 'fixed';
const OUT = process.env.OUT ?? new URL('./evidence/browser-qa-' + EXPECT, import.meta.url).pathname; fs.mkdirSync(OUT, { recursive: true });
const accounts = JSON.parse(fs.readFileSync(process.env.ACCOUNTS ?? '/home/skribert/p85-backend/accounts.json'));
const admin = accounts.users.find((u) => u.role === 'super_admin');
const results = []; const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`); };

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
try {
  const page = await (await browser.newContext({ viewport: { width: 1300, height: 1000 } })).newPage();
  const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
  const btn = (name) => page.locator('#manual button', { hasText: name });
  const idle = () => page.waitForLoadState('networkidle');
  await page.goto(GW + '/viewer'); await page.fill('#email', admin.email); await page.fill('#pw', admin.password); await page.click('#go');
  await page.waitForSelector('#app', { state: 'visible' });
  const P = await page.evaluate(() => window.__P ?? P);
  const rpc = async (who, fn, args) => (await fetch(`${GW}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + P[who].token }, body: JSON.stringify(args) })).json();
  const rows = async (who, q) => (await fetch(`${GW}/rest/v1/${q}`, { headers: { authorization: 'Bearer ' + P[who].token } })).json();

  await page.click('#reset'); await page.waitForFunction(() => document.getElementById('msg').textContent.includes('reset'));
  await page.selectOption('#who', 'a1'); await page.selectOption('#chain', 'LD-04'); await page.click('#load'); await idle();
  await btn('Start a run').click(); await page.waitForSelector('[data-tab="1"]');
  if (EXPECT === 'fixed') {   // give A real content so its frozen hash covers rows, not just []
    await page.fill('#noteTitle', '[Placeholder] QA note A'); await btn('Sign a note').click(); await page.waitForFunction(() => document.getElementById('actout')?.textContent.includes('"recorded":true'));
    await btn('Place key order').click(); await page.waitForFunction(() => document.getElementById('actout')?.textContent.includes('"state":"ordered"'));
  }
  await btn('Complete this stage').click(); await page.waitForSelector('[data-tab="1"]:has-text("completed")');
  await btn('Open next stage').click(); await page.waitForSelector('[data-tab="2"]:has-text("open")');
  const run = (await rows('a1', `linked_case_runs?learner_id=eq.${P.a1.id}&status=eq.active&select=id`))[0].id;
  const att = Object.fromEntries((await rows('a1', `linked_case_stage_attempts?run_id=eq.${run}&select=id,stage_index,frozen_sha`)).map((a) => [a.stage_index, a]));
  const shaA0 = att[1].frozen_sha;
  const liveSha = async () => (await rpc('a1', 'linked_stage_context', { p_attempt: att[1].id })).stage.frozen_sha;
  const notesIn = async (n) => (await rows('a1', `linked_case_ledger?attempt_id=eq.${att[n].id}&kind=eq.note&select=event_id`)).length;

  // ---- the reported bug: with B open, select completed A, press "Sign a note"
  await page.click('[data-tab="1"]'); await page.waitForSelector('[data-tab="1"].on'); await shot('1-stageA-tab-selected-while-B-open');
  const sign = btn('Sign a note'); const present = await sign.count() > 0, enabled = present && await sign.first().isEnabled();
  if (enabled) { await sign.first().click(); await idle(); await page.waitForFunction(() => document.getElementById('actout')?.textContent.includes('Server answer')); }
  const bNotes = await notesIn(2), aNotes = (await notesIn(1)) - (EXPECT === 'fixed' ? 1 : 0), out = await page.locator('#actout').textContent().catch(() => '');
  await shot('2-after-sign-note-from-A-tab');
  if (EXPECT === 'bug') {
    check('BUG REPRODUCED: "Sign a note" is enabled on the completed Stage A tab', enabled);
    check('BUG REPRODUCED: the click wrote a signed note into open Stage B', bNotes === 1, { bNotes, aNotes, out });
  } else {
    check('Stage A tab (completed) shows no enabled write controls', !enabled && await page.locator('#manual [data-act]:not([disabled]):not([data-act="abandon"])').count() === 0, { present, enabled });
    check('Stage A tab shows the read-only banner', await page.locator('#manual .readonly').count() === 1);
    check('nothing was written to B or A from the A tab', bNotes === 0 && aNotes === 0, { bNotes, aNotes });
    // direct calls with A's attempt id (as if a stale tab or a hand-crafted request): rejected server-side
    const direct = await rpc('a1', 'linked_record', { p_attempt: att[1].id, p_event_id: 'qa-direct-a-note', p_kind: 'note', p_event: 'signed', p_subject: 'note-x', p_payload: { label: 'x' } });
    const directTeam = await rpc('faculty', 'linked_record_as', { p_attempt: att[1].id, p_origin: 'team', p_event_id: 'qa-direct-a-team', p_kind: 'order', p_event: 'ordered', p_subject: 'x', p_payload: { label: 'x' } });
    check('direct learner write to completed A is rejected (stage_not_open)', direct.recorded === false && direct.reason === 'stage_not_open', direct);
    check('direct team write to completed A is rejected (stage_not_open)', directTeam.recorded === false && directTeam.reason === 'stage_not_open', directTeam);
    check('A frozen sha unchanged after UI + direct write attempts', (await liveSha()) === shaA0 && aNotes === 0, { shaA0 });
    // B tab is the only writable tab; a note there lands in B
    await page.click('[data-tab="2"]'); await page.waitForSelector('[data-tab="2"].on');
    await page.fill('#noteTitle', '[Placeholder] QA note B'); await btn('Sign a note').click(); await page.waitForFunction(() => document.getElementById('actout')?.textContent.includes('"recorded":true'));
    check('on the open Stage B tab, Sign a note writes into B only', (await notesIn(2)) === 1 && (await notesIn(1)) === 1);
    await shot('3-stageB-note-signed');
    // stale state: draft text + selection must not survive a learner switch
    await page.fill('#noteTitle', 'DRAFT-SHOULD-NOT-SURVIVE'); await page.click('[data-tab="1"]');
    await page.selectOption('#who', 'a2'); await idle(); await page.waitForFunction(() => document.getElementById('manual').dataset.who === 'a2');
    check('switching learner clears the draft note, tab selection and cached stages', (await page.locator('#noteTitle').count()) === 0 && !(await page.content()).includes('DRAFT-SHOULD-NOT-SURVIVE') && (await page.locator('#manual [data-tab]').count()) === 0);
    await shot('4-after-learner-switch');
    // retake isolation: back to A1, draft in B, abandon + retake -> run 2, tab A open, no draft, old ids rejected
    await page.selectOption('#who', 'a1'); await page.waitForFunction(() => document.getElementById('manual').dataset.who === 'a1'); await page.waitForSelector('[data-tab="2"].on');
    await page.fill('#noteTitle', 'DRAFT-BEFORE-RETAKE'); await btn('Abandon run').click(); await page.waitForSelector('#manual button:has-text("Start a run (retake)")');
    await btn('Start a run (retake)').click(); await page.waitForSelector('[data-tab="1"].on:has-text("open")');
    const html = await page.content();
    check('retake: run 2 opens on Stage A with an empty draft and no carried selection', html.includes('Run 2') && !html.includes('DRAFT-BEFORE-RETAKE') && (await page.locator('#noteTitle').inputValue()) === '' && (await page.locator('#manual [data-tab]').count()) === 1);
    const stale = await rpc('a1', 'linked_record', { p_attempt: att[2].id, p_event_id: 'qa-stale-b', p_kind: 'note', p_event: 'signed', p_subject: 'n', p_payload: { label: 'x' } });
    check('stale run-1 Stage B id after the retake is rejected (run_not_active)', stale.recorded === false && stale.reason === 'run_not_active', stale);
    check('A of run 1 still frozen with the same sha after the retake', (await liveSha()) === shaA0);
    await shot('5-after-retake');
    // the viewer's own server-answer checks and the C comparisons
    for (const c of ['readonly', 'retake', 'reload']) {
      await page.click(`[data-check="${c}"]`); await page.waitForFunction((n) => document.getElementById('demoOut').textContent.includes('Check: ' + n), c, { timeout: 60000 });
      const t = await page.locator('#demoOut h3').first().textContent(); check(`viewer check "${c}" reports PASS`, t.includes('PASS'), t); await shot('6-check-' + c);
    }
    for (const [cmp, keys] of [['04-learner|04-team', ['c-learner-order', 'c-team-order']], ['05-ordered|05-held', ['c-ordered-only', 'c-held-after-start']]]) {
      await page.click(`[data-compare="${cmp}"]`); await page.waitForFunction((ks) => { const t = document.getElementById('demoOut').textContent; return t.includes('Stage C for both paths') && ks.every((k) => t.includes(k)); }, keys, { timeout: 60000 }).catch(() => {});
      const t = await page.locator('#demoOut').textContent();
      check(`compare ${cmp}: both C paths shown (${keys.join(' vs ')}), narrative and actual team orders in separate sections, PLACEHOLDER visible`,
        keys.every((k) => t.includes(k)) && t.includes('Team NARRATIVE') && t.includes('ACTUAL team orders') && (await page.locator('#demoOut .ph').count()) > 0);
      await shot('7-compare-' + cmp.replace('|', '-vs-'));
    }
    const nurse = await page.locator('#demoOut').textContent();
    check('nurse context shows no result values (no "[PLACEHOLDER value]" outside the EMR results list)', !(await page.locator('#demoOut .narr, #demoOut .teamord').allTextContents()).join(' ').includes('PLACEHOLDER value'));
  }
} finally { await browser.close(); }
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ expect: EXPECT, gateway: GW, at: new Date().toISOString(), results }, null, 1));
const failed = results.filter((r) => !r.ok).length; console.log(`${results.length - failed}/${results.length} passed`); process.exit(failed ? 1 : 0);
