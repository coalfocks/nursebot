import { expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { defaultConfig } from './config';
import { makeStrip } from './telemetry';
import { metaResponse, validateConfigForSave, windowResponse } from './server/handlers';
import { createLocalLearnerSource } from './engine';
import { createAttemptClock } from './clock';
import { defaultOximetry } from './oximetry';
import MonitoringAuthoring from './MonitoringAuthoring';
import EmrMonitoringTab from './EmrMonitoringTab';
import type { Profile } from '../../../lib/roles';

const config = defaultConfig({
  fetalChannelsEnabled: false,
  telemetry: { segments: [
    { atSec: 0, bpm: 76, rhythm: 'sinus' },
    { atSec: 10, bpm: 126, rhythm: 'irregular' },
    { atSec: 100, bpm: 90, rhythm: 'ectopy' },
  ] },
});
const request = { fromSec: 0, toSec: 10000 };

it('keeps the plan on the server, cuts off at completion and hides disconnected channels', () => {
  const ctx = { enabled: true, config, elapsedSec: 8.5, ended: true };
  expect(metaResponse(ctx)).toEqual({ enabled: true, telemetryEnabled: true, fetalChannelsEnabled: false, oximetryEnabled: false, elapsedSec: 8.5, ended: true });
  const w = windowResponse(ctx, request);
  expect(w.ecg?.microvolts).toHaveLength(1001);
  expect(w.traceEndedAtSec).toBe(8);
  expect(w.maternal).toEqual(Array(9).fill(76));
  expect(w.fhr).toEqual([]);
  expect(w.toco).toEqual([]);
  expect(JSON.stringify(w)).not.toMatch(/"segments"|"rhythm"|irregular|"atSec"|"seed"|ectopy/i);
  expect(windowResponse({ ...ctx, enabled: false }, request).ecg).toBeUndefined();
  expect(windowResponse({ ...ctx, config: defaultConfig() }, request).ecg).toBeUndefined();
  expect(windowResponse(ctx, { ...request, fromSec: 10 }).ecg).toBeUndefined();
});

it('matches overlapping strips through rhythm changes, truncates long windows and breaks at signal loss', () => {
  const long = makeStrip(config, 0, 110);
  expect(long.microvolts).toHaveLength(1501);
  expect(makeStrip(config, 99, 105).microvolts).toEqual(long.microvolts.slice(125, 876));
  const c = { ...config, gaps: [{ id: 'g', channel: 'maternal' as const, startSec: 4, durationSec: 5 }], oximetry: defaultOximetry() };
  const w = windowResponse({ enabled: true, config: c, elapsedSec: 11 }, request);
  expect(w.ecg?.microvolts.slice(500,1125)).toEqual(Array(625).fill(null));
  expect(w.maternal.slice(8)).toEqual([null,76,126,126]);
  expect(w.spo2[5]).toEqual(expect.any(Number));
  expect(w.ecg?.microvolts[1125]).toEqual(expect.any(Number));
});

it('rejects invalid or ambiguous plans before a save', () => {
  expect(validateConfigForSave(config)).toEqual([]);
  expect(validateConfigForSave({ ...config, fetalChannelsEnabled: true })).not.toEqual([]);
  const s = config.telemetry!.segments[0];
  for (const segments of [[], [null], [s,s], [{ ...s, atSec: 1 }], [s,{ ...s, atSec: 1800 }],
    [{ ...s, bpm: 181 }], [{ ...s, bpm: 34 }], [{ ...s, rhythm: 'unknown' }], Array(25).fill(s)]) {
    expect(validateConfigForSave({ ...config, telemetry: { segments } })).not.toEqual([]);
  }
});

it('lets an author configure, preview and save a timed transition', async () => {
  const save = vi.fn(async () => ({ revision: 2 }));
  render(<MonitoringAuthoring profile={{ id: 'qa', role: 'super_admin' } as unknown as Profile}
    stages={[{ id: '1', label: 'Demo' }]} loadConfig={async () => defaultConfig()} saveConfig={save} />);
  fireEvent.change(await screen.findByLabelText(/Monitor type/), { target: { value: 'ecg' } });
  fireEvent.click(screen.getByText('Add rhythm change'));
  fireEvent.change(screen.getAllByLabelText('Rhythm')[1], { target: { value: 'irregular' } });
  fireEvent.change(screen.getAllByLabelText('Rate (bpm)')[1], { target: { value: '121' } });
  fireEvent.click(screen.getByText(/121 bpm/));
  expect(screen.getByTestId('telemetry-strip')).toHaveTextContent('121');
  fireEvent.click(screen.getByText('Save stage'));
  await waitFor(() => expect(save).toHaveBeenCalledWith('1', expect.objectContaining({
    fetalChannelsEnabled: false, telemetry: { segments: [expect.anything(), { atSec: 60, bpm: 121, rhythm: 'irregular' }] },
  }), null));
});

it('reviews a six-second page, then returns to live without disclosing the diagnosis', async () => {
  const storage = { getItem: () => null, setItem: () => {} };
  const clock = createAttemptClock('sample', storage, () => 900000);
  clock.shift(14);
  const source = createLocalLearnerSource(() => config, clock);
  const { container } = render(<EmrMonitoringTab attemptId="sample" source={source} clock={clock} storage={storage} />);
  expect(await screen.findByTestId('telemetry-strip')).toHaveTextContent('126');
  expect(container.textContent).not.toMatch(/atrial|irregular|fetal|maternal|sinus|PVC/i);
  fireEvent.click(screen.getByRole('button', { name: '‹ 6 s' }));
  await waitFor(() => expect(screen.getByTestId('telemetry-strip')).toHaveTextContent('76'));
  fireEvent.click(screen.getByRole('button', { name: 'Return to live' }));
  await waitFor(() => expect(screen.getByTestId('telemetry-strip')).toHaveTextContent('126'));
});
