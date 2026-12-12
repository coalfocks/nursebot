import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmrMonitoringTab from './EmrMonitoringTab';
import MonitoringAuthoring from './MonitoringAuthoring';
import { createLocalLearnerSource } from './engine';
import { createAttemptClock, loadMarks } from './clock';
import { defaultConfig } from './config';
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
    const source: LearnerMonitoringSource = { getMeta: async () => ({ enabled: true, fetalChannelsEnabled: true }), getWindow: async (r) => ({ fromSec: r.fromSec, toSec: r.toSec, stepSec: 1, fhr: [], toco: [], maternal: [] }) };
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

describe('MonitoringAuthoring (Super Admin)', () => {
  const as = (role: string) => ({ id: 'u', role } as unknown as Profile);
  const stages = [{ id: 'a', label: 'Stage A' }, { id: 'b', label: 'Stage B' }];
  it('labels TOCO controls as relative activity, not mmHg', async () => {
    render(<MonitoringAuthoring profile={as('super_admin')} stages={stages} loadConfig={async () => defaultConfig()} saveConfig={vi.fn()} />);
    expect(await screen.findByLabelText(/Peak above rest \(relative activity\)/)).toBeTruthy();
    expect(screen.getByLabelText(/Resting level \(relative activity\)/)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/mmHg/);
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
