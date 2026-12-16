import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmrMonitoringTab from './EmrMonitoringTab';
import MonitoringAuthoring from './MonitoringAuthoring';
import { createLocalLearnerSource } from './engine';
import { createAttemptClock, loadMarks } from './clock';
import { defaultConfig } from './config';
import { defaultOximetry } from './oximetry';
import { saveFetalState, loadFetalState } from './fetalConnection';
import type { AuthorConfig, LearnerMonitoringSource } from './types';
import type { Profile } from '../../../lib/roles';

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const setup = (config: AuthorConfig, startOffsetSec: number) => {
  const storage = store(); let t = 10_000_000;
  const clock = createAttemptClock('att', storage, () => t); clock.shift(startOffsetSec);
  const source = createLocalLearnerSource(() => config, clock);
  return { storage, clock, source, advance: (s: number) => { t += s * 1000; } };
};
const futureConfig = defaultConfig({ events: [{ id: 'secret', kind: 'prolonged_decel', startSec: 1200, durationSec: 300, amplitudeBpm: 80 }] });

describe('EmrMonitoringTab (learner)', () => {
  it('shows live tracing, then reviews history and returns to live', async () => {
    const { storage, clock, source } = setup(futureConfig, 700);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('trace-fhr').getAttribute('d')).toMatch(/^M/));
    expect(screen.getByTestId('live-badge').textContent).toMatch(/Live/);
    expect(screen.queryByRole('button', { name: 'Return to live' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^« 5 min$/ }));
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Reviewing history/));
    expect(screen.getByText(/Live is at/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Return to live' }));
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Live/));
  });
  it('only asks the source for samples up to the attempt clock and exposes no author data', async () => {
    const { storage, clock, source } = setup(futureConfig, 300);
    const spy = vi.spyOn(source, 'getWindow');
    const { container } = render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(spy).toHaveBeenCalled());
    spy.mock.calls.forEach(([req]) => expect(req.toSec).toBeLessThanOrEqual(Math.ceil(clock.elapsedSec())));
    expect(container.textContent).not.toMatch(/prolonged|secret|baseline|seed|Author preview|Save stage/i);
  });
  it('keeps the attempt clock across reload and a hidden tab', async () => {
    const { storage, clock, advance } = setup(defaultConfig(), 100);
    advance(3600); // hour in a background tab
    const reloaded = createAttemptClock('att', storage, () => 10_000_000 + 3600 * 1000);
    const source: LearnerMonitoringSource = { getMeta: async () => ({ enabled: true, fetalChannelsEnabled: true, oximetryEnabled: false }), getWindow: async (r) => ({ fromSec: r.fromSec, toSec: r.toSec, stepSec: 1, fhr: [], toco: [], maternal: [], spo2: [], supportSegments: [], oxygenTimeline: [], fetalConnectedAtSec: 0 }) };
    render(<EmrMonitoringTab attemptId="att" source={source} clock={reloaded} storage={storage} tickMs={50} />);
    expect((await screen.findByTestId('attempt-clock')).textContent).toMatch(/1:01:40/);
    void clock;
  });
  it('saves time marks per attempt', async () => {
    const { storage, clock, source } = setup(defaultConfig(), 90);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await screen.findByTestId('monitoring-chart');
    fireEvent.change(screen.getByLabelText(/Time mark/), { target: { value: 'Called provider' } });
    fireEvent.click(screen.getByRole('button', { name: /Mark current time/ }));
    expect((await screen.findAllByText(/Called provider/)).length).toBeGreaterThan(0);
    expect(loadMarks('att', storage)).toHaveLength(1);
    expect(screen.getAllByTestId('chart-mark')).toHaveLength(1);
  });
  it('drops the fetal panels when fetal channels are off, and says nothing is used when disabled', async () => {
    const off = setup(defaultConfig({ fetalChannelsEnabled: false }), 60);
    const { unmount } = render(<EmrMonitoringTab attemptId="att" source={off.source} clock={off.clock} storage={off.storage} tickMs={50} />);
    await screen.findByTestId('monitoring-chart');
    expect(screen.queryByTestId('panel-fhr')).toBeNull(); expect(screen.queryByTestId('panel-toco')).toBeNull(); expect(screen.getByTestId('panel-maternal')).toBeTruthy();
    unmount();
    const disabled = setup(defaultConfig({ enabled: false }), 60);
    render(<EmrMonitoringTab attemptId="att" source={disabled.source} clock={disabled.clock} storage={disabled.storage} tickMs={50} />);
    expect(await screen.findByText(/not used in this room/)).toBeTruthy();
  });
  it('advances live from the wall clock', async () => {
    const { storage, clock, source, advance } = setup(defaultConfig(), 30);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={20} />);
    await screen.findByTestId('monitoring-chart');
    expect(screen.getByTestId('attempt-clock').textContent).toMatch(/0:30/);
    await act(async () => { advance(5); await new Promise((r) => setTimeout(r, 60)); });
    expect(screen.getByTestId('attempt-clock').textContent).toMatch(/0:35/);
  });
});

describe('trace end', () => {
  const stage2 = defaultConfig({ stageDurationSec: 1800, fhr: { baselineBpm: 150, variability: 'minimal' } });
  it('stops at the last sample at 42:24 of a 30-minute stage, says Trace ended, and keeps history', async () => {
    const { storage, clock, source } = setup(stage2, 2544); // 42:24
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Trace ended/));
    expect(screen.getByTestId('live-badge').textContent).not.toMatch(/Live/);
    expect(screen.getByTestId('attempt-clock').textContent).toMatch(/42:24/); // the attempt clock keeps running
    expect(screen.getByTestId('trace-ended').textContent).toMatch(/Trace ended at 30:00/);
    // the traces are not blank: the last 10 minutes of recorded samples are drawn
    await waitFor(() => expect(screen.getByTestId('trace-fhr').getAttribute('d')).toMatch(/^M/));
    expect(screen.getByTestId('trace-toco').getAttribute('d')).toMatch(/^M/);
    expect(screen.getByTestId('trace-maternal').getAttribute('d')).toMatch(/^M/);
    expect(screen.getByTestId('trace-end-marker')).toBeTruthy();
    const slider = screen.getByLabelText('Scroll tracing') as HTMLInputElement;
    expect(slider.value).toBe('1800'); expect(slider.max).toBe('1800'); // thumb sits at the end of the trace, not at the attempt clock
    expect(screen.getByRole('img', { name: /20:00 to 30:00, trace ended/ })).toBeTruthy();
    // history stays available
    fireEvent.click(screen.getByRole('button', { name: /^« 5 min$/ }));
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Reviewing history/));
    expect(screen.getByText(/The trace ended at 30:00/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Return to end of trace' }));
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Trace ended/));
  });
  it('switches from Live to Trace ended when the clock crosses the end while the tab is open', async () => {
    const { storage, clock, source, advance } = setup(stage2, 1795);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={20} />);
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Live/));
    expect(screen.queryByTestId('trace-ended')).toBeNull();
    await act(async () => { advance(10); await new Promise((r) => setTimeout(r, 80)); });
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Trace ended/));
    expect(screen.getByTestId('trace-fhr').getAttribute('d')).toMatch(/^M/);
  });
  it('reads relative activity for external TOCO, never mmHg', async () => {
    const { storage, clock, source } = setup(defaultConfig(), 200);
    const { container } = render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await screen.findByTestId('monitoring-chart');
    await waitFor(() => expect(screen.getByTestId('trace-toco').getAttribute('d')).toMatch(/^M/));
    expect(container.textContent).toMatch(/external TOCO.*relative activity/);
    expect(container.textContent).not.toMatch(/mmHg/);
  });
  it('postpartum rooms keep maternal pulse with FHR and TOCO off', async () => {
    const { storage, clock, source } = setup(defaultConfig({ fetalChannelsEnabled: false, contractions: null }), 300);
    const { container } = render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await screen.findByTestId('monitoring-chart');
    await waitFor(() => expect(screen.getByTestId('trace-maternal').getAttribute('d')).toMatch(/^M/));
    expect(screen.queryByTestId('panel-fhr')).toBeNull(); expect(screen.queryByTestId('panel-toco')).toBeNull();
    expect(container.textContent).not.toMatch(/mmHg|FHR/);
  });
});

describe('oximetry and oxygen support (learner)', () => {
  const nc = (flowLpm: number | null, fio2Pct: number | null = null) => ({ kind: 'device' as const, device: 'nasal_cannula' as const, flowLpm, fio2Pct });
  const oxConfig = (fetal: boolean) => defaultConfig({
    fetalChannelsEnabled: fetal, contractions: fetal ? defaultConfig().contractions : null,
    oximetry: {
      startSpo2: 98, startSupport: { kind: 'room_air' },
      points: [{ id: 'p1', atSec: 300, spo2: 92 }, { id: 'p2', atSec: 700, spo2: 96 }],
      supportChanges: [{ id: 'a1', atSec: 400, support: nc(2) }, { id: 'a-future', atSec: 1500, support: { kind: 'device', device: 'non_rebreather', flowLpm: 12, fio2Pct: 80 } }],
      orders: [{ id: 'o1', atSec: 200, support: nc(2) }, { id: 'o-future', atSec: 1400, support: nc(6) }],
    },
  });
  it('shows SpO2 and the applied-support readout on the same clock, with no support strip plot and no oxygen timeline block by default', async () => {
    const { storage, clock, source } = setup(oxConfig(true), 500);
    const { container } = render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('trace-spo2').getAttribute('d')).toMatch(/^M/));
    expect(screen.getByTestId('panel-spo2')).toBeTruthy();
    expect(screen.queryByTestId('support-strip')).toBeNull(); expect(screen.queryByTestId('support-segment')).toBeNull();
    const readout = screen.getByTestId('oximetry-readout').textContent ?? '';
    expect(readout).toMatch(/SpO₂ \d+%/); expect(readout).toMatch(/Support: Nasal cannula · 2 L\/min/);
    expect(screen.queryByTestId('oxygen-timeline')).toBeNull();
    expect(container.textContent).not.toMatch(/Oxygen and oximetry timeline/);
    // nothing from the future, and no author controls
    expect(container.textContent).not.toMatch(/Non-rebreather|12 L\/min|80%|Add SpO₂ sample|Starting SpO₂|Save stage/);
  });
  it('lists the channels that are actually active, including SpO2 when it is on', async () => {
    const mat = setup(oxConfig(false), 300);
    const { unmount } = render(<EmrMonitoringTab attemptId="att" source={mat.source} clock={mat.clock} storage={mat.storage} tickMs={50} />);
    const line = (await screen.findByTestId('active-channels')).textContent ?? '';
    expect(line).toMatch(/Active channels: Maternal pulse, SpO₂ with oxygen support\./); expect(line).toMatch(/Fetal monitoring is not connected/); expect(line).not.toMatch(/only/i);
    unmount();
    const full = setup(oxConfig(true), 300);
    const second = render(<EmrMonitoringTab attemptId="att" source={full.source} clock={full.clock} storage={full.storage} tickMs={50} />);
    expect((await screen.findByTestId('active-channels')).textContent).toMatch(/Active channels: Fetal heart rate, External TOCO, Maternal pulse, SpO₂ with oxygen support\./);
    second.unmount();
    const none = setup(defaultConfig({ fetalChannelsEnabled: false, contractions: null }), 300);
    render(<EmrMonitoringTab attemptId="att" source={none.source} clock={none.clock} storage={none.storage} tickMs={50} />);
    expect((await screen.findByTestId('active-channels')).textContent).toMatch(/Active channels: Maternal pulse\. Fetal monitoring is not connected/);
  });
  it('postpartum rooms show SpO2 and support with the fetal strips off', async () => {
    const { storage, clock, source } = setup(oxConfig(false), 500);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('trace-spo2').getAttribute('d')).toMatch(/^M/));
    expect(screen.queryByTestId('panel-fhr')).toBeNull(); expect(screen.queryByTestId('panel-toco')).toBeNull();
    expect(screen.getByTestId('panel-maternal')).toBeTruthy(); expect(screen.getByTestId('panel-spo2')).toBeTruthy();
    expect(screen.queryByTestId('support-strip')).toBeNull(); expect(screen.getByTestId('oximetry-readout').textContent).toMatch(/Support: Nasal cannula · 2 L\/min/);
  });
  it('shows the support at the hovered point, and says unknown when support is not documented', async () => {
    const config = oxConfig(false); config.oximetry!.startSupport = { kind: 'unknown' };
    const { storage, clock, source } = setup(config, 500);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('trace-spo2').getAttribute('d')).toMatch(/^M/));
    expect(screen.queryByTestId('support-segment')).toBeNull();
    const svg = screen.getByTestId('monitoring-chart');
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 300, right: 1000, bottom: 300, x: 0, y: 0, toJSON() {} }) as DOMRect;
    // the view is -100..500 s across x=56..988, so x=367 is second 100 (before the applied nasal cannula at 400)
    fireEvent.mouseMove(svg, { clientX: 367, clientY: 50 });
    await waitFor(() => expect(screen.getByTestId('oximetry-readout').textContent).toMatch(/Support: Support not documented/));
  });
  it('placing a new order adds an Ordered row only: applied support readout and SpO2 trace are unchanged', async () => {
    const { storage, clock, source } = setup(oxConfig(true), 500);
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} allowTestOrders />);
    await waitFor(() => expect(screen.getByTestId('trace-spo2').getAttribute('d')).toMatch(/^M/));
    const segments = () => screen.getByTestId('oximetry-readout').textContent;
    const trace = () => screen.getByTestId('trace-spo2').getAttribute('d');
    const beforeSegments = segments(); const beforeTrace = trace(); const beforeApplied = screen.getAllByTestId('timeline-applied').length;
    fireEvent.change(screen.getByLabelText(/^Device/), { target: { value: 'non_rebreather' } });
    fireEvent.change(screen.getByLabelText(/Flow/), { target: { value: '15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Place order' }));
    await waitFor(() => expect(screen.getAllByTestId('timeline-ordered')).toHaveLength(2));
    expect(screen.getAllByTestId('timeline-ordered')[1].textContent).toMatch(/Ordered.*Non-rebreather mask · 15 L\/min/);
    expect(screen.getAllByTestId('timeline-applied')).toHaveLength(beforeApplied);
    expect(segments()).toEqual(beforeSegments); expect(trace()).toBe(beforeTrace);
    expect(screen.getByTestId('oximetry-readout').textContent).toMatch(/Support: Nasal cannula · 2 L\/min/);
  });
  it('does not show the test-order form to learners by default, or any oximetry when the stage has none', async () => {
    const withOx = setup(oxConfig(true), 500);
    const { unmount } = render(<EmrMonitoringTab attemptId="att" source={withOx.source} clock={withOx.clock} storage={withOx.storage} tickMs={50} />);
    await screen.findByTestId('oximetry-readout');
    expect(screen.queryByRole('button', { name: 'Place order' })).toBeNull();
    expect(screen.queryByTestId('oxygen-timeline')).toBeNull();
    unmount();
    const without = setup(defaultConfig(), 500);
    render(<EmrMonitoringTab attemptId="att" source={without.source} clock={without.clock} storage={without.storage} tickMs={50} />);
    await screen.findByTestId('monitoring-chart');
    expect(screen.queryByTestId('panel-spo2')).toBeNull(); expect(screen.queryByTestId('oxygen-timeline')).toBeNull(); expect(screen.queryByTestId('support-strip')).toBeNull();
  });
});

describe('oxygen timeline gate: allowTestOrders && oximetryEnabled', () => {
  const nc2 = { kind: 'device' as const, device: 'nasal_cannula' as const, flowLpm: 2, fio2Pct: null };
  const ox = () => defaultConfig({ oximetry: { startSpo2: 98, startSupport: { kind: 'room_air' }, points: [{ id: 'p1', atSec: 300, spo2: 92 }], supportChanges: [{ id: 'a1', atSec: 400, support: nc2 }], orders: [{ id: 'o1', atSec: 200, support: nc2 }] } });
  const cases: [string, boolean, boolean, boolean][] = [
    ['learner default (no test orders), oximetry on', false, true, false],
    ['test orders allowed, oximetry on', true, true, true],
    ['test orders allowed, oximetry off', true, false, false],
    ['learner default, oximetry off', false, false, false],
  ];
  it.each(cases)('%s', async (_name, allow, oxOn, shown) => {
    const { storage, clock, source } = setup(oxOn ? ox() : defaultConfig(), 500);
    const { container } = render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} allowTestOrders={allow} />);
    await waitFor(() => expect(screen.getByTestId('trace-maternal').getAttribute('d')).toMatch(/^M/));
    expect(!!screen.queryByTestId('oxygen-timeline')).toBe(shown);
    expect(/Oxygen and oximetry timeline/.test(container.textContent ?? '')).toBe(shown);
    if (shown) { expect(screen.getAllByTestId('timeline-applied')).toHaveLength(2); expect(screen.getAllByTestId('timeline-ordered')).toHaveLength(1); }
    if (oxOn) { expect(screen.getByTestId('panel-spo2')).toBeTruthy(); expect(screen.getByTestId('oximetry-readout').textContent).toMatch(/Support: Nasal cannula · 2 L\/min/); }
  });
});

describe('interval key in the monitor top bar', () => {
  it('says FHR 10 bpm/row only when the fetal monitor is connected', async () => {
    const fetal = setup(defaultConfig(), 300);
    const { unmount } = render(<EmrMonitoringTab attemptId="att" source={fetal.source} clock={fetal.clock} storage={fetal.storage} tickMs={50} />);
    await screen.findByTestId('panel-fhr');
    const key = screen.getByTestId('interval-key');
    expect(key.textContent).toBe('10 s per division · 1 min bold · FHR 10 bpm/row');
    expect(screen.getByTestId('monitor-header').contains(key)).toBe(true);
    unmount();
    const off = setup(defaultConfig({ fetalChannelsEnabled: false, contractions: null }), 300);
    render(<EmrMonitoringTab attemptId="att" source={off.source} clock={off.clock} storage={off.storage} tickMs={50} />);
    await screen.findByTestId('panel-maternal');
    expect(screen.queryByTestId('panel-fhr')).toBeNull();
    expect(screen.getByTestId('interval-key').textContent).toBe('10 s per division · 1 min bold');
    expect(screen.getByTestId('monitor-header').contains(screen.getByTestId('interval-key'))).toBe(true);
  });
});

describe('fetal strip start (learner)', () => {
  const cond = (fetalStart: 'order_connection' | 'prerequisite_order_connection') => defaultConfig({
    fetalStart, oximetry: { ...defaultOximetry(), points: [{ id: 'p', atSec: 300, spo2: 96 }] },
    events: [{ id: 'hidden', kind: 'prolonged_decel', startSec: 1500, durationSec: 240, amplitudeBpm: 60 }],
  });
  const mountCond = (mode: 'order_connection' | 'prerequisite_order_connection', startOffset = 400) => {
    const env = setup(cond(mode), startOffset);
    const source = createLocalLearnerSource(() => cond(mode), env.clock, () => loadFetalState('att', env.storage));
    const ui = render(<EmrMonitoringTab attemptId="att" source={source} clock={env.clock} storage={env.storage} tickMs={50} />);
    return { ...env, source, ui };
  };
  it('shows no fetal strip, data or hint before the monitor is connected, while maternal pulse and SpO2 run', async () => {
    const { ui } = mountCond('prerequisite_order_connection');
    await waitFor(() => expect(screen.getByTestId('trace-maternal').getAttribute('d')).toMatch(/^M/));
    expect(screen.queryByTestId('panel-fhr')).toBeNull(); expect(screen.queryByTestId('panel-toco')).toBeNull();
    expect(screen.queryByTestId('not-connected-fhr')).toBeNull();
    expect(screen.getByTestId('trace-spo2').getAttribute('d')).toMatch(/^M/);
    const line = screen.getByTestId('active-channels').textContent ?? '';
    expect(line).toMatch(/Maternal pulse, SpO₂ with oxygen support\. Fetal monitoring is not connected\./);
    expect(ui.container.textContent).not.toMatch(/prerequisite|decel|hidden|Place order|FHR|TOCO|Fetal heart/i);
  });
  it('starts the strip at the connection time, hatched "Not connected" before it, without touching the other channels or the clock', async () => {
    const { storage, clock, ui } = mountCond('order_connection', 600);
    await waitFor(() => expect(screen.getByTestId('trace-maternal').getAttribute('d')).toMatch(/^M/));
    const maternalBefore = screen.getByTestId('trace-maternal').getAttribute('d'); const spo2Before = screen.getByTestId('trace-spo2').getAttribute('d');
    const clockBefore = screen.getByTestId('attempt-clock').textContent;
    saveFetalState('att', storage, { prerequisiteAtSec: null, orderAtSec: 590, connectedAtSec: 600 }); // what the harness saves
    await waitFor(() => expect(screen.getByTestId('panel-fhr')).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId('trace-fhr').getAttribute('d')).toMatch(/^M/));
    expect(screen.getByTestId('not-connected-fhr')).toBeTruthy(); expect(screen.getByTestId('not-connected-toco')).toBeTruthy();
    expect(screen.getByTestId('fetal-connected-marker').textContent).toMatch(/Fetal monitor connected 10:00/);
    expect(screen.getByTestId('active-channels').textContent).toMatch(/Fetal heart rate, External TOCO, Maternal pulse/);
    // The panels move down when the fetal strips appear, so compare the shape of each line (y relative to its first point), not absolute y.
    const shape = (d: string | null) => { const ys = [...(d ?? '').matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => Number(m[2])); return ys.map((y) => Math.round((y - ys[0]) * 10) / 10); };
    // within 0.1 px: the path is written with 1-decimal coordinates, so an x.x5 tie can round either way after the shift
    const sameShape = (a: number[], b: number[]) => { expect(a.length).toBe(b.length); a.forEach((v, i) => expect(Math.abs(v - b[i])).toBeLessThanOrEqual(0.1 + 1e-9)); };
    sameShape(shape(screen.getByTestId('trace-maternal').getAttribute('d')), shape(maternalBefore));
    sameShape(shape(screen.getByTestId('trace-spo2').getAttribute('d')), shape(spo2Before));
    expect(screen.getByTestId('attempt-clock').textContent).toBe(clockBefore);
    expect(clock.elapsedSec()).toBeGreaterThanOrEqual(600); expect(ui.container.textContent).not.toMatch(/hidden|prolonged/i);
  });
  it('keeps the connection time and state after a reload', async () => {
    const { storage, clock, ui } = mountCond('order_connection', 700);
    await screen.findByTestId('monitoring-chart');
    saveFetalState('att', storage, { prerequisiteAtSec: null, orderAtSec: 640, connectedAtSec: 660 });
    await screen.findByTestId('panel-fhr');
    ui.unmount();
    const again = createLocalLearnerSource(() => cond('order_connection'), clock, () => loadFetalState('att', storage));
    render(<EmrMonitoringTab attemptId="att" source={again} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('fetal-connected-marker').textContent).toMatch(/connected 11:00/));
    expect(screen.getByTestId('attempt-clock').textContent).toMatch(/11:4\d|11:[45]\d/);
  });
  it('reads "not connected" when hovering before the connection', async () => {
    const { storage } = mountCond('order_connection', 700);
    await screen.findByTestId('monitoring-chart');
    saveFetalState('att', storage, { prerequisiteAtSec: null, orderAtSec: 640, connectedAtSec: 660 });
    const svg = await screen.findByTestId('monitoring-chart');
    await screen.findByTestId('fetal-connected-marker');
    svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 300, right: 1000, bottom: 300, x: 0, y: 0, toJSON() {} }) as DOMRect;
    fireEvent.mouseMove(svg, { clientX: 300, clientY: 50 }); // second ~ 10 + 700 - 600 + ... lands before 660
    await waitFor(() => expect(screen.getByTestId('hover-readout').textContent).toMatch(/Fetal monitor not connected/));
  });
});

describe('completed case (learner)', () => {
  it('says the case was completed, keeps history, and offers no live view', async () => {
    const { storage, clock } = setup(defaultConfig({ stageDurationSec: 1800 }), 75);
    const base = createLocalLearnerSource(() => defaultConfig({ stageDurationSec: 1800 }), clock);
    const source: LearnerMonitoringSource = { getMeta: base.getMeta, getWindow: async (r) => ({ ...(await base.getWindow(r)), traceEndedAtSec: 75, endReason: 'completed' }) };
    render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
    await waitFor(() => expect(screen.getByTestId('live-badge').textContent).toMatch(/Case completed/));
    expect(screen.getByTestId('live-badge').textContent).not.toMatch(/Live/);
    expect(screen.getByTestId('trace-ended').textContent).toMatch(/The case was completed at 1:15\. Monitoring stopped there/);
    await waitFor(() => expect(screen.getByTestId('trace-maternal').getAttribute('d')).toMatch(/^M/)); // the trace up to completion is still drawn
  });
});

describe('MonitoringAuthoring (Super Admin)', () => {
  const as = (role: string) => ({ id: 'u', role } as unknown as Profile);
  const stages = [{ id: 'a', label: 'Stage A' }, { id: 'b', label: 'Stage B' }];
  it('labels TOCO controls as relative activity, not mmHg', async () => {
    render(<MonitoringAuthoring profile={as('super_admin')} stages={stages} loadConfig={async () => defaultConfig()} saveConfig={vi.fn()} />);
    expect(await screen.findByLabelText(/Peak above rest \(relative activity\)/)).toBeTruthy();
    expect(screen.getByLabelText(/Resting level \(relative activity\)/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/mmHg/);
  });
  it('lets a Super Admin set the starting state, samples, applied changes, orders and SpO2 gaps per stage, and save', async () => {
    const configs: Record<string, AuthorConfig> = { a: defaultConfig({ fetalChannelsEnabled: false, contractions: null }), b: defaultConfig() };
    const save = vi.fn(async (id: string, c: AuthorConfig) => { configs[id] = c; });
    render(<MonitoringAuthoring profile={as('super_admin')} stages={stages} loadConfig={async (id) => structuredClone(configs[id])} saveConfig={save} />);
    fireEvent.click(await screen.findByLabelText(/Show SpO₂ and oxygen support in this stage/)); // available even though fetal channels are off
    fireEvent.change(screen.getByLabelText('Starting SpO₂ (%)'), { target: { value: '97' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add SpO₂ sample' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add applied change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add order' }));
    expect(screen.getAllByTestId('spo2-row')).toHaveLength(1); expect(screen.getAllByTestId('support-change-row')).toHaveLength(1); expect(screen.getAllByTestId('order-row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add signal gap' }));
    const gapChannel = screen.getByLabelText(/Gap 1 channel/) as HTMLSelectElement;
    expect(Array.from(gapChannel.options).map((o) => o.value)).toContain('spo2');
    fireEvent.change(gapChannel, { target: { value: 'spo2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const saved = save.mock.calls[0][1];
    expect(saved.oximetry?.startSpo2).toBe(97); expect(saved.oximetry?.points).toHaveLength(1); expect(saved.oximetry?.supportChanges).toHaveLength(1); expect(saved.oximetry?.orders).toHaveLength(1);
    expect(saved.gaps[0].channel).toBe('spo2');
    // the author preview draws the oximetry strips
    expect(screen.getByTestId('panel-spo2')).toBeTruthy();
  });
  it('turning SpO2 off, saving and reloading keeps the samples, support, orders and gaps; turning it on restores them', async () => {
    const store: Record<string, AuthorConfig> = {
      a: defaultConfig({
        fetalChannelsEnabled: false, contractions: null,
        gaps: [{ id: 'g1', channel: 'spo2', startSec: 700, durationSec: 30 }],
        oximetry: { ...defaultOximetry(), points: [{ id: 'p1', atSec: 500, spo2: 96 }, { id: 'p2', atSec: 1200, spo2: 95 }],
          supportChanges: [{ id: 'a1', atSec: 400, support: { kind: 'room_air' } }], orders: [{ id: 'o1', atSec: 350, support: { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } }] },
      }),
    };
    const save = vi.fn(async (id: string, c: AuthorConfig) => { store[id] = structuredClone(c); });
    const open = () => render(<MonitoringAuthoring profile={as('super_admin')} stages={[{ id: 'a', label: 'Stage A' }]} loadConfig={async (id) => structuredClone(store[id])} saveConfig={save} />);
    let view = open();
    fireEvent.click(await screen.findByLabelText(/Show SpO₂ and oxygen support in this stage/)); // off
    expect(screen.queryByTestId('oximetry-authoring')?.querySelector('[data-testid=spo2-row]')).toBeNull();
    expect(screen.getByTestId('oximetry-off-note').textContent).toMatch(/2 samples, 1 applied change, 1 order and any SpO₂ signal gaps are kept/);
    expect(screen.queryByTestId('panel-spo2')).toBeNull(); // the author preview drops the strip too
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(store.a.oximetry?.enabled).toBe(false);
    expect(store.a.oximetry?.points).toHaveLength(2); expect(store.a.oximetry?.supportChanges).toHaveLength(1); expect(store.a.oximetry?.orders).toHaveLength(1);
    expect(store.a.gaps).toHaveLength(1);
    view.unmount();
    view = open(); // reload
    const box = (await screen.findByLabelText(/Show SpO₂ and oxygen support in this stage/)) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.getByTestId('oximetry-off-note')).toBeTruthy();
    fireEvent.click(box); // on again
    expect(screen.getAllByTestId('spo2-row')).toHaveLength(2);
    expect((screen.getAllByTestId('spo2-row')[0].querySelectorAll('input')[0] as HTMLInputElement).value).toBe('500');
    expect(screen.getAllByTestId('support-change-row')).toHaveLength(1); expect(screen.getAllByTestId('order-row')).toHaveLength(1);
    expect((screen.getByLabelText(/Gap 1 channel/) as HTMLSelectElement).value).toBe('spo2');
    expect(screen.getByTestId('panel-spo2')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(store.a.oximetry?.enabled).toBe(true); expect(store.a.oximetry?.points.map((p) => p.atSec)).toEqual([500, 1200]);
    view.unmount();
  });
  it('a stage that never had oximetry still starts with defaults when ticked, and off-then-on before saving loses nothing', async () => {
    render(<MonitoringAuthoring profile={as('super_admin')} stages={[{ id: 'a', label: 'Stage A' }]} loadConfig={async () => defaultConfig()} saveConfig={vi.fn()} />);
    const box = await screen.findByLabelText(/Show SpO₂ and oxygen support in this stage/) as HTMLInputElement;
    fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Add SpO₂ sample' }));
    fireEvent.click(box); fireEvent.click(box);
    expect(screen.getAllByTestId('spo2-row')).toHaveLength(1);
  });
  it('blocks saving an oximetry value that is out of range, and never shows the section to non-admins', async () => {
    render(<MonitoringAuthoring profile={as('super_admin')} stages={stages} loadConfig={async () => defaultConfig({ oximetry: defaultOximetry() })} saveConfig={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('Starting SpO₂ (%)'), { target: { value: '30' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Starting SpO₂/);
    expect((screen.getByRole('button', { name: 'Save stage' }) as HTMLButtonElement).disabled).toBe(true);
  });
  it('lets a Super Admin choose when the fetal strip starts, remembers the timing while off, and saves it', async () => {
    const save = vi.fn(async () => {});
    render(<MonitoringAuthoring profile={as('super_admin')} stages={[{ id: 'a', label: 'Stage A' }]} loadConfig={async () => defaultConfig()} saveConfig={save} />);
    const select = (await screen.findByLabelText(/Fetal strip starts/)) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['off', 'connected', 'order_connection', 'prerequisite_order_connection']);
    expect(select.value).toBe('connected');
    fireEvent.change(select, { target: { value: 'prerequisite_order_connection' } });
    fireEvent.change(select, { target: { value: 'off' } });
    expect(screen.queryByText('Fetal heart rate')).toBeNull(); // fetal sections hide while off
    fireEvent.change(select, { target: { value: 'order_connection' } });
    expect(select.value).toBe('order_connection'); expect(screen.getByText('Fetal heart rate')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const saved = (save.mock.calls[0] as unknown as [string, AuthorConfig])[1];
    expect(saved.fetalChannelsEnabled).toBe(true); expect(saved.fetalStart).toBe('order_connection');
  });
  it('refuses everyone except Super Admins and never loads a config for them', () => {
    for (const role of ['student', 'school_admin', 'test_user']) {
      const load = vi.fn(); const { unmount } = render(<MonitoringAuthoring profile={as(role)} stages={stages} loadConfig={load} saveConfig={vi.fn()} />);
      expect(screen.getByRole('alert').textContent).toMatch(/Super Admins only/); expect(load).not.toHaveBeenCalled(); unmount();
    }
    const { container } = render(<MonitoringAuthoring profile={null} stages={stages} loadConfig={vi.fn()} saveConfig={vi.fn()} />);
    expect(container.textContent).toMatch(/Super Admins only/);
  });
  it('edits per stage, blocks invalid saves, and saves a valid change', async () => {
    const configs: Record<string, AuthorConfig> = { a: defaultConfig(), b: defaultConfig({ fetalChannelsEnabled: false }) };
    const save = vi.fn(async (id: string, c: AuthorConfig) => { configs[id] = c; });
    render(<MonitoringAuthoring profile={as('super_admin')} stages={stages} loadConfig={async (id) => structuredClone(configs[id])} saveConfig={save} />);
    const baseline = await screen.findByLabelText(/^Baseline \(bpm\)/);
    fireEvent.change(baseline, { target: { value: '20' } });
    expect(screen.getByRole('alert').textContent).toMatch(/Fetal baseline/);
    expect((screen.getByRole('button', { name: 'Save stage' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(baseline, { target: { value: '155' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add event' }));
    expect(screen.getAllByTestId('event-row')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Add signal gap' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save stage' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [id, saved] = save.mock.calls[0]; expect(id).toBe('a');
    expect(saved.fhr.baselineBpm).toBe(155); expect(saved.events).toHaveLength(1); expect(saved.gaps).toHaveLength(1);
    // postpartum stage: fetal sections are hidden
    fireEvent.click(screen.getByRole('tab', { name: 'Stage B' }));
    await waitFor(() => expect((screen.getByRole('tab', { name: 'Stage B' })).getAttribute('aria-selected')).toBe('true'));
    await screen.findByText(/Signal gaps/);
    expect(screen.queryByText('Fetal heart rate')).toBeNull(); expect(screen.queryByText('Contractions')).toBeNull();
  });
});

it('can review a selected earlier mark in full screen without changing the saved trace', async () => {
  const { storage, clock, source, advance } = setup(defaultConfig({ stageDurationSec: 3600 }), 75);
  render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={25} />);
  await screen.findByTestId('monitoring-chart');
  const add = (label: string) => {
    fireEvent.change(screen.getByPlaceholderText('Time mark (optional note)'), { target: { value: label } });
    fireEvent.click(screen.getByRole('button', { name: /Mark current time/ }));
  };
  add('First');
  advance(780);
  await waitFor(() => expect(screen.getByRole('button', { name: /Mark current time/ }).textContent).toContain('14:15'));
  add('Second');
  const saved = loadMarks('att', storage);
  expect(saved.map(m => m.label)).toEqual(['First', 'Second']);
  fireEvent.click(screen.getByTestId('monitor-fullscreen-toggle'));
  const select = screen.getByRole('combobox', { name: 'Time marks' }) as HTMLSelectElement;
  expect(select.value).toBe(saved[1].id);
  fireEvent.change(select, { target: { value: saved[0].id } });
  fireEvent.click(screen.getByRole('button', { name: 'View' }));
  expect(await screen.findByRole('button', { name: 'Return to live' })).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(select.value).toBe(saved[0].id);
  expect(loadMarks('att', storage)).toEqual(saved);
});
