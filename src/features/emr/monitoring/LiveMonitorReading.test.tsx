import { describe, expect, it } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import LiveMonitorReading from './LiveMonitorReading';
import { createLocalLearnerSource } from './engine';
import { createAttemptClock } from './clock';
import { defaultConfig } from './config';
import { defaultOximetry } from './oximetry';
import type { AuthorConfig } from './types';

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), raw: m }; };
const NC2 = { kind: 'device', device: 'nasal_cannula', flowLpm: 2, fio2Pct: null } as const;
const mount = (config: AuthorConfig, atSec: number) => {
  const storage = store(); let t = 5_000_000;
  const clock = createAttemptClock('a', storage, () => t); clock.shift(atSec);
  const source = createLocalLearnerSource(() => config, clock);
  const ui = render(<LiveMonitorReading source={source} clock={clock} tickMs={20} />);
  return { storage, clock, advance: (s: number) => { t += s * 1000; }, ...ui };
};
const base = (extra: Partial<AuthorConfig> = {}) => defaultConfig({ fetalChannelsEnabled: false, contractions: null, stageDurationSec: 1200, ...extra });

describe('LiveMonitorReading', () => {
  it('shows the maternal reading and the applied support as separate lines, from the monitor source', async () => {
    const { storage } = mount(base({ oximetry: { ...defaultOximetry(), startSpo2: 96, supportChanges: [{ id: 'a', atSec: 100, support: NC2 }] } }), 300);
    await waitFor(() => expect(screen.getByTestId('live-maternal').textContent).toMatch(/^\d+ bpm$/));
    expect(screen.getByTestId('live-spo2').textContent).toMatch(/^\d+%$/);
    expect(screen.getByTestId('live-support').textContent).toBe('Nasal cannula · 2 L/min');
    expect(screen.getByTestId('live-reading').textContent).toMatch(/not charted/);
    expect(storage.raw.size).toBe(1); // only the attempt clock; the reading writes nothing
  });
  it('a new order never changes the support or the saturation shown', async () => {
    const withOrder = base({ oximetry: { ...defaultOximetry(), startSpo2: 96, orders: [{ id: 'o', atSec: 50, support: { kind: 'device', device: 'non_rebreather', flowLpm: 15, fio2Pct: 90 } }] } });
    mount(withOrder, 300);
    await waitFor(() => expect(screen.getByTestId('live-support').textContent).toBe('Room air'));
    expect(screen.getByTestId('live-reading').textContent).not.toMatch(/Non-rebreather|15 L|90%/);
  });
  it('shows support that was never documented as not documented, not as room air or a device', async () => {
    mount(base({ oximetry: { ...defaultOximetry(), startSupport: { kind: 'unknown' } } }), 300);
    await waitFor(() => expect(screen.getByTestId('live-support').textContent).toBe('Support not documented'));
  });
  it('shows a lost signal as lost, never the last good value', async () => {
    const config = base({ gaps: [{ id: 'g', channel: 'all', startSec: 200, durationSec: 200 }], oximetry: { ...defaultOximetry(), startSpo2: 97 } });
    mount(config, 300); // inside the gap
    await waitFor(() => expect(screen.getByTestId('live-maternal').textContent).toBe('Signal lost'));
    expect(screen.getByTestId('live-spo2').textContent).toBe('Signal lost');
    expect(screen.getByTestId('live-reading').textContent).not.toMatch(/\d+ bpm|97%/);
  });
  it('leaves out SpO2 and support entirely when oximetry is off, and says the trace ended instead of showing stale numbers', async () => {
    const off = mount(base(), 300);
    await waitFor(() => expect(screen.getByTestId('live-maternal').textContent).toMatch(/bpm/));
    expect(screen.queryByTestId('live-spo2')).toBeNull(); expect(screen.queryByTestId('live-support')).toBeNull();
    off.unmount();
    mount(base({ oximetry: { ...defaultOximetry(), enabled: false, startSpo2: 90 } }), 300);
    await waitFor(() => expect(screen.getByTestId('live-maternal').textContent).toMatch(/bpm/));
    expect(screen.queryByTestId('live-spo2')).toBeNull();
  });
  it('stops showing readings once the monitor trace has ended', async () => {
    const { advance } = mount(base({ oximetry: defaultOximetry() }), 1100);
    await waitFor(() => expect(screen.getByTestId('live-maternal')).toBeTruthy());
    await act(async () => { advance(200); await new Promise((r) => setTimeout(r, 80)); });
    await waitFor(() => expect(screen.getByTestId('live-ended').textContent).toMatch(/trace has ended/));
    expect(screen.queryByTestId('live-maternal')).toBeNull();
  });
});
