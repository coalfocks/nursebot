// Headless-Chrome QA of the ISOLATED p91adm Admin > Patients preview (synthetic data only). One flow at a time.
// Usage: HOST_MAP=<public-ip> node ui-qa.mjs <app-url>   (prints PASS/FAIL lines only; never prints credentials)
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const [APP] = process.argv.slice(2);
const accounts = JSON.parse(fs.readFileSync(process.env.HOME + '/p91adm-backend/accounts.json'));
const cred = (k) => accounts.users.find((u) => u.email === `p91adm.${k}@example.test`);
const S = (c) => `a0000000-0000-4000-8000-00000000000${c}`;
const args = ['--no-sandbox', ...(process.env.HOST_MAP ? [`--host-resolver-rules=MAP skribert.tail12cdf0.ts.net ${process.env.HOST_MAP}`] : [])];
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args });
const results = [];
const check = (name, ok, detail = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` [${detail}]` : ''}`);
const writes = [];

async function flow(name, user, fn) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 1000 } });
  const page = await ctx.newPage();
  page.on('request', (r) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(r.method()) && /\/rest\/v1\/(?!rpc\/admin_list_school_patients)/.test(r.url())) writes.push(`${name} ${r.method()} ${new URL(r.url()).pathname}`);
  });
  try {
    await page.goto(APP + '/login');
    await page.waitForSelector('input[type=email]', { timeout: 30000 });
    const u = cred(user);
    await page.fill('input[type=email]', u.email);
    await page.fill('input[type=password]', u.password);
    await page.click('button[type=submit]');
    await page.waitForURL((x) => !/\/login/.test(x.pathname), { timeout: 30000 });
    await fn(page);
  } catch (e) {
    check(`${name}: flow error`, false, String(e?.message ?? e).slice(0, 160));
  } finally {
    await ctx.close();
  }
}

const rows = (page) => page.locator('[data-testid=admin-patient-row]');
const settle = async (page, n) => {
  await page.waitForFunction((want) => {
    const loading = Array.from(document.querySelectorAll('p')).some((p) => p.textContent === 'Loading patients...');
    const count = document.querySelectorAll('[data-testid=admin-patient-row]').length;
    return !loading && (want == null || count === want);
  }, n, { timeout: 20000 }).catch(() => {});
};
const counts = (page) => page.evaluate(() => {
  const all = Array.from(document.querySelectorAll('[data-testid=admin-patient-row]'));
  const txt = all.map((r) => r.textContent ?? '');
  return {
    total: all.length,
    owned: all.filter((r) => r.getAttribute('data-access') === 'owned').length,
    shared: all.filter((r) => r.getAttribute('data-access') === 'shared').length,
    legacy: all.filter((r) => r.getAttribute('data-access') === 'all').length,
    defaultBadge: txt.filter((t) => t.includes('Default · All schools')).length,
    sharedRoomBadge: txt.filter((t) => t.includes('Shared room')).length,
    sharedWithEdit: all.filter((r) => r.getAttribute('data-access') === 'shared' && /Edit|Delete/.test(r.textContent ?? '')).length,
    sharedReadOnly: all.filter((r) => r.getAttribute('data-access') === 'shared' && (r.textContent ?? '').includes('Read-only')).length,
    ownedWithEdit: all.filter((r) => r.getAttribute('data-access') !== 'shared' && /Edit/.test(r.textContent ?? '')).length,
    ld04Rows: txt.filter((t) => t.includes('L&D 04')).length,
    ld04Grouped: txt.some((t) => t.includes('L&D 04 A/B/C')),
    excluded: txt.filter((t) => /SYN-X-|SYN-PRIV|SYN-REVERSE|SYN-DEL-A/.test(t)).length,
  };
});
const has = (page, m) => page.evaluate((x) => Array.from(document.querySelectorAll('[data-testid=admin-patient-row]')).some((r) => (r.textContent ?? '').includes(x)), m);
const selectSchool = (page, id) => page.selectOption('select', id ?? 'all');

await flow('new-school admin', 'admin.new', async (page) => {
  await page.goto(APP + '/admin/patients'); await settle(page, 57);
  const c = await counts(page);
  check('new school inheritance: 57 rows, 0 own, all Default · All schools', c.total === 57 && c.owned === 0 && c.defaultBadge === 57, `${c.total}/${c.owned}/${c.defaultBadge}`);
  check('new school: L&D 04 one row, stage labels grouped', c.ld04Rows === 1 && c.ld04Grouped);
  check('new school: exclusions absent (QA/00/0101/archived/deleted/private/reverse)', c.excluded === 0);
  check('new school: restricted rooms absent', !(await has(page, 'SYN-R-')));
  check('school admin: no actions column', (await page.locator('th', { hasText: 'Actions' }).count()) === 0);
});

await flow('school admin A', 'admin.a', async (page) => {
  await page.goto(APP + '/admin/patients'); await settle(page, 60);
  const c = await counts(page);
  check('existing school A: 4 own + 56 shared, no duplicates', c.total === 60 && c.owned === 4 && c.shared === 56, `${c.total}/${c.owned}/${c.shared}`);
  check('school A: L&D 05 (owned) one row, labels grouped', (await page.locator('[data-testid=admin-patient-row][data-access=owned]', { hasText: 'L&D 05 A/B/C' }).count()) === 1);
  check('school A: listed-school room shows Shared room badge', c.sharedRoomBadge === 1 && (await has(page, 'SYN-R-LISTED')));
  check('school A: primary-only room of R not leaking', !(await has(page, 'SYN-R-PRIMARY')));
});

await flow('school admin B', 'admin.b', async (page) => {
  await page.goto(APP + '/admin/patients'); await settle(page, 60);
  const c = await counts(page);
  check('school B: 3 own + 57 shared; R rooms not leaking', c.total === 60 && c.owned === 3 && !(await has(page, 'SYN-R-LISTED')) && !(await has(page, 'SYN-R-PRIMARY')), `${c.total}/${c.owned}`);
});

await flow('scoped super admin', 'scoped-superadmin', async (page) => {
  await page.goto(APP + '/admin/patients'); await settle(page);
  await selectSchool(page, S('a')); await settle(page, 60);
  let c = await counts(page);
  check('scoped super admin A: owned editable, shared read-only', c.total === 60 && c.ownedWithEdit === 4 && c.sharedWithEdit === 0 && c.sharedReadOnly === 56, `${c.total}/${c.ownedWithEdit}/${c.sharedWithEdit}/${c.sharedReadOnly}`);
  const tip = await page.locator('[data-testid=admin-patient-row][data-access=shared] span[title]').first().getAttribute('title');
  check('read-only tooltip present', /Read-only here/.test(tip ?? ''));
  await page.locator('[data-testid=admin-patient-row][data-access=owned]').first().getByRole('button', { name: /Edit/ }).click();
  const editing = await page.getByRole('heading', { name: 'Edit Patient' }).count();
  await selectSchool(page, S('d')); await settle(page, 57);
  c = await counts(page);
  check('switch while editing: edit cleared, new school rows only', editing === 1 && (await page.getByRole('heading', { name: 'Create Patient' }).count()) === 1 && c.total === 57 && c.owned === 0, `${editing}/${c.total}/${c.owned}`);
  // Stale response: delay school A's response, switch to the new school before it lands.
  await page.route('**/rest/v1/rpc/admin_list_school_patients', async (route) => {
    const body = route.request().postData() ?? '';
    if (body.includes(S('a'))) await new Promise((r) => setTimeout(r, 3000));
    await route.continue();
  });
  await selectSchool(page, S('a'));
  await page.waitForTimeout(300);
  await selectSchool(page, S('d'));
  await settle(page, 57); await page.waitForTimeout(3500);
  c = await counts(page);
  check('stale school A response ignored after switching to new school', c.total === 57 && c.owned === 0, `${c.total}/${c.owned}`);
  await page.unroute('**/rest/v1/rpc/admin_list_school_patients');
});

await flow('super admin', 'superadmin', async (page) => {
  await page.goto(APP + '/admin/patients'); await settle(page);
  await selectSchool(page, null); await settle(page, 71);
  let c = await counts(page);
  check('super admin unscoped: legacy all-live list, editable', c.total === 71 && c.legacy === 71 && c.ownedWithEdit === 71, `${c.total}/${c.legacy}`);
  await selectSchool(page, S('f')); await settle(page, 59);
  c = await counts(page);
  check('restricted school R: 57 + primary-only + listed', c.total === 59 && (await has(page, 'SYN-R-PRIMARY')) && (await has(page, 'SYN-R-LISTED')), `${c.total}`);
  check('ownerless linked charts shown read-only (ED 20 row)', (await page.locator('[data-testid=admin-patient-row][data-access=shared]', { hasText: 'SYN-T-ED 20' }).count()) === 1);
  // Error state: school B fails; old rows must not remain.
  await page.route('**/rest/v1/rpc/admin_list_school_patients', (route) =>
    (route.request().postData() ?? '').includes(S('b'))
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"message":"synthetic failure"}' })
      : route.continue());
  await selectSchool(page, S('b'));
  await page.waitForSelector('[role=alert]', { timeout: 15000 }).catch(() => {});
  c = await counts(page);
  check('error state: alert shown, no stale rows', (await page.locator('[role=alert]').count()) === 1 && c.total === 0, `${c.total}`);
  await page.unroute('**/rest/v1/rpc/admin_list_school_patients');
  await page.getByRole('button', { name: 'Retry' }).click(); await settle(page, 60);
  c = await counts(page);
  check('error retry recovers school B', c.total === 60 && (await page.locator('[role=alert]').count()) === 0, `${c.total}`);
});

await flow('learner', 'learner', async (page) => {
  await page.goto(APP + '/admin/patients'); await page.waitForTimeout(2500);
  check('learner: no admin patients list', (await rows(page).count()) === 0 && !/\/admin\/patients/.test(new URL(page.url()).pathname), new URL(page.url()).pathname);
});

check('no patient/room writes from the UI during QA', writes.length === 0, writes.slice(0, 3).join('; '));
await browser.close();
console.log(results.join('\n'));
console.log(`TOTAL ${results.filter((r) => r.startsWith('PASS')).length} PASS / ${results.filter((r) => r.startsWith('FAIL')).length} FAIL`);
