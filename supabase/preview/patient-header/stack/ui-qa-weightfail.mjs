// ISOLATED p90hdr PREVIEW ONLY. Headless-Chrome QA of the weight read-failure handling (synthetic data only).
// The vitals FAILURE is simulated inside this browser only (request interception of the cutoff-scoped vitals RPC);
// nothing on the gateway, the preview DB or any shared system is changed. Usage: node ui-qa-weightfail.mjs <app-url>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP] = process.argv.slice(2);
const B = process.env.HOME + '/p90hdr-backend';
const accounts = JSON.parse(fs.readFileSync(B + '/accounts.json'));
const cred = (n) => accounts.users.find((u) => u.email.includes(n));
const P = (s) => `9c900000-0000-4000-8000-000000000${s}`;
const A = { fresh402: 'a9000000-0000-4000-8000-0000000402b1', fresh101: 'a9000000-0000-4000-8000-0000000101b1' };
const VITALS_RPC = '**/rest/v1/rpc/emr_vitals_flowsheet_attempt_rows*';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', ...(process.env.HOST_MAP ? ['--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ' + process.env.HOST_MAP] : [])] });
const out = [];
const shot = async (page, name) => page.screenshot({ path: `${B}/qa/WF_${name}.png` });
try {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
  // fault: null (pass through) | 'all' | a patient id (fail only that chart) | { emptyFor: patientId } | { delayFor, ms }
  let fault = null;
  await page.route(VITALS_RPC, async (route) => {
    const body = JSON.parse(route.request().postData() || '{}');
    const pid = body.p_patient_id;
    if (fault === 'all' || fault === pid) return route.fulfill({ status: 503, contentType: 'application/json', body: '{"message":"preview fault: vitals unavailable"}' });
    if (fault?.emptyFor === pid) return route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
    if (fault?.delayFor === pid) await new Promise((r) => setTimeout(r, fault.ms));
    return route.continue();
  });
  const login = async (u) => {
    await page.goto(APP + '/login'); await page.waitForSelector('input[type=email]', { timeout: 30000 });
    await page.fill('input[type=email]', u.email); await page.fill('input[type=password]', u.password); await page.click('button[type=submit]');
    await page.waitForURL((x) => !/\/login/.test(x.pathname), { timeout: 30000 });
  };
  const txt = async (sel, ms = 15000) => {
    try { await page.waitForSelector(sel, { timeout: ms });
      await page.waitForFunction((s) => { const t = document.querySelector(s)?.textContent ?? ''; return t && !/loading|…/i.test(t); }, sel, { timeout: ms }).catch(() => {});
      return (await page.textContent(sel))?.trim().replace(/\s+/g, ' '); } catch { return '<absent>'; }
  };
  const has = async (sel) => (await page.$(sel)) !== null;
  // In-app navigation (keeps the SPA and its shared vitals state alive, like a learner switching charts).
  const spaGo = async (path) => { await page.evaluate((p) => { history.pushState({}, '', p); dispatchEvent(new PopStateEvent('popstate')); }, new URL(APP + path).pathname + new URL(APP + path).search); };
  const emr = (aid, rid, ps) => `/emr?assignmentId=${aid}&roomId=${rid}&patientId=${P(ps)}&tab=vitals`;

  await login(cred('learner.b'));

  // 1) Banner: failure -> Unavailable + Retry; Retry (fault cleared) -> 12 kg.
  fault = 'all';
  await page.goto(`${APP}/assignment/${A.fresh402}`); await page.waitForLoadState('networkidle').catch(() => {});
  const b1 = await txt('[data-testid=banner-weight]'); const b1retry = await has('[data-testid=banner-weight-retry]'); await shot(page, '1-banner-failure');
  fault = null; await page.click('[data-testid=banner-weight-retry]'); await page.waitForTimeout(1500);
  const b2 = await txt('[data-testid=banner-weight]'); await shot(page, '1-banner-recovered');
  out.push({ flow: 'banner failure -> retry', failure: b1, retry_button: b1retry, after_retry: b2 });

  // 2) EMR header + Vitals: failure -> Unavailable in both; one Retry (Vitals card) recovers both.
  fault = 'all';
  await page.goto(APP + emr(A.fresh402, 9402, '402')); await page.waitForLoadState('networkidle').catch(() => {});
  const h1 = await txt('[data-testid=emr-header-weight]'), v1 = await txt('[data-testid=vitals-weight]'), s1 = await txt('[data-testid=vitals-weight-source]', 3000);
  const e1 = await has('[data-testid=vitals-load-error]'), hr1 = await has('[data-testid=emr-header-weight-retry]'); await shot(page, '2-emr-failure');
  fault = null; await page.click('[data-testid=vitals-weight-retry]'); await page.waitForTimeout(2000);
  const h2 = await txt('[data-testid=emr-header-weight]'), v2 = await txt('[data-testid=vitals-weight]'), e2 = await has('[data-testid=vitals-load-error]'); await shot(page, '2-emr-recovered');
  out.push({ flow: 'EMR header + Vitals failure -> Vitals retry', header: h1, vitals: v1, vitals_source: s1, list_error: e1, header_retry_button: hr1, after_retry: { header: h2, vitals: v2, list_error: e2 } });

  // 2b) Header Retry also recovers the Vitals card (shared state).
  fault = 'all';
  await page.goto(APP + emr(A.fresh402, 9402, '402')); await page.waitForLoadState('networkidle').catch(() => {});
  const h3 = await txt('[data-testid=emr-header-weight]');
  fault = null; await page.click('[data-testid=emr-header-weight-retry]'); await page.waitForTimeout(2000);
  out.push({ flow: 'EMR header retry', failure: h3, after_retry: { header: await txt('[data-testid=emr-header-weight]'), vitals: await txt('[data-testid=vitals-weight]') } });

  // 3) Confirmed empty (successful read, no rows) -> patient record fallback 16.2 kg in all three.
  fault = { emptyFor: P('402') };
  await page.goto(`${APP}/assignment/${A.fresh402}`); await page.waitForLoadState('networkidle').catch(() => {});
  const eb = await txt('[data-testid=banner-weight]');
  await page.goto(APP + emr(A.fresh402, 9402, '402')); await page.waitForLoadState('networkidle').catch(() => {});
  out.push({ flow: 'confirmed empty read', banner: eb, header: await txt('[data-testid=emr-header-weight]'), vitals: await txt('[data-testid=vitals-weight]'), vitals_source: await txt('[data-testid=vitals-weight-source]', 3000) });
  await shot(page, '3-empty-fallback');
  fault = null;

  // 4) Chart switch (in-app): 402 failing -> switch to 101 -> 78 kg, no Unavailable / Retry carried over.
  fault = P('402');
  await page.goto(APP + emr(A.fresh402, 9402, '402')); await page.waitForLoadState('networkidle').catch(() => {});
  const c1 = await txt('[data-testid=emr-header-weight]');
  await spaGo(emr(A.fresh101, 9101, '101')); await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(2000);
  const c2 = { header: await txt('[data-testid=emr-header-weight]'), vitals: await txt('[data-testid=vitals-weight]'), header_retry: await has('[data-testid=emr-header-weight-retry]'), list_error: await has('[data-testid=vitals-load-error]') };
  await shot(page, '4-switch-emr');
  // Banner: same on the assignment page.
  await page.goto(`${APP}/assignment/${A.fresh402}`); await page.waitForLoadState('networkidle').catch(() => {});
  const c3 = await txt('[data-testid=banner-weight]');
  await spaGo(`/assignment/${A.fresh101}`); await page.waitForTimeout(3000);
  const c4 = { banner: await txt('[data-testid=banner-weight]'), retry: await has('[data-testid=banner-weight-retry]') };
  await shot(page, '4-switch-banner');
  out.push({ flow: 'chart switch', emr_402_failed: c1, emr_after_switch_to_101: c2, banner_402_failed: c3, banner_after_switch_to_101: c4 });

  // 5) Out-of-order: 402's read held 4 s, switch to 101 immediately; 402's late answer must not land on 101.
  fault = { delayFor: P('402'), ms: 4000 };
  await page.goto(APP + emr(A.fresh101, 9101, '101')); await page.waitForLoadState('networkidle').catch(() => {});
  await spaGo(emr(A.fresh402, 9402, '402')); await page.waitForTimeout(300);
  await spaGo(emr(A.fresh101, 9101, '101')); await page.waitForTimeout(6000);
  out.push({ flow: 'out-of-order (402 late)', header: await txt('[data-testid=emr-header-weight]'), vitals: await txt('[data-testid=vitals-weight]') });
  await shot(page, '5-out-of-order');
  fault = null;
} finally { await browser.close(); }
console.log(JSON.stringify(out, null, 1));
