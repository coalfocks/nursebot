import { beforeEach, describe, expect, it, vi } from 'vitest';

// The confirm-after-save contract, unit level: what counts as "confirmed", and what the write boundary reports.
const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from, rpc } }));

import { emrApi, toFlowsheetWriteResult } from './api';
import { checkPendingVitalWrite, createPendingVitalWrite, recheckVitalWrite, saveVitalWithConfirmation, type PendingVitalWrite, type VitalSaveDeps } from './vitalSaveConfirmation';
import type { FlowsheetObservation } from './vitalFlowsheet';

const original: FlowsheetObservation = {
  id: 'v1', patientId: 'p', roomId: 7, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z', heartRate: 112, pain: 5, version: 1, previous: [], corrected: false,
};
const pendingCorrect = (values: Record<string, number | string | null> = { pain: 0 }): PendingVitalWrite => ({
  ...createPendingVitalWrite({ chartKey: 'k', patientId: 'p', roomId: 7, intent: { kind: 'correct', vitalId: 'v1', baseVersion: 1, collectedAt: original.timestamp, values } }),
  returnedId: 'v2',
  returnedVersion: 2,
});
const head = (pending: PendingVitalWrite, extra: Partial<FlowsheetObservation> = {}): FlowsheetObservation => ({
  ...original, id: 'v2', pain: 0, version: 2, correctsVitalId: 'v1', clientRequestId: pending.requestId, previous: [original], corrected: true,
  timestamp: '2026-12-12T08:00:00+00:00', ...extra,
});

describe('checkPendingVitalWrite', () => {
  it('confirms only the returned id + version + request key + exact values, as the current head', () => {
    const p = pendingCorrect();
    expect(checkPendingVitalWrite(p, [head(p)], { requireResponseIdentity: true }).status).toBe('confirmed');
  });
  it('previous rows only (write not visible): unconfirmed, not recorded', () => {
    const p = pendingCorrect();
    expect(checkPendingVitalWrite(p, [original], { requireResponseIdentity: true })).toEqual({ status: 'unconfirmed', reason: expect.any(String), notRecorded: true });
  });
  it.each([
    ['other version', { version: 3 }],
    ['other value (0 stored as null)', { pain: undefined }],
    ['other value', { pain: 1 }],
    ['other request key', { clientRequestId: 'someone-else' }],
    ['other collection time', { timestamp: '2026-12-12T08:00:01Z' }],
    ['other target', { correctsVitalId: 'v0' }],
    ['other room', { roomId: 8 }],
  ])('%s: unconfirmed', (_name, extra) => {
    const p = pendingCorrect();
    const check = checkPendingVitalWrite(p, [head(p, extra as Partial<FlowsheetObservation>)], { requireResponseIdentity: true });
    expect(check.status).toBe('unconfirmed');
  });
  it('a correction that is no longer the head is not confirmed', () => {
    const p = pendingCorrect();
    const newer: FlowsheetObservation = { ...head(p), id: 'v3', version: 3, clientRequestId: 'other', correctsVitalId: 'v2', previous: [head(p), original] };
    expect(checkPendingVitalWrite(p, [newer], { requireResponseIdentity: true }).status).toBe('unconfirmed');
  });
  it('initial save without id or version is never confirmed; a recheck confirms by the request key', () => {
    const p = { ...pendingCorrect(), returnedId: null, returnedVersion: null };
    expect(checkPendingVitalWrite(p, [head(p)], { requireResponseIdentity: true }).status).toBe('unconfirmed');
    expect(checkPendingVitalWrite(p, [head(p)], { requireResponseIdentity: false }).status).toBe('confirmed');
  });
  it('zero O2 flow and a cleared device are compared exactly', () => {
    const p = pendingCorrect({ oxygen_flow_lpm: 0, oxygen_device: null });
    expect(checkPendingVitalWrite(p, [head(p, { oxygenFlowLpm: 0, oxygenDevice: undefined })], { requireResponseIdentity: true }).status).toBe('confirmed');
    expect(checkPendingVitalWrite(p, [head(p, { oxygenFlowLpm: undefined })], { requireResponseIdentity: true }).status).toBe('unconfirmed');
  });
});

describe('response identity must match the fresh read', () => {
  it('a returned version that differs from the stored row is unconfirmed even when the expected version is stored', () => {
    const p = { ...pendingCorrect(), returnedVersion: 3 };
    expect(checkPendingVitalWrite(p, [head(p)], { requireResponseIdentity: true }).status).toBe('unconfirmed');
  });
  it('a returned id that names a different row than the request key is unconfirmed', () => {
    const p = { ...pendingCorrect(), returnedId: 'v9' };
    const other = { ...original, id: 'v9', clientRequestId: 'someone-else' };
    expect(checkPendingVitalWrite(p, [head(p), other], { requireResponseIdentity: true }).status).toBe('unconfirmed');
  });
  it('returned id A, but the only fresh row is B with the same key, version, time and values: unconfirmed (no fallback to the key)', () => {
    const p = { ...pendingCorrect(), returnedId: 'vA' };
    const b = head(p, { id: 'vB' });
    for (const requireResponseIdentity of [true, false]) {
      const check = checkPendingVitalWrite(p, [b], { requireResponseIdentity });
      expect(check).toEqual({ status: 'unconfirmed', reason: expect.stringMatching(/returned id/), notRecorded: false });
    }
  });
  it('returned id A on an add, only fresh row B with the same key: unconfirmed', () => {
    const base = createPendingVitalWrite({ chartKey: 'k', patientId: 'p', roomId: 7, intent: { kind: 'add', collectedAt: original.timestamp, values: { pain: 0 } } });
    const p = { ...base, returnedId: 'vA', returnedVersion: 1 };
    const b: FlowsheetObservation = { ...original, id: 'vB', pain: 0, version: 1, clientRequestId: p.requestId };
    expect(checkPendingVitalWrite(p, [b], { requireResponseIdentity: true }).status).toBe('unconfirmed');
    expect(checkPendingVitalWrite({ ...p, returnedId: 'vB' }, [b], { requireResponseIdentity: true }).status).toBe('confirmed');
  });
  it('lost response (no id received): Recheck confirms fresh row B by the request key', async () => {
    const p = { ...pendingCorrect(), returnedId: null, returnedVersion: null };
    const b = head(p, { id: 'vB' });
    expect(checkPendingVitalWrite(p, [b], { requireResponseIdentity: false })).toMatchObject({ status: 'confirmed', row: { id: 'vB' } });
    const read = vi.fn().mockResolvedValue([b]);
    expect(await recheckVitalWrite(p, { read, isCurrent: () => true })).toMatchObject({ status: 'confirmed', row: { id: 'vB' } });
  });
  it('a success response without id/version never confirms and never reads', async () => {
    const p = { ...pendingCorrect(), returnedId: null, returnedVersion: null };
    const read = vi.fn().mockResolvedValue([head(p)]);
    const write = vi.fn().mockResolvedValue({ ok: true, vital: head(p), rowId: null, rowVersion: null });
    const outcome = await saveVitalWithConfirmation(p, { write, read, isCurrent: () => true });
    expect(outcome).toMatchObject({ status: 'unconfirmed', reason: expect.stringMatching(/did not include/) });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('saveVitalWithConfirmation / recheckVitalWrite', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- loose mocks: tests feed malformed/never-resolving results on purpose
  const deps = (write: (...args: any[]) => any, read: (...args: any[]) => any): VitalSaveDeps => ({ write, read, isCurrent: () => true });
  it('lost response (throw) and unknown failure (no SQLSTATE) are unconfirmed; a SQLSTATE refusal is rejected', async () => {
    const p = pendingCorrect();
    const read = vi.fn();
    expect((await saveVitalWithConfirmation(p, deps(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')), read))).status).toBe('unconfirmed');
    expect((await saveVitalWithConfirmation(p, deps(vi.fn().mockResolvedValue({ ok: false, kind: 'error', message: 'gateway' }), read))).status).toBe('unconfirmed');
    expect((await saveVitalWithConfirmation(p, deps(vi.fn().mockResolvedValue({ ok: false, kind: 'conflict', message: 'c' }), read))).status).toBe('rejected');
    expect(read).not.toHaveBeenCalled();
  });
  it('a write that never answers times out as unconfirmed', async () => {
    const outcome = await saveVitalWithConfirmation(pendingCorrect(), { ...deps(vi.fn(() => new Promise(() => undefined)), vi.fn()), timeoutMs: 5 });
    expect(outcome).toMatchObject({ status: 'unconfirmed', reason: expect.stringMatching(/timed out/) });
  });
  it('recheck never writes; a chart switch makes every outcome stale', async () => {
    const p = pendingCorrect();
    const read = vi.fn().mockResolvedValue([head(p)]);
    expect((await recheckVitalWrite(p, { read, isCurrent: () => true })).status).toBe('confirmed');
    let current = true;
    const write = vi.fn(async () => {
      current = false;
      return { ok: true as const, vital: head(p), rowId: 'v2', rowVersion: 2 };
    });
    expect(await saveVitalWithConfirmation(p, { write, read, isCurrent: () => current })).toEqual({ status: 'stale' });
  });
});

describe('write boundary (api)', () => {
  const thenable = (result: unknown) => ({ abortSignal: () => thenable(result), then: (r: (v: unknown) => unknown) => Promise.resolve(result).then(r) });
  beforeEach(() => vi.resetAllMocks());
  it('sends the request key to both RPCs', async () => {
    rpc.mockReturnValue(thenable({ data: { id: 'v2', version: 2 }, error: null }));
    await emrApi.correctFlowsheetVital({ vitalId: 'v1', patientId: 'p', roomId: 7, baseVersion: 1, values: { pain: 0 }, clientRequestId: 'key-1' });
    expect(rpc).toHaveBeenLastCalledWith('emr_vitals_flowsheet_correct', expect.objectContaining({ p_client_request_id: 'key-1' }));
    await emrApi.addFlowsheetObservation({ roomId: 7, patientId: 'p', collectedAt: original.timestamp, values: { pain: 0 }, clientRequestId: 'key-2' });
    expect(rpc).toHaveBeenLastCalledWith('emr_vitals_flowsheet_add', expect.objectContaining({ p_client_request_id: 'key-2' }));
  });
  it('reports the id/version exactly as received (missing = null), and classifies errors', () => {
    expect(toFlowsheetWriteResult({ id: 'v2', version: 2 }, null)).toMatchObject({ ok: true, rowId: 'v2', rowVersion: 2 });
    expect(toFlowsheetWriteResult({ id: 'v2' }, null)).toMatchObject({ ok: true, rowId: 'v2', rowVersion: null });
    expect(toFlowsheetWriteResult({ version: 2 }, null)).toMatchObject({ ok: true, rowId: null, rowVersion: 2 });
    expect(toFlowsheetWriteResult(null, null)).toMatchObject({ ok: false, kind: 'error' });
    expect(toFlowsheetWriteResult(null, { message: 'TypeError: Failed to fetch', code: '' })).toMatchObject({ ok: false, kind: 'error' });
    expect(toFlowsheetWriteResult(null, { message: 'x', code: 'PT409' })).toMatchObject({ ok: false, kind: 'conflict' });
    expect(toFlowsheetWriteResult(null, { message: 'idempotency_key_reused', code: '22023' })).toMatchObject({ ok: false, kind: 'invalid' });
    expect(toFlowsheetWriteResult(null, { message: 'vital_not_found', code: 'P0002' })).toMatchObject({ ok: false, kind: 'rejected' });
  });
});
