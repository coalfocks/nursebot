// Headless-Chrome QA of the p90hdr patient-header preview (synthetic data only). Usage: node ui-qa.mjs <app-url> [learner|admin]
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP, ROLE = 'learner'] = process.argv.slice(2);
const B = process.env.HOME + '/p90hdr-backend';
const accounts = JSON.parse(fs.readFileSync(B + '/accounts.json'));
const cred = (n) => accounts.users.find((u) => u.email.includes(n));
const P = (s) => `9c900000-0000-4000-8000-000000000${s}`;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', ...(process.env.HOST_MAP ? ['--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ' + process.env.HOST_MAP] : [])] });
const out = [];
try {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
  const login = async (u) => {
    await page.goto(APP + '/login'); await page.waitForSelector('input[type=email]', { timeout: 30000 });
    await page.fill('input[type=email]', u.email); await page.fill('input[type=password]', u.password); await page.click('button[type=submit]');
    await page.waitForURL((u) => !/\/login/.test(u.pathname), { timeout: 30000 });
  };
  const txt = async (sel, ms = 15000) => {
    try { await page.waitForSelector(sel, { timeout: ms });
      await page.waitForFunction((s) => { const t = document.querySelector(s)?.textContent ?? ''; return t && !/loading|…/i.test(t); }, sel, { timeout: ms }).catch(() => {});
      return (await page.textContent(sel))?.trim().replace(/\s+/g, ' '); } catch { return '<absent>'; }
  };
  if (ROLE === 'learner') {
    // [label, assignmentId, roomId, patient suffix]
    const cases = [
      ['NEW 402', 'a9000000-0000-4000-8000-0000000402b1', 9402, '402'], ['NEW 101', 'a9000000-0000-4000-8000-0000000101b1', 9101, '101'],
      ['NEW L&D01', 'a9000000-0000-4000-8000-0000000111b1', 9111, '111'], ['NEW 206', 'a9000000-0000-4000-8000-0000000206b1', 9206, '206'],
      ['NEW DNR', 'a9000000-0000-4000-8000-0000000201b1', 9201, '201'], ['NEW CONFLICT-SET', 'a9000000-0000-4000-8000-0000000207b1', 9207, '207'],
      ['NEW DNR-SET', 'a9000000-0000-4000-8000-0000000205b1', 9205, '205'], ['NEW 00', 'a9000000-0000-4000-8000-0000000000b1', 9000, '000'],
      ['FRESH', 'a9000000-0000-4000-8000-0000000501b1', 9501, null, 'learner.b', 'd925ce9e-3340-4194-a424-f58e6b0fd430'], ['FRESH-DNR', 'a9000000-0000-4000-8000-0000000502b1', 9502, null, 'learner.b', '2e72936e-075e-48b2-8530-f26461307826'],
      ['NEW COMFORT', 'a9000000-0000-4000-8000-0000000302b1', 9302, '302'],
      ['OLD 402', 'a9000000-0000-4000-8000-000000040201', 9402, '402', 'learner.a'], ['OLD 101', 'a9000000-0000-4000-8000-000000010101', 9101, '101', 'learner.a'],
      ['OLD L&D01', 'a9000000-0000-4000-8000-000000011101', 9111, '111', 'learner.a'],
    ];
    let who = null;
    for (const [label, aid, rid, ps, user = 'learner.b', pidFull] of cases.filter((c) => new RegExp(process.env.ONLY ?? '.').test(c[0]))) {
      if (who !== user) { if (who) { await page.context().clearCookies(); await page.evaluate(() => localStorage.clear()); } await login(cred(user)); who = user; }
      await page.goto(`${APP}/assignment/${aid}`); await page.waitForLoadState('networkidle').catch(() => {});
      const bw = await txt('[data-testid=banner-weight]'), bc = await txt('[data-testid=banner-code-status]');
      await page.screenshot({ path: `${B}/qa/${label.replace(/\W+/g, '_')}-banner.png` });
      await page.goto(`${APP}/emr?assignmentId=${aid}&roomId=${rid}&patientId=${pidFull ?? P(ps)}&tab=vitals`); await page.waitForLoadState('networkidle').catch(() => {});
      const vw = await txt('[data-testid=vitals-weight]'), vs = await txt('[data-testid=vitals-weight-source]', 3000);
      const hw = await txt('[data-testid=emr-header-weight]', 5000), hc = await txt('[data-testid=emr-header-code-status]', 5000);
      await page.screenshot({ path: `${B}/qa/${label.replace(/\W+/g, '_')}-vitals.png` });
      out.push({ label, banner_weight: bw, vitals_weight: vw, emr_header_weight: hw, banner_code: bc, emr_header_code: hc, vitals_source: vs });
    }
  } else {
    page.on('dialog', async (d) => { out.push({ dialog: d.message().slice(0, 160) }); await d.accept(); });
    await login(cred('superadmin'));
    for (const room of ['SYN-FRESH', 'SYN-FRESH-DNR']) {
      await page.goto(`${APP}/admin/rooms`); await page.waitForLoadState('networkidle').catch(() => {});
      const heading = page.getByRole('heading', { name: `Room ${room}`, exact: true });
      await heading.waitFor({ timeout: 30000 }).catch(async (e) => { await page.screenshot({ path: B + '/qa/admin-fail.png' }); throw e; });
      await heading.locator('xpath=ancestor::div[1]/..').locator('button').first().click();
      const btn = page.getByRole('button', { name: 'Create patient' });
      await btn.first().waitFor({ timeout: 15000 }); await btn.first().click();
      await page.waitForTimeout(3000);
      await page.screenshot({ path: `${B}/qa/admin-create-${room}.png` });
      out.push({ created: room });
    }
  }
} finally { await browser.close(); }
console.log(JSON.stringify(out, null, 0).replace(/\},\{/g, '},\n{'));
