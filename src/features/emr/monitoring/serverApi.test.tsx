import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';

vi.mock('../../../lib/supabase', () => ({ supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'tok-123' } } }) } } }));

import { createServerAttemptClock, createServerLearnerSource, monitoringApiBase, monitoringFetch, MonitoringApiError } from './serverApi';
import { useEmrMonitoring } from './useEmrMonitoring';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('monitoring client', () => {
  beforeEach(() => { vi.stubEnv('VITE_EMR_MONITORING_API_URL', 'https://api.example.test/monitoring/v1/'); });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it('is off unless the API url is configured at build time', async () => {
    vi.stubEnv('VITE_EMR_MONITORING_API_URL', '');
    expect(monitoringApiBase()).toBeNull();
    await expect(monitoringFetch('/x')).rejects.toBeInstanceOf(MonitoringApiError);
    const { result } = renderHook(() => useEmrMonitoring('a1'));
    expect(result.current.status).toBe('off'); // no request, no tab
  });
  it('sends the signed-in user token and never a client clock', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { enabled: true, fetalChannelsEnabled: true, oximetryEnabled: false, elapsedSec: 12.5 }));
    const clock = createServerAttemptClock('a1');
    const meta = await createServerLearnerSource('a1', clock).getMeta();
    expect(meta).toEqual({ enabled: true, fetalChannelsEnabled: true, oximetryEnabled: false });
    const [url, init] = spy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.test/monitoring/v1/assignments/a1/meta');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tok-123');
    expect(init.body).toBe('{}');
    expect(clock.elapsedSec()).toBeGreaterThanOrEqual(12.5);
  });
  it('window requests send only the two sample times, and the clock follows the server answer', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { fromSec: 0, toSec: 4, stepSec: 1, fhr: [], toco: [], maternal: [1, 2, 3, 4, 5], spo2: [], supportSegments: [], oxygenTimeline: [], fetalConnectedAtSec: null, elapsedSec: 4.7 }));
    const clock = createServerAttemptClock('a1');
    const w = await createServerLearnerSource('a1', clock).getWindow({ fromSec: 0, toSec: 99999 });
    expect(JSON.parse((spy.mock.calls[0][1] as RequestInit).body as string)).toEqual({ fromSec: 0, toSec: 99999 });
    expect((w as unknown as { elapsedSec?: number }).elapsedSec).toBeUndefined(); // the extra field is not passed on as sample data
    expect(w.maternal).toHaveLength(5);
    expect(Math.floor(clock.elapsedSec())).toBe(4); expect(clock.hasSynced()).toBe(true);
  });
  it('keeps the attempt clock moving between answers and lets a new answer correct it', () => {
    let t = 1000; vi.spyOn(performance, 'now').mockImplementation(() => t);
    const clock = createServerAttemptClock('a1');
    clock.sync(100); t += 5000; expect(clock.elapsedSec()).toBeCloseTo(105, 1);
    clock.sync(200); expect(clock.elapsedSec()).toBeCloseTo(200, 1); // a reload gets the server's number again, not a restart
    clock.sync(Number.NaN); expect(clock.elapsedSec()).toBeCloseTo(200, 1);
  });
  it('stops the clock when the server says the case is completed', () => {
    let t = 1000; vi.spyOn(performance, 'now').mockImplementation(() => t);
    const clock = createServerAttemptClock('a1');
    clock.sync(75, true); t += 60000;
    expect(clock.elapsedSec()).toBe(75); // does not run on after completion
    clock.sync(75, true); expect(clock.elapsedSec()).toBe(75);
  });
  it('shows the tab only when the server says monitoring applies', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { enabled: true, fetalChannelsEnabled: false, oximetryEnabled: true, elapsedSec: 1 }));
    const on = renderHook(() => useEmrMonitoring('assign-on'));
    await waitFor(() => expect(on.result.current.status).toBe('enabled'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(200, { enabled: false, fetalChannelsEnabled: false, oximetryEnabled: false, elapsedSec: 0 }));
    const off = renderHook(() => useEmrMonitoring('assign-off'));
    await waitFor(() => expect(off.result.current.status).toBe('disabled'));
  });
  it('treats a refusal as "no tab", not an error, and surfaces other failures', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(403, { error: 'forbidden', message: 'Not allowed.' }));
    const denied = renderHook(() => useEmrMonitoring('someone-elses'));
    await waitFor(() => expect(denied.result.current.status).toBe('disabled'));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json(500, { error: 'server_error', message: 'Something went wrong.' }));
    const broken = renderHook(() => useEmrMonitoring('a2'));
    await waitFor(() => expect(broken.result.current.status).toBe('error'));
    const none = renderHook(() => useEmrMonitoring(undefined));
    expect(none.result.current.status).toBe('off');
  });
});
