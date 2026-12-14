import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VitalSigns } from './types';

const { api } = vi.hoisted(() => ({ api: { listFlowsheetVitals: vi.fn() } }));
vi.mock('./api', () => ({ emrApi: api }));

import {
  acquireChartVitals,
  getChartVitalsRead,
  publishChartVitals,
  releaseChartVitals,
  resetChartVitalsForTests,
  retryChartVitals,
} from './chartVitalsRead';

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = () => new Promise((r) => setTimeout(r, 0));
const row = (id: string, weight?: number): VitalSigns => ({ id, patientId: 'p402', timestamp: '2026-10-02T06:15:00Z', weight } as VitalSigns);
const SCOPE = { patientId: 'p402', assignmentId: 'fresh-402', roomId: 9402 };

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetChartVitalsForTests();
});
afterEach(() => resetChartVitalsForTests());

describe('shared chart vitals read', () => {
  it('reads through the throwing, cutoff-scoped listFlowsheetVitals with the attempt and room', async () => {
    api.listFlowsheetVitals.mockResolvedValue([row('v1', 12)]);
    const key = acquireChartVitals(SCOPE);
    expect(getChartVitalsRead(key)).toEqual({ status: 'loading' });
    await flush();
    expect(api.listFlowsheetVitals).toHaveBeenCalledWith('p402', 'fresh-402', 9402, { signal: expect.any(AbortSignal) });
    expect(getChartVitalsRead(key)).toMatchObject({ status: 'ok', rows: [{ id: 'v1' }] });
  });

  it('a failed read is an error state (not an empty ok), and Retry recovers', async () => {
    api.listFlowsheetVitals.mockRejectedValueOnce(new Error('Unable to load vitals'));
    const key = acquireChartVitals(SCOPE);
    await flush();
    expect(getChartVitalsRead(key)).toEqual({ status: 'error', message: 'Unable to load vitals' });
    api.listFlowsheetVitals.mockResolvedValueOnce([row('v1', 12)]);
    retryChartVitals(key);
    expect(getChartVitalsRead(key)).toEqual({ status: 'loading' });
    await flush();
    expect(getChartVitalsRead(key)).toMatchObject({ status: 'ok', rows: [{ weight: 12 }] });
  });

  it('a confirmed empty read is ok with no rows', async () => {
    api.listFlowsheetVitals.mockResolvedValue([]);
    const key = acquireChartVitals(SCOPE);
    await flush();
    expect(getChartVitalsRead(key)).toEqual({ status: 'ok', rows: [] });
  });

  it('views of the same chart share one read; a stale (superseded) response is ignored', async () => {
    const first = deferred<VitalSigns[]>();
    const second = deferred<VitalSigns[]>();
    api.listFlowsheetVitals.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const key = acquireChartVitals(SCOPE);
    acquireChartVitals(SCOPE); // second view (e.g. the Vitals tab) joins the same entry
    expect(api.listFlowsheetVitals).toHaveBeenCalledTimes(1);
    const firstSignal = api.listFlowsheetVitals.mock.calls[0][3].signal as AbortSignal;
    retryChartVitals(key);
    expect(firstSignal.aborted).toBe(true);
    second.resolve([row('new', 12)]);
    await flush();
    first.reject(new Error('late failure from the superseded request'));
    await flush();
    expect(getChartVitalsRead(key)).toMatchObject({ status: 'ok', rows: [{ id: 'new' }] });
  });

  it('out-of-order success from an older request never overwrites a newer result', async () => {
    const first = deferred<VitalSigns[]>();
    api.listFlowsheetVitals.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('down'));
    const key = acquireChartVitals(SCOPE);
    retryChartVitals(key);
    await flush();
    expect(getChartVitalsRead(key)).toMatchObject({ status: 'error' });
    first.resolve([row('old', 16.2)]);
    await flush();
    expect(getChartVitalsRead(key)).toMatchObject({ status: 'error' });
  });

  it('chart switch: releasing the last view drops the entry (failure included); a late response is ignored; re-open reads fresh', async () => {
    const late = deferred<VitalSigns[]>();
    api.listFlowsheetVitals.mockRejectedValueOnce(new Error('down')).mockReturnValueOnce(late.promise);
    const key = acquireChartVitals(SCOPE);
    await flush();
    expect(getChartVitalsRead(key)).toMatchObject({ status: 'error' });
    releaseChartVitals(key);
    expect(getChartVitalsRead(key)).toEqual({ status: 'loading' }); // no stale failure for a re-opened chart
    const again = acquireChartVitals(SCOPE);
    expect(again).toBe(key);
    expect(api.listFlowsheetVitals).toHaveBeenCalledTimes(2);
    releaseChartVitals(key); // switch away again before it answers
    late.resolve([row('late', 99)]);
    await flush();
    expect(getChartVitalsRead(key)).toEqual({ status: 'loading' });
  });

  it('a successful read published by another view of the same chart supersedes an in-flight or failed read', async () => {
    const pending = deferred<VitalSigns[]>();
    api.listFlowsheetVitals.mockReturnValueOnce(pending.promise);
    const key = acquireChartVitals(SCOPE);
    publishChartVitals(SCOPE, [row('pub', 12)]);
    pending.reject(new Error('late failure'));
    await flush();
    expect(getChartVitalsRead(key)).toMatchObject({ status: 'ok', rows: [{ id: 'pub' }] });
    // Publishing for a chart nobody shows is a no-op.
    publishChartVitals({ ...SCOPE, patientId: 'other' }, [row('x', 1)]);
    expect(getChartVitalsRead(JSON.stringify(['other', 'fresh-402', 9402]))).toEqual({ status: 'loading' });
  });
});
