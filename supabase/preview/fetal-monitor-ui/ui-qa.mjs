// ISOLATED p89fm PREVIEW ONLY. Browser QA for the learner fetal monitor layout against the disposable fm-db stack (synthetic data).
// Usage: bash reset.sh && PW_CORE=<path to playwright-core> node ui-qa.mjs <accounts.json> <outDir> [baseUrl]
// One headless Chrome, one flow at a time: learner A opens room SYN-FM-STRIP -> Monitoring, then the same page is checked at
// 1920x1080, 1280x720, 731x411 (= 1280x720 at 175% zoom), 512x288 @2.5x (250% zoom) and 427x240 @3x (300% zoom).
// Never prints passwords.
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

const ROOM = 8901, ATT_A = 'a8900000-0000-4000-8000-0000000000a1', ATT_PP = 'a8900000-0000-4000-8000-0000000000a2', ATT_TU = 'a8900000-0000-4000-8000-0000000000b1';
const CASES = [
  // inline: expected to fit inside the EMR page as-is; full: expected to fit in the Full screen monitor view (34 px bar + stack).
  // Below 411 CSS px the stack stays 377 px (all 16 FHR numbers legible) and the full-screen view scrolls instead.
  { name: 'desktop-1920x1080', w: 1920, h: 1080, dsf: 1, stack: 490, inline: true, full: true },
  { name: 'laptop-1280x720', w: 1280, h: 720, dsf: 1, stack: 490, inline: true, full: true },
  { name: 'zoom175-731x411', w: 731, h: 411, dsf: 1.75, stack: 377, inline: false, full: true },
  { name: 'zoom250-512x288', w: 512, h: 288, dsf: 2.5, stack: 377, inline: false, full: false },
  { name: 'zoom300-427x240', w: 427, h: 240, dsf: 3, stack: 377, inline: false, full: false },
];

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox'] });
async function login(tag, vp = { width: 1280, height: 720 }, dsf = 1) {
  const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: dsf });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  const u = acct(tag);
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded' });
  await page.fill('input[type="email"]', u.email);
  await page.fill('input[type="password"]', u.password);
  await Promise.all([page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000, waitUntil: 'commit' }), page.click('button[type="submit"]')]);
  return { ctx, page };
}
async function openMonitoring(page, assignmentId, room) {
  await page.goto(`${BASE}/emr?assignmentId=${assignmentId}&roomId=${room}`, { waitUntil: 'domcontentloaded' });
  const tab = page.getByRole('tab', { name: /Monitoring/ }).first();
  // dispatch on the element itself: at high zoom the sticky patient banner can sit over the tab strip
  await tab.dispatchEvent('mousedown', { button: 0 }); await tab.focus(); await tab.evaluate((el) => el.click());
  await page.getByTestId('monitoring-chart').waitFor();
  await page.waitForFunction(() => (document.querySelector('[data-testid="trace-maternal"]')?.getAttribute('d') ?? '').startsWith('M'));
}
// Everything measured in the page, in CSS px.
const measure = (page, full) => page.evaluate((full) => {
  const svg = document.querySelector('[data-testid="monitoring-chart"]');
  if (full) document.querySelector('[data-testid="monitoring-section"]').scrollTop = 0; else svg.scrollIntoView({ block: 'end' });
  const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, height: b.height, width: b.width }; };
  const panels = ['fhr', 'toco', 'maternal', 'spo2'].map((k) => { const g = document.querySelector(`[data-testid="panel-${k}"]`); return g ? { key: k, ...r(g.querySelector('rect')) } : { key: k, missing: true }; });
  // what is actually on screen at each panel's top-left and bottom-right inner corners (sticky headers or clipping would show up here)
  const visible = panels.map((p) => !p.missing && [[p.left + 3, p.top + 3], [p.right - 3, p.bottom - 3]].every(([x, y]) => svg.contains(document.elementFromPoint(x, y))));
  const scrollers = []; for (let el = svg.parentElement; el; el = el.parentElement) { if (el.classList.contains('main-content') || el.dataset.testid === 'monitoring-section') continue; /* the page / overlay scroller, not a chart scroller */ const cs = getComputedStyle(el); if (/(auto|scroll|hidden)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 1 && el !== document.scrollingElement && el !== document.body) scrollers.push(el.className.slice(0, 60)); }
  const grid = ['fhr', 'toco', 'maternal', 'spo2'].map((k) => [...document.querySelectorAll(`[data-testid="vgrid-${k}"] [data-testid="vgrid-line"]`)].map((l) => l.getAttribute('x1')));
  const minutes = [...document.querySelectorAll('[data-testid="minute-label"]')].map((t) => ({ text: t.textContent, ...r(t), font: parseFloat(getComputedStyle(t).fontSize) * (svg.getBoundingClientRect().width / svg.viewBox.baseVal.width) }));
  const fhrTicks = [...document.querySelectorAll('[data-testid="scale-fhr"] [data-testid="scale-tick"]')].map((t) => Number(t.getAttribute('data-value')));
  const tocoLabels = [...document.querySelectorAll('[data-testid="scale-toco"] [data-testid="scale-label"]')].map((t) => t.textContent);
  return { vw: innerWidth, vh: innerHeight, svg: r(svg), panels, visible, scrollers, grid, minutes, fhrTicks, tocoLabels,
    docScrollW: document.documentElement.scrollWidth, supportStrip: !!document.querySelector('[data-testid="support-strip"]'),
    readout: document.querySelector('[data-testid="oximetry-readout"]')?.textContent ?? null,
    oxygenTimelineList: !!document.querySelector('[data-testid="oxygen-timeline"]'),
    oxygenTimelineText: document.body.innerText.includes('Oxygen and oximetry timeline'),
    fhrLabels: [...document.querySelectorAll('[data-testid="scale-fhr"] [data-testid="scale-label"]')].map((t) => Number(t.textContent)),
    intervalKey: (() => {
      const k = document.querySelector('[data-testid="interval-key"]'); const h = document.querySelector('[data-testid="monitor-header"]');
      if (!k) return null;
      // inline the measurement above scrolled the chart bottom into view; bring the header back on screen first
      if (!full) h.scrollIntoView({ block: 'end' }); // below the sticky patient banner (EMR chrome) at high zoom
      const kb = k.getBoundingClientRect(); const hb = h.getBoundingClientRect();
      const hit = document.elementFromPoint(kb.left + kb.width / 2, kb.top + kb.height / 2);
      const btn = document.querySelector('[data-testid="monitor-fullscreen-toggle"]').getBoundingClientRect();
      return { text: k.textContent, title: k.title, truncated: k.scrollWidth > k.clientWidth + 1, toggleOnScreen: btn.left >= 0 && btn.right <= innerWidth && btn.right <= hb.right + 1, inHeader: h.contains(k), clipped: kb.right > hb.right + 1 || kb.left < hb.left - 1 || kb.bottom > hb.bottom + 1 || kb.top < hb.top - 1,
        onScreen: kb.width > 0 && kb.top >= 0 && kb.bottom <= innerHeight && kb.left >= 0 && kb.right <= innerWidth, hit: !!hit && k.contains(hit) };
    })(),
    review: ['« 5 min', '‹ 1 min', '1 min ›', '5 min »'].every((n) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === n)) && !!document.querySelector('input[aria-label="Scroll tracing"]'),
    marks: !!document.querySelector('#mark-label') && [...document.querySelectorAll('button')].some((b) => /Mark current time/.test(b.textContent)),
    header: document.querySelector('[data-testid="monitor-header"]').getBoundingClientRect().height };
}, full);

const report = {};
try {
  for (const c of CASES) {
    const { ctx, page } = await login('learner.a', { width: c.w, height: c.h }, c.dsf);
    await openMonitoring(page, ATT_A, ROOM);
    await page.waitForTimeout(400);
    for (const full of [false, true]) {
    if (full) { await page.getByTestId('monitor-fullscreen-toggle').evaluate((el) => el.click()); await page.waitForTimeout(300); }
    const m = await measure(page, full);
    const mode = full ? 'fullscreen' : 'inline';
    report[`${c.name}-${mode}`] = m;
    await page.screenshot({ path: path.join(outDir, `${c.name}-${mode}.png`) });
    const tag = `[${c.name} ${mode}]`;
    const fits = m.panels.every((p) => !p.missing && p.top >= 0 && p.bottom <= m.vh && p.left >= 0 && p.right <= m.vw) && m.visible.every(Boolean);
    const expectFit = full ? c.full : c.inline;
    check(`${tag} all four channels fully visible = ${expectFit} (expected)`, fits === expectFit, JSON.stringify(m.panels.map((p) => [p.key, Math.round(p.top), Math.round(p.bottom)])) + ` visible=${JSON.stringify(m.visible)}`);
    if (full) check(`${tag} bar is 34 px and the stack starts right under it`, Math.abs(m.header - 34) <= 1 && Math.abs(m.svg.top - 34) <= 1, `bar ${m.header} svg.top ${m.svg.top}`);
    check(`${tag} viewport is ${c.w}x${c.h} CSS px`, m.vw === c.w && m.vh === c.h, `${m.vw}x${m.vh}`);
    check(`${tag} plot stack height ≈ ${c.stack} px`, Math.abs(m.svg.height - c.stack) <= 2, m.svg.height.toFixed(1));
    check(`${tag} four channels drawn`, m.panels.every((p) => !p.missing), m.panels.map((p) => p.key).join(','));
    check(`${tag} no inner scroll container around the chart`, m.scrollers.length === 0, m.scrollers.join(' | '));
    check(`${tag} chart is not wider than the viewport`, m.svg.right <= m.vw + 1 && m.svg.left >= -1, `${Math.round(m.svg.left)}..${Math.round(m.svg.right)} of ${m.vw} (page scrollWidth ${m.docScrollW})`);
    check(`${tag} 10 s grid lines at the same x in all four channels`, m.grid[0].length >= 59 && m.grid.every((g) => JSON.stringify(g) === JSON.stringify(m.grid[0])), `${m.grid.map((g) => g.length)}`);
    const mins = m.minutes;
    // >= 1 label per 2 minutes of a 10-minute view (one per minute when there is room), all above the first channel, none overlapping
    check(`${tag} minute labels above the first channel, not overlapping`, mins.length >= 5 && mins.every((t) => t.bottom <= m.panels[0].top + 1) && mins.slice(1).every((t, i) => t.left >= mins[i].right), `${mins.length} labels: ${mins.map((t) => t.text).join(' ')}`);
    if (c.w >= 731) check(`${tag} one label for every minute in the view`, mins.length >= 10, `${mins.length}`);
    check(`${tag} minute labels legible (≥ 10 CSS px)`, mins.every((t) => t.font >= 10), mins[0]?.font?.toFixed(1));
    check(`${tag} FHR ticks every 10 bpm, TOCO 0-100 scale`, JSON.stringify(m.fhrTicks) === JSON.stringify([60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210]) && m.tocoLabels.join() === '0,25,50,75,100');
    check(`${tag} oxygen timeline plot removed, applied-oxygen readout kept`, !m.supportStrip && /Support: /.test(m.readout ?? ''), m.readout);
    check(`${tag} review controls and time marks kept`, m.review && m.marks);
    check(`${tag} 16 FHR numbers (60..210 every 10 bpm)`, JSON.stringify(m.fhrLabels) === JSON.stringify([60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210]), `${m.fhrLabels.length}`);
    const KEY = '10 s per division · 1 min bold · FHR 10 bpm/row';
    const k = m.intervalKey;
    const keyOk = k?.text === KEY && k.title === KEY && k.inHeader && !k.clipped && k.onScreen && k.hit && k.toggleOnScreen;
    // up to 175% zoom (731 px wide) the whole key is shown; at 250-300% it may truncate with an ellipsis (full text in title) so the Full screen button stays reachable
    if (c.w >= 731) check(`${tag} interval key fully visible in the header`, keyOk && !k.truncated, JSON.stringify(k));
    // inline at 250-300% the sticky patient banner (EMR chrome) covers the header at every scroll position, as it covers the plots (inline fit is expected false there); full screen is the remedy
    else if (full) check(`${tag} interval key in the header (may truncate), Full screen button still on screen`, keyOk, JSON.stringify(k));
    else check(`${tag} interval key in the header (may truncate), Full screen button in the bar (covered-by-banner not asserted inline)`, k?.text === KEY && k.title === KEY && k.inHeader && !k.clipped && k.toggleOnScreen, JSON.stringify(k));
    check(`${tag} no 'Oxygen and oximetry timeline' block for the learner`, !m.oxygenTimelineText && !m.oxygenTimelineList);
    }
    await ctx.close();
  }
  // Time mark + review round trip once (desktop), and the full page for context.
  {
    const { ctx, page } = await login('learner.a');
    await openMonitoring(page, ATT_A, ROOM);
    await page.fill('#mark-label', 'QA mark');
    await page.getByRole('button', { name: /Mark current time/ }).click();
    check('time mark drawn on the chart', await page.getByTestId('chart-mark').count() === 1);
    await page.getByRole('button', { name: '‹ 1 min' }).click();
    check('review history works', /Reviewing history/.test(await page.getByTestId('live-badge').textContent()));
    await page.screenshot({ path: path.join(outDir, 'laptop-1280x720-fullpage.png'), fullPage: true });
    await ctx.close();
  }
  // Full screen at 175% zoom (731x411): scroll down to the marks, View / page back / Return to live each bring the strip back to the top.
  {
    const { ctx, page } = await login('learner.a', { width: 731, height: 411 }, 1.75);
    await openMonitoring(page, ATT_A, ROOM);
    await page.getByRole('button', { name: /Mark current time/ }).evaluate((el) => el.click());
    await page.getByTestId('monitor-fullscreen-toggle').evaluate((el) => el.click()); await page.waitForTimeout(300);
    const sec = page.getByTestId('monitoring-section');
    const down = () => sec.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    const after = async (locator, label) => {
      const before = await down();
      // click in place (no scrollIntoView, which would itself move the scroller)
      await locator.evaluate((el) => el.click()); await page.waitForTimeout(250);
      const st = await sec.evaluate((el) => el.scrollTop);
      const svgTop = await page.getByTestId('monitoring-chart').evaluate((el) => el.getBoundingClientRect().top);
      check(`[zoom175 fullscreen] ${label} brings the strip back to the top`, before > 0 && st === 0 && Math.abs(svgTop - 34) <= 1, `scrolled ${before} -> ${st}, svg.top ${svgTop}`);
    };
    await after(page.getByRole('button', { name: 'View' }).first(), 'marks View');
    await after(page.getByRole('button', { name: '‹ 1 min' }), 'page back 1 min');
    await after(page.getByRole('button', { name: /Return to (live|end of trace)/i }), 'Return to live');
    await page.screenshot({ path: path.join(outDir, 'zoom175-731x411-fullscreen-after-jump.png') });
    await ctx.close();
  }
  // REAL MOUSE access in the logged-in EMR (Connor's 731x411 finding): scroll, then page.mouse.click at the element centre.
  // The patient banner is sticky at normal heights and scrolls away at <= 524 px viewport height (learnerPatientBanner.ts).
  // 'start' puts the target at the top of the chart scroller, where a sticky banner would sit over it (Connor's case);
  // 'center' is where a learner would normally have it. Short heights must pass both; at 1280x720 the banner stays sticky
  // (so 'start' is expected to be covered there, informational) and 'center' must pass.
  const MOUSE = [
    { name: 'zoom175-731x411', w: 731, h: 411, dsf: 1.75, short: true, keyWhole: true, fitFull: true },
    { name: 'laptop-1280x720', w: 1280, h: 720, dsf: 1, short: false, keyWhole: true, fitFull: true },
    { name: 'zoom250-512x288', w: 512, h: 288, dsf: 2.5, short: true, keyWhole: false, fitFull: false },
  ];
  const KEY_FULL = '10 s per division · 1 min bold · FHR 10 bpm/row';
  const FHR16 = JSON.stringify([60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210]);
  for (const c of MOUSE) {
    const tag = `[mouse ${c.name}]`;
    const { ctx, page } = await login('learner.a', { width: c.w, height: c.h }, c.dsf);
    await page.goto(`${BASE}/emr?assignmentId=${ATT_A}&roomId=${ROOM}`, { waitUntil: 'domcontentloaded' });
    const tabSel = '[role="tab"]:has-text("Monitoring")';
    await page.locator(tabSel).first().waitFor();
    const bannerPos = await page.getByTestId('emr-patient-header').evaluate((el) => getComputedStyle(el).position);
    check(`${tag} patient banner is ${c.short ? 'static (scrolls away)' : 'sticky'}`, bannerPos === (c.short ? 'static' : 'sticky'), bannerPos);
    const wheelDown = async () => {
      const box = await page.locator('.main-content').first().boundingBox();
      await page.mouse.move(box.x + box.width / 2, box.y + Math.min(box.height / 2, 40));
      await page.mouse.wheel(0, 900); await page.waitForTimeout(250);
      return page.locator('.main-content').first().evaluate((el) => el.scrollTop);
    };
    // position the target, then hit-test its centre and click it with the real mouse
    const mouseAt = async (locator, block, label, expectHit = true) => {
      await locator.evaluate((el, b) => el.scrollIntoView({ block: b, inline: 'nearest' }), block); await page.waitForTimeout(200);
      const p = await locator.evaluate((el) => { const b = el.getBoundingClientRect(); const x = b.left + b.width / 2, y = b.top + b.height / 2; const hit = document.elementFromPoint(x, y);
        return { x, y, top: Math.round(b.top), bottom: Math.round(b.bottom), ok: !!hit && (el === hit || el.contains(hit)), hit: hit ? `${hit.tagName.toLowerCase()}${hit.dataset?.testid ? '#' + hit.dataset.testid : ''}${hit.closest('[data-testid="emr-patient-header"]') ? ' (in patient banner)' : ''}` : 'none' }; });
      const detail = `${block}: centre (${Math.round(p.x)},${Math.round(p.y)}) y${p.top}-${p.bottom} hit=${p.hit}`;
      if (expectHit) check(`${tag} ${label} not covered at its centre (${block})`, p.ok, detail);
      else console.log(`INFO ${tag} ${label} (${block}, sticky kept at normal height): ${p.ok ? 'not covered' : 'covered'} — ${detail}`);
      return p;
    };
    // (1) scroll, then the Monitoring tab by mouse
    const st1 = await wheelDown();
    const tab = page.locator(tabSel).first();
    if (c.short) await mouseAt(tab, 'start', 'Monitoring tab'); else await mouseAt(tab, 'start', 'Monitoring tab', false);
    const tp = await mouseAt(tab, 'center', 'Monitoring tab');
    await page.mouse.click(tp.x, tp.y);
    await page.getByTestId('monitoring-chart').waitFor();
    await page.waitForFunction(() => (document.querySelector('[data-testid="trace-maternal"]')?.getAttribute('d') ?? '').startsWith('M'));
    // at 1280x720 the default tab may not overflow (nothing to scroll); the scroll is then asserted before Full screen below
    check(`${tag} page scrolled (${st1} px${st1 > 0 ? '' : ', default tab does not overflow'}) and a real mouse click opened the Monitoring tab`, (st1 > 0 || !c.short) && await tab.getAttribute('aria-selected') === 'true');
    // (1b) scroll again, Full screen by mouse
    const toggle = page.getByTestId('monitor-fullscreen-toggle');
    const st2 = await wheelDown();
    await mouseAt(toggle, 'start', 'Full screen button', c.short); // informational at 1280x720 (sticky kept)
    const fp = await mouseAt(toggle, c.short ? 'start' : 'center', 'Full screen button');
    await page.mouse.click(fp.x, fp.y); await page.waitForTimeout(300);
    const section = page.getByTestId('monitoring-section');
    check(`${tag} after scrolling (${st2} px) a real mouse click on Full screen opened it`, st2 > 0 && await section.getAttribute('data-fullscreen') === 'true');
    // (3) full screen: '‹ 1 min' (review) by mouse, then the whole key, Exit, four traces and 16 FHR labels
    const back = page.getByRole('button', { name: '‹ 1 min' });
    const bp = await mouseAt(back, 'center', "'‹ 1 min' (full screen)");
    await page.mouse.click(bp.x, bp.y); await page.waitForTimeout(400);
    const r = await page.evaluate(() => {
      const h = document.querySelector('[data-testid="monitor-header"]'), k = document.querySelector('[data-testid="interval-key"]'), x = [...h.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Exit full screen');
      const hb = h.getBoundingClientRect(), kb = k.getBoundingClientRect(), xb = x.getBoundingClientRect();
      const xh = document.elementFromPoint(xb.left + xb.width / 2, xb.top + xb.height / 2);
      const panels = ['fhr', 'toco', 'maternal', 'spo2'].map((key) => { const g = document.querySelector(`[data-testid="panel-${key}"] rect`); const t = document.querySelector(`[data-testid="trace-${key}"]`); const b = g?.getBoundingClientRect();
        return { key, drawn: !!t && (t.getAttribute('d') ?? '').startsWith('M'), inView: !!b && b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth, top: Math.round(b?.top ?? -1), bottom: Math.round(b?.bottom ?? -1) }; });
      const fhr = [...document.querySelectorAll('[data-testid="scale-fhr"] [data-testid="scale-label"]')];
      return { reviewing: /Reviewing history/.test(document.querySelector('[data-testid="live-badge"]').textContent), compact: h.dataset.compact, sectionTop: document.querySelector('[data-testid="monitoring-section"]').scrollTop,
        key: { text: k.textContent, scrollW: k.scrollWidth, clientW: k.clientWidth, left: Math.round(kb.left), right: Math.round(kb.right), headerRight: Math.round(hb.right), vw: innerWidth },
        keyWhole: k.scrollWidth <= k.clientWidth && kb.left >= hb.left - 0.5 && kb.right <= hb.right + 0.5 && kb.right <= xb.left && kb.top >= hb.top - 0.5 && kb.bottom <= hb.bottom + 0.5,
        exit: { x: xb.left + xb.width / 2, y: xb.top + xb.height / 2, onScreen: xb.left >= 0 && xb.right <= innerWidth && xb.top >= 0 && xb.bottom <= innerHeight, hit: !!xh && (x === xh || x.contains(xh)) },
        returnBtn: [...h.querySelectorAll('button')].some((b) => /Return to|End of trace/.test(b.getAttribute('aria-label') ?? b.textContent)),
        readout: document.querySelector('[data-testid="oximetry-readout"]')?.textContent ?? '', panels,
        fhrLabels: JSON.stringify(fhr.map((t) => Number(t.textContent))), fhrLabelsVisible: fhr.every((t) => { const b = t.getBoundingClientRect(); return b.width > 0 && b.top >= 0 && b.bottom <= innerHeight; }) };
    });
    await page.screenshot({ path: path.join(outDir, `mouse-${c.name}-fullscreen-review.png`) });
    check(`${tag} review mode in full screen (compact bar), strip back at the top`, r.reviewing && r.compact === 'true' && r.sectionTop === 0, `compact=${r.compact} scrollTop=${r.sectionTop}`);
    const keyDetail = `scrollWidth ${r.key.scrollW} / clientWidth ${r.key.clientW}, x ${r.key.left}..${r.key.right} (bar right ${r.key.headerRight}, vw ${r.key.vw})`;
    if (c.keyWhole) check(`${tag} WHOLE interval key visible in review (no clipping)`, r.key.text === KEY_FULL && r.keyWhole, keyDetail);
    else console.log(`INFO ${tag} interval key in review (truncation allowed at 250%+, full text in title): ${r.keyWhole ? 'whole' : 'truncated'} — ${keyDetail}`);
    check(`${tag} Exit full screen and the review controls stay in the bar, SpO2/Support readout kept`, r.exit.onScreen && r.exit.hit && r.returnBtn && /SpO₂.*Support:/.test(r.readout), JSON.stringify(r.exit));
    check(`${tag} four traces (FHR, TOCO, pulse, SpO2) drawn`, r.panels.every((p) => p.drawn), JSON.stringify(r.panels.map((p) => [p.key, p.drawn])));
    if (c.fitFull) check(`${tag} four channels within the viewport in review`, r.panels.every((p) => p.inView), JSON.stringify(r.panels.map((p) => [p.key, p.top, p.bottom])));
    else console.log(`INFO ${tag} channels within viewport (not expected below 411 px; full screen scrolls): ${JSON.stringify(r.panels.map((p) => [p.key, p.inView]))}`);
    check(`${tag} 16 FHR labels (60..210)${c.fitFull ? ' visible' : ''}`, r.fhrLabels === FHR16 && (!c.fitFull || r.fhrLabelsVisible), r.fhrLabels);
    // (2) Exit by mouse, scroll again, Full screen by mouse again
    await page.mouse.click(r.exit.x, r.exit.y); await page.waitForTimeout(300);
    check(`${tag} a real mouse click on Exit full screen closed it`, await section.getAttribute('data-fullscreen') === 'false');
    const st3 = await wheelDown();
    if (c.short) await mouseAt(toggle, 'center', 'Full screen button after Exit');
    const fp2 = await mouseAt(toggle, c.short ? 'start' : 'center', 'Full screen button after Exit');
    await page.screenshot({ path: path.join(outDir, `mouse-${c.name}-after-exit-scrolled.png`) });
    await page.mouse.click(fp2.x, fp2.y); await page.waitForTimeout(300);
    check(`${tag} after Exit + scrolling (${st3} px) a real mouse click on Full screen opened it again`, await section.getAttribute('data-fullscreen') === 'true');
    await ctx.close();
  }
  // Postpartum room (fetal off): maternal + SpO2 only, still no support plot.
  {
    const { ctx, page } = await login('learner.a');
    await openMonitoring(page, ATT_PP, 8902);
    const keys = await page.evaluate(() => [...document.querySelectorAll('g[data-testid^="panel-"][data-top]')].map((g) => g.getAttribute('data-testid')));
    check('postpartum room shows maternal + SpO2 only', JSON.stringify(keys) === JSON.stringify(['panel-maternal', 'panel-spo2']), keys.join());
    check('postpartum room has no support plot', await page.getByTestId('support-strip').count() === 0);
    check('postpartum interval key has no FHR part', (await page.getByTestId('interval-key').textContent()) === '10 s per division · 1 min bold');
    check('postpartum: no oxygen timeline block, readout kept', !(await page.evaluate(() => document.body.innerText.includes('Oxygen and oximetry timeline'))) && /Support: /.test(await page.getByTestId('oximetry-readout').textContent()));
    await page.screenshot({ path: path.join(outDir, 'postpartum-1280x720.png') });
    await ctx.close();
  }
  // test_user sees the same strip
  {
    const { ctx, page } = await login('testuser.b');
    await openMonitoring(page, ATT_TU, ROOM);
    check('test_user sees all four channels', await page.locator('g[data-testid^="panel-"][data-top]').count() === 4);
    await ctx.close();
  }
} catch (e) {
  check('flow completed without error', false, e?.message);
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(outDir, 'ui-qa-results.json'), JSON.stringify({ when: new Date().toISOString(), base: BASE, passed: results.filter((r) => r.pass).length, total: results.length, results, measurements: report }, null, 1));
console.log(`${results.filter((r) => r.pass).length}/${results.length} passed`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
