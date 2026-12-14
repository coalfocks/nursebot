import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import EmrMonitoringTab from './EmrMonitoringTab';
import { fixtureConfig } from './chartSeriesFixture';
import { createLocalLearnerSource } from './engine';
import { createAttemptClock } from './clock';
import { VIEWPORT_MARGIN_PX } from './chartLayout';

const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const mount = () => {
  const storage = store();
  const clock = createAttemptClock('att', storage, () => 10_000_000); clock.shift(900);
  const source = createLocalLearnerSource(() => fixtureConfig(), clock);
  return render(<EmrMonitoringTab attemptId="att" source={source} clock={clock} storage={storage} tickMs={50} />);
};

describe('learner monitor full-screen view', () => {
  it('opens over the whole viewport with a 34 px bar directly above the channel stack, and changes no data', async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId('trace-fhr').getAttribute('d')).toMatch(/^M/));
    const traces = () => ['fhr', 'toco', 'maternal', 'spo2'].map((k) => screen.getByTestId(`trace-${k}`).getAttribute('d'));
    const before = traces();
    const section = screen.getByTestId('monitoring-section');
    expect(section.getAttribute('data-fullscreen')).toBe('false');
    expect(section.className).not.toMatch(/fixed/);
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(section.getAttribute('data-fullscreen')).toBe('true');
    expect(section.className).toMatch(/\bfixed\b/); expect(section.className).toMatch(/\binset-0\b/);
    expect(section.getAttribute('role')).toBe('dialog');
    const header = screen.getByTestId('monitor-header');
    expect(header.className).toMatch(new RegExp(`h-\\[${VIEWPORT_MARGIN_PX}px\\]`));
    // the chart is the very next thing under the bar: nothing else takes vertical space above the plots
    expect(header.nextElementSibling).toBe(screen.getByTestId('monitoring-chart-frame'));
    expect(traces()).toEqual(before);
    // everything the learner had is still there, below the plots
    expect(screen.getByTestId('oximetry-readout')).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Scroll tracing' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Mark current time/ })).toBeTruthy();
    expect(screen.getByTestId('active-channels')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(section.getAttribute('data-fullscreen')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit full screen' }));
    expect(section.getAttribute('data-fullscreen')).toBe('false');
    expect(traces()).toEqual(before);
  });
  it('brings the strip back to the top of the full-screen view after every history jump (marks View, page buttons, Return to live)', async () => {
    mount();
    await waitFor(() => expect(screen.getByTestId('trace-fhr').getAttribute('d')).toMatch(/^M/));
    const section = screen.getByTestId('monitoring-section');
    let top = 0; Object.defineProperty(section, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    fireEvent.click(screen.getByRole('button', { name: /Mark current time/ }));
    // inline (not full screen) the page scroll is left alone
    top = 400; fireEvent.click(screen.getByRole('button', { name: /1 min$/ }));
    expect(top).toBe(400);
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    top = 400; fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(top).toBe(0);
    top = 400; fireEvent.click(screen.getByRole('button', { name: /5 min$/ }));
    expect(top).toBe(0);
    expect(screen.getByTestId('live-badge').textContent).toMatch(/Reviewing history/);
    top = 400; fireEvent.click(screen.getByRole('button', { name: 'Return to live' }));
    expect(top).toBe(0);
    expect(screen.getByTestId('live-badge').textContent).toMatch(/Live/);
  });
});
