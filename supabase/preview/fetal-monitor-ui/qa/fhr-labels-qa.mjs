// PREVIEW-ONLY browser QA (Connor QA correction): every 10 bpm FHR number (16 labels, 60-210) is visible, 9 px, not
// overlapping and not clipped at 1280x720, 731x411, 1280x720 @3x device scale, 1440x900 and a 300% CSS zoom viewport;
// Connor's 377 px stack heights (FHR 150 / TOCO 52 / pulse 36 / SpO2 36), ~490 px at 1280x720; the 10 s interval grid is unchanged.
// Usage (from the worktree root): node supabase/preview/fetal-monitor-ui/qa/fhr-labels-qa.mjs [shotsDir]
// Exit code 0 = all checks passed, 1 = a check failed.
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const root = process.cwd();
const require = createRequire('/home/skribert/skriber-fe/package.json');
const { chromium } = require('playwright-core');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'fhr-labels-qa-'));
const shots = process.argv[2] ?? path.join(out, 'shots'); fs.mkdirSync(shots, { recursive: true });
execFileSync(path.join(root, 'node_modules/.bin/esbuild'), [path.join(root, 'supabase/preview/fetal-monitor-ui/qa/fhr-labels-harness.tsx'), '--bundle', '--format=esm', '--jsx=automatic', '--loader:.json=json', '--define:process.env.NODE_ENV="production"', `--outfile=${out}/app.js`, '--log-level=error'], { cwd: root, stdio: 'inherit' });
fs.writeFileSync(`${out}/index.html`, '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font-family:system-ui,sans-serif}</style></head><body><div id="root"></div><script type="module" src="app.js"></script></body></html>');

let failed = 0;
const check = (name, cond, detail = '') => { if (!cond) failed++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };
const CASES = [
  { tag: '1280x720', w: 1280, h: 720, dsf: 1, stack: 490, heights: [212, 73, 51, 51], fits: true },
  { tag: '731x411', w: 731, h: 411, dsf: 1, stack: 377, heights: [150, 52, 36, 36], fits: true },
  { tag: '1280x720@3x', w: 1280, h: 720, dsf: 3, stack: 490, heights: [212, 73, 51, 51], fits: true },
  { tag: '1440x900', w: 1440, h: 900, dsf: 1, stack: 490, heights: [212, 73, 51, 51], fits: true },
  // 1280x720 at 300% browser zoom = 427x240 CSS px: the stack keeps its 377 px floor so all 16 numbers stay readable; the page scrolls.
  { tag: '427x240 (300% zoom)', w: 427, h: 240, dsf: 3, stack: 377, heights: [150, 52, 36, 36], fits: false },
];
const FHR_ALL = [60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210];

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--allow-file-access-from-files'] });
try {
  for (const c of CASES) {
    const ctx = await browser.newContext({ viewport: { width: c.w, height: c.h }, deviceScaleFactor: c.dsf });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`file://${out}/index.html`);
    await page.waitForSelector('[data-testid="panel-spo2"]');
    await page.waitForTimeout(150);
    const m = await page.evaluate(() => {
      const r = (el) => { const b = el.getBoundingClientRect(); return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height }; };
      const svg = document.querySelector('[data-testid="monitoring-chart"]');
      const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
      const labels = [...document.querySelectorAll('[data-testid="scale-fhr"] [data-testid="scale-label"]')].map((t) => {
        const cs = getComputedStyle(t); const b = r(t);
        const hit = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
        return { v: Number(t.textContent), ...b, font: parseFloat(cs.fontSize) * scale, shown: cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0 && b.width > 0 && b.height > 0, onTop: hit === t || t.contains(hit), inView: b.top >= 0 && b.bottom <= innerHeight };
      });
      const panels = ['fhr', 'toco', 'maternal', 'spo2'].map((k) => ({ k, ...r(document.querySelector(`[data-testid="panel-${k}"] > rect`)) }));
      const grid = ['fhr', 'toco', 'maternal', 'spo2'].map((k) => [...document.querySelectorAll(`[data-testid="vgrid-${k}"] [data-testid="vgrid-line"]`)].map((l) => ({ sec: Number(l.dataset.sec), x: l.getAttribute('x1'), major: l.dataset.major === 'true', stroke: l.getAttribute('stroke') })));
      return { svg: r(svg), scale, labels, panels, grid, axisTitleRight: r(document.querySelector('[data-testid="axis-title-fhr"]')).right, innerHeight, innerWidth, scrollW: document.documentElement.scrollWidth };
    });
    const t = c.tag; const L = m.labels;
    check(`${t} exactly 16 FHR numbers, 60-210 every 10 bpm`, L.length === 16 && JSON.stringify(L.map((l) => l.v).sort((a, b) => a - b)) === JSON.stringify(FHR_ALL), L.map((l) => l.v).join(','));
    check(`${t} every FHR number rendered and painted on top (elementFromPoint)`, L.every((l) => l.shown && (l.onTop || !l.inView)) && L.filter((l) => l.inView).every((l) => l.onTop), `${L.filter((l) => l.onTop).length}/16 hit-tested on top, ${L.filter((l) => l.inView).length} in viewport`);
    check(`${t} FHR numbers are 9 CSS px`, L.every((l) => Math.abs(l.font - 9) < 0.01), L[0]?.font.toFixed(2));
    const sorted = [...L].sort((a, b) => a.top - b.top);
    const overlaps = sorted.slice(1).filter((l, i) => l.top < sorted[i].bottom - 0.01);
    check(`${t} no FHR number overlaps the next`, overlaps.length === 0, `min gap ${Math.min(...sorted.slice(1).map((l, i) => l.top - sorted[i].bottom)).toFixed(2)} px`);
    check(`${t} no FHR number clipped by the chart or the axis title`, L.every((l) => l.top >= m.svg.top - 0.01 && l.bottom <= m.svg.bottom + 0.01 && l.left >= m.svg.left && l.left >= m.axisTitleRight && l.right <= m.panels[0].left + 0.5));
    check(`${t} plot stack ${c.stack} px`, Math.abs(m.svg.height - c.stack) <= 2.5, m.svg.height.toFixed(1)); // +2 px = 1 px svg border top/bottom
    check(`${t} channel heights ${c.heights.join('/')}`, m.panels.every((p, i) => Math.abs(p.height - c.heights[i]) <= 1.01), m.panels.map((p) => p.height.toFixed(0)).join('/'));
    if (c.fits) check(`${t} all four channels inside the viewport, no horizontal scroll`, m.panels.every((p) => p.top >= 0 && p.bottom <= m.innerHeight && p.left >= 0 && p.right <= m.innerWidth) && m.scrollW <= m.innerWidth, `last bottom ${m.panels[3].bottom.toFixed(0)} / ${m.innerHeight}`);
    else check(`${t} below the 411 px floor the chart keeps its 377 px stack and the page scrolls (decision, not fitted)`, m.svg.height > m.innerHeight);
    const g0 = m.grid[0];
    check(`${t} 10 s interval key unchanged: 61 lines/channel, 10 s apart, same x in all four, darker each minute`, m.grid.every((g) => g.length === 61 && JSON.stringify(g.map((l) => l.x)) === JSON.stringify(g0.map((l) => l.x))) && g0.slice(1).every((l, i) => l.sec - g0[i].sec === 10) && g0.every((l) => l.major === (l.sec % 60 === 0) && l.stroke === (l.major ? '#94a3b8' : '#e2e8f0')));
    check(`${t} no page errors`, errors.length === 0, errors.join('; '));
    await page.screenshot({ path: path.join(shots, `fhr-labels-${t.replace(/[^\w@]+/g, '_')}.png`), fullPage: true });
    await ctx.close();
  }
} finally { await browser.close(); fs.rmSync(`${out}/app.js`, { force: true }); }
console.log(`${failed ? 'FAILED' : 'PASSED'}: ${failed} failing check(s); screenshots in ${shots}`);
process.exit(failed ? 1 : 0);
