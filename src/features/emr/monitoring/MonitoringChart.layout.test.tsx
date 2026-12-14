import { afterEach, describe, expect, it } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MonitoringChart, VIEW_WINDOW_SEC } from './MonitoringChart';
import { FHR_LABEL_FONT_PX, gridSeconds, plotStackHeight } from './chartLayout';
import EmrMonitoringTab from './EmrMonitoringTab';
import { FIXTURE_VIEW, fixtureConfig, fixtureWindow } from './chartSeriesFixture';
import { createLocalLearnerSource } from './engine';
import { createAttemptClock } from './clock';
import mainSeries from './__fixtures__/chartSeries.main-e7ea641.json';

const CHANNELS = ['fhr', 'toco', 'maternal', 'spo2'] as const;
const chart = (extra: Partial<Parameters<typeof MonitoringChart>[0]> = {}) => (
  <MonitoringChart window={fixtureWindow()} viewStartSec={FIXTURE_VIEW.start} viewEndSec={FIXTURE_VIEW.end} fetal oximetry fetalConnectedAtSec={0} marks={[]} hoverSec={null} onHover={() => {}} reviewing={false} {...extra} />
);
const num = (el: Element, a: string) => Number(el.getAttribute(a));
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };

/** Reads the plotted samples back out of the SVG paths using the geometry the chart rendered with. */
function plottedSeries() {
  const svg = screen.getByTestId('monitoring-chart');
  const left = num(svg, 'data-plot-left'), width = num(svg, 'data-plot-width'), start = num(svg, 'data-view-start'), end = num(svg, 'data-view-end');
  let residual = 0;
  const series = Object.fromEntries(CHANNELS.map((k) => {
    const panel = screen.getByTestId(`panel-${k}`);
    const top = num(panel, 'data-top'), h = num(panel, 'data-height'), min = num(panel, 'data-min'), max = num(panel, 'data-max');
    const segs: number[][][] = [];
    for (const m of (screen.getByTestId(`trace-${k}`).getAttribute('d') ?? '').matchAll(/([ML])([-\d.]+) ([-\d.]+)/g)) {
      const sec = start + ((Number(m[2]) - left) / width) * (end - start);
      const v = min + ((top + h - Number(m[3])) / h) * (max - min);
      residual = Math.max(residual, Math.abs(sec - Math.round(sec)), Math.abs(v - Math.round(v)));
      if (m[1] === 'M') segs.push([]);
      segs[segs.length - 1].push([Math.round(sec), Math.round(v)]);
    }
    return [k, segs];
  }));
  return { series, residual };
}

const realRect = Element.prototype.getBoundingClientRect;
const realInner = window.innerHeight;
afterEach(() => { Element.prototype.getBoundingClientRect = realRect; Object.defineProperty(window, 'innerHeight', { configurable: true, value: realInner }); });
const setViewport = (w: number, h: number) => {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: h });
  Element.prototype.getBoundingClientRect = function (this: Element) {
    return (this as HTMLElement).dataset?.testid === 'monitoring-chart-frame' ? ({ left: 0, top: 0, width: w, height: 0, right: w, bottom: 0, x: 0, y: 0, toJSON() {} } as DOMRect) : realRect.call(this);
  };
};

describe('learner fetal monitor layout: vertical grid', () => {
  it('draws a line every 10 s at the same x in all four channels, darker on each whole minute', () => {
    render(chart());
    const perChannel = CHANNELS.map((k) => within(screen.getByTestId(`vgrid-${k}`)).getAllByTestId('vgrid-line'));
    const expectedSecs = Array.from({ length: (FIXTURE_VIEW.end - FIXTURE_VIEW.start) / 10 + 1 }, (_, i) => FIXTURE_VIEW.start + i * 10);
    for (const lines of perChannel) {
      expect(lines.map((l) => num(l, 'data-sec'))).toEqual(expectedSecs);
      lines.forEach((l) => {
        const major = num(l, 'data-sec') % 60 === 0;
        expect(l.getAttribute('data-major')).toBe(String(major));
        expect(l.getAttribute('stroke')).toBe(major ? '#94a3b8' : '#e2e8f0');
        expect(num(l, 'stroke-width')).toBe(major ? 1 : 0.75);
      });
    }
    const xs = perChannel.map((lines) => lines.map((l) => l.getAttribute('x1')));
    xs.forEach((row) => expect(row).toEqual(xs[0]));
    // spacing is exactly 10 s of plot width
    const svg = screen.getByTestId('monitoring-chart');
    const pxPer10 = (num(svg, 'data-plot-width') * 10) / (FIXTURE_VIEW.end - FIXTURE_VIEW.start);
    xs[0].slice(1).forEach((x, i) => expect(Number(x) - Number(xs[0][i])).toBeCloseTo(pxPer10, 5));
    // each channel's lines span exactly that channel
    CHANNELS.forEach((k, i) => { const p = screen.getByTestId(`panel-${k}`); perChannel[i].forEach((l) => { expect(num(l, 'y1')).toBe(num(p, 'data-top')); expect(num(l, 'y2')).toBe(num(p, 'data-top') + num(p, 'data-height')); }); });
  });
  it('anchors the grid to elapsed time 0:00, not to the edge of the view', () => {
    expect(gridSeconds(123, 183).map((g) => g.sec)).toEqual([130, 140, 150, 160, 170, 180]);
    expect(gridSeconds(123, 183).filter((g) => g.major).map((g) => g.sec)).toEqual([180]);
    expect(gridSeconds(-100, 30).map((g) => g.sec)).toEqual([0, 10, 20, 30]);
  });
});

describe('learner fetal monitor layout: labels and scales', () => {
  it('puts an elapsed-minute label above the strip for every whole minute in the view', () => {
    render(chart());
    const labels = screen.getAllByTestId('minute-label');
    expect(labels.map((l) => l.textContent)).toEqual(['5:00', '6:00', '7:00', '8:00', '9:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00']);
    const firstTop = Math.min(...CHANNELS.map((k) => num(screen.getByTestId(`panel-${k}`), 'data-top')));
    labels.forEach((l) => expect(num(l, 'y')).toBeLessThan(firstTop));
    // label x = the darker minute grid line x
    const majors = within(screen.getByTestId('vgrid-fhr')).getAllByTestId('vgrid-line').filter((l) => l.getAttribute('data-major') === 'true');
    expect(labels.map((l) => l.getAttribute('x'))).toEqual(majors.map((l) => l.getAttribute('x1')));
    expect(screen.queryByTestId('time-axis')).toBeNull(); // the old bottom axis moved to the top
  });
  it('FHR scale is ticked every 10 bpm from 60 to 210 and labelled; TOCO keeps its 0-100 scale; every channel has an axis title', () => {
    render(chart());
    const fhr = within(screen.getByTestId('scale-fhr')).getAllByTestId('scale-tick').map((t) => num(t, 'data-value'));
    expect(fhr).toEqual([60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210]);
    const fhrLabels = within(screen.getByTestId('scale-fhr')).getAllByTestId('scale-label').map((t) => Number(t.textContent));
    expect(fhrLabels).toEqual(fhr); // full-height stack: room for every number
    expect(within(screen.getByTestId('scale-toco')).getAllByTestId('scale-label').map((t) => t.textContent)).toEqual(['0', '25', '50', '75', '100']);
    expect(within(screen.getByTestId('scale-spo2')).getAllByTestId('scale-label').map((t) => t.textContent)).toEqual(['70', '80', '90', '100']);
    expect(screen.getByTestId('axis-title-fhr').textContent).toBe('FHR bpm');
    expect(screen.getByTestId('axis-title-toco').textContent).toBe('TOCO');
    expect(screen.getByTestId('axis-title-maternal').textContent).toMatch(/bpm/);
    expect(screen.getByTestId('axis-title-spo2').textContent).toMatch(/%/);
  });
});

const FHR_ALL = [60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210];
describe('learner fetal monitor layout: every 10 bpm FHR number stays visible (Connor QA, no thinning)', () => {
  it.each([[1280, 720, 1200, 490], [731, 411, 680, 377], [427, 240, 400, 377]])('at %ix%i: exactly 16 FHR numbers 60-210, 9 px, no overlap, inside the chart', async (_vw, vh, cw, stack) => {
    setViewport(cw, vh);
    render(chart());
    const svg = screen.getByTestId('monitoring-chart');
    await waitFor(() => expect(svg.getAttribute('viewBox')).toBe(`0 0 ${cw} ${stack}`));
    const labels = within(screen.getByTestId('scale-fhr')).getAllByTestId('scale-label');
    expect(labels).toHaveLength(16);
    const values = labels.map((t) => Number(t.textContent)).sort((a, b) => a - b);
    expect(values).toEqual(FHR_ALL);
    labels.forEach((t) => { expect(num(t, 'font-size')).toBe(FHR_LABEL_FONT_PX); expect(t.getAttribute('data-value')).toBe(t.textContent); });
    // no overlap: baselines at least one font size apart (10 px rows at the smallest stack)
    const ys = labels.map((t) => num(t, 'y')).sort((a, b) => a - b);
    ys.slice(1).forEach((y, i) => expect(y - ys[i]).toBeGreaterThanOrEqual(FHR_LABEL_FONT_PX + 1 - 1e-6));
    // no clipping: every number (cap height ~ font size above the baseline) is inside the SVG and right of the axis title
    ys.forEach((y) => { expect(y - FHR_LABEL_FONT_PX).toBeGreaterThanOrEqual(0); expect(y).toBeLessThanOrEqual(stack); });
    labels.forEach((t) => { expect(t.getAttribute('text-anchor')).toBe('end'); expect(num(t, 'x') - 3 * FHR_LABEL_FONT_PX * 0.6).toBeGreaterThan(16); });
  });
  it('matches Connor\'s verified heights: 377 px stack -> FHR 150 / TOCO 52 / pulse 36 / SpO2 36; 490 px stack scales the same shares', () => {
    const heights = (stack: number) => { const { unmount } = render(chart({ stackHeightPx: stack })); const h = CHANNELS.map((k) => num(screen.getByTestId(`panel-${k}`), 'data-height')); unmount(); return h; };
    expect(heights(377)).toEqual([150, 52, 36, 36]);
    expect(heights(490)).toEqual([212, 73, 51, 51]);
  });
  it('keeps every FHR number even at high zoom (stack never shrinks below the 10 px/row floor) and keeps the 10 s interval key', () => {
    render(chart({ stackHeightPx: plotStackHeight(200) }));
    expect(within(screen.getByTestId('scale-fhr')).getAllByTestId('scale-label').map((t) => Number(t.textContent))).toEqual(FHR_ALL);
    expect(num(screen.getByTestId('panel-fhr'), 'data-height') / 15).toBeGreaterThanOrEqual(10);
    const secs = within(screen.getByTestId('vgrid-fhr')).getAllByTestId('vgrid-line').map((l) => num(l, 'data-sec'));
    secs.slice(1).forEach((s2, i) => expect(s2 - secs[i]).toBe(10));
  });
  it('channel titles sit above each channel, not over the trace', () => {
    render(chart());
    CHANNELS.forEach((k) => expect(num(screen.getByTestId(`panel-title-${k}`), 'y')).toBeLessThan(num(screen.getByTestId(`panel-${k}`), 'data-top')));
  });
});

describe('learner fetal monitor layout: fit four channels in the viewport', () => {
  it('sizes the stack to the viewport: 490 px at 1280x720, 377 px at 731x411, clamped 377-490', () => {
    expect(plotStackHeight(720)).toBe(490);
    expect(plotStackHeight(411)).toBe(377);
    expect(plotStackHeight(1080)).toBe(490);
    expect(plotStackHeight(450)).toBe(416);
    expect(plotStackHeight(300)).toBe(377);
    expect(plotStackHeight(120)).toBe(377);
  });
  it.each([[1280, 720, 1200, 490], [731, 411, 680, 377]])('at %ix%i the rendered four-channel stack is %i wide and fits (height %i)', async (_vw, vh, cw, expected) => {
    setViewport(cw, vh);
    render(chart());
    const svg = screen.getByTestId('monitoring-chart');
    await waitFor(() => expect(svg.getAttribute('viewBox')).toBe(`0 0 ${cw} ${expected}`));
    expect(num(svg, 'height')).toBe(expected);
    expect(expected).toBeLessThanOrEqual(vh);
    const panels = CHANNELS.map((k) => screen.getByTestId(`panel-${k}`));
    panels.forEach((p) => { expect(num(p, 'data-top')).toBeGreaterThanOrEqual(0); expect(num(p, 'data-top') + num(p, 'data-height')).toBeLessThanOrEqual(expected); expect(num(p, 'data-height')).toBeGreaterThanOrEqual(36); });
    // stacked top to bottom with no overlap
    panels.slice(1).forEach((p, i) => expect(num(p, 'data-top')).toBeGreaterThan(num(panels[i], 'data-top') + num(panels[i], 'data-height')));
  });
  it('re-fits when the viewport changes (browser zoom changes the CSS viewport)', async () => {
    setViewport(1200, 720);
    render(chart());
    const svg = screen.getByTestId('monitoring-chart');
    await waitFor(() => expect(num(svg, 'height')).toBe(490));
    setViewport(680, 411);
    act(() => { window.dispatchEvent(new Event('resize')); });
    await waitFor(() => expect(num(svg, 'height')).toBe(377));
  });
});

describe('learner fetal monitor layout: data series identity with main', () => {
  it.each([[undefined, undefined], [1200, 490], [680, 377], [520, 416]])('plots exactly the samples main plotted (width %s, stack %s)', async (cw, h) => {
    if (cw) setViewport(cw, (h as number) + 34);
    render(chart());
    if (cw) await waitFor(() => expect(screen.getByTestId('monitoring-chart').getAttribute('viewBox')).toBe(`0 0 ${cw} ${h}`));
    const { series, residual } = plottedSeries();
    expect(series).toEqual(mainSeries.series);
    expect(residual).toBeLessThan(0.2); // only SVG coordinate rounding, never a different sample or time
  });
  it('the fixture covers clamping, signal loss and all four channels', () => {
    const s = mainSeries.series as Record<string, number[][][]>;
    expect(Object.keys(s)).toEqual([...CHANNELS]);
    expect(s.fhr.length).toBe(2); expect(s.spo2.length).toBe(2); // gaps break the pen
    expect(Math.min(...s.fhr.flat().map((p) => p[1]))).toBe(60); // prolonged decel clamped at the bottom of the scale
    expect(s.toco[0].length).toBe(VIEW_WINDOW_SEC + 1);
  });
});

describe('learner monitor tab: what stays and what goes', () => {
  it('drops the applied-support timeline plot but keeps the SpO2 trace, the applied-oxygen readout, review controls and time marks', async () => {
    const storage = store(); const t = 10_000_000;
    const clock = createAttemptClock('att', storage, () => t); clock.shift(900);
    const source = createLocalLearnerSource(() => fixtureConfig(), clock);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('trace-spo2').getAttribute('d')).toMatch(/^M/));
    CHANNELS.forEach((k) => expect(screen.getByTestId(`panel-${k}`)).toBeTruthy());
    expect(screen.queryByTestId('support-strip')).toBeNull();
    expect(screen.queryByTestId('support-segment')).toBeNull();
    expect(screen.getByTestId('oximetry-readout').textContent).toMatch(/Support: Nasal cannula · 2 L\/min/);
    expect(within(screen.getByTestId('scale-toco')).getAllByTestId('scale-label').map((x) => x.textContent)).toEqual(['0', '25', '50', '75', '100']);
    for (const name of [/^« 5 min$/, /^‹ 1 min$/, /^1 min ›$/, /^5 min »$/, /Mark current time/]) expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Scroll tracing' })).toBeTruthy();
    expect(screen.getByLabelText(/Time mark/)).toBeTruthy();
    expect(screen.getAllByTestId('minute-label').length).toBe(11);
  });
  it('the author preview still shows the applied-support band', () => {
    render(chart({ showSupportStrip: true }));
    expect(screen.getByTestId('support-strip')).toBeTruthy();
    expect(screen.getAllByTestId('support-segment').map((e) => e.getAttribute('data-support'))).toEqual(['Room air', 'Nasal cannula · 2 L/min']);
  });
});
