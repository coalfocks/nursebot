import { beforeEach, describe, expect, it, vi } from 'vitest';

// PR 95 lab idempotency: reading the results of ONE order must distinguish "no results" from "could not read".
// A failed read (PostgREST error, non-2xx, network) used to come back as [] and the caller generated a second panel.
const mocks = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), is: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: mocks.from } }));
import { emrApi } from './api';
import { LabResultLookupError } from './labGenerationRecovery';

const reply = (value: unknown) => {
  mocks.is.mockResolvedValue(value);
  mocks.eq.mockReturnValue({ is: mocks.is });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.from.mockReturnValue({ select: mocks.select });
};

beforeEach(() => { vi.resetAllMocks(); });

describe('emrApi.listLabResultsForOrder', () => {
  it('reads exactly this order id (non-deleted rows) and maps them', async () => {
    reply({ data: [{ id: 'l1', patient_id: 'syn-p', test_name: 'Sodium', value: 139, source_order_id: 'order-1' }], error: null, status: 200 });
    const labs = await emrApi.listLabResultsForOrder('order-1');
    expect(mocks.from).toHaveBeenCalledWith('lab_results');
    expect(mocks.eq).toHaveBeenCalledWith('source_order_id', 'order-1');
    expect(mocks.is).toHaveBeenCalledWith('deleted_at', null);
    expect(labs).toHaveLength(1);
    expect(labs[0].sourceOrderId).toBe('order-1');
  });

  it('a confirmed empty read resolves to []', async () => {
    reply({ data: [], error: null, status: 200 });
    await expect(emrApi.listLabResultsForOrder('order-1')).resolves.toEqual([]);
  });

  it.each([
    ['PostgREST error', { data: null, error: { code: 'PGRST301', message: 'JWT expired' }, status: 401 }],
    ['server error (non-2xx)', { data: null, error: { code: '', message: 'Internal Server Error' }, status: 500 }],
    ['network failure', { data: null, error: { message: 'TypeError: Failed to fetch' }, status: 0 }],
    ['no data and no error', { data: null, error: null, status: 204 }],
  ])('%s is UNKNOWN: rejects with LabResultLookupError instead of resolving []', async (_label, value) => {
    reply(value);
    await expect(emrApi.listLabResultsForOrder('order-1')).rejects.toBeInstanceOf(LabResultLookupError);
  });

  it('a thrown client error (aborted request) also rejects as unknown', async () => {
    mocks.is.mockRejectedValue(new Error('AbortError'));
    mocks.eq.mockReturnValue({ is: mocks.is });
    mocks.select.mockReturnValue({ eq: mocks.eq });
    mocks.from.mockReturnValue({ select: mocks.select });
    await expect(emrApi.listLabResultsForOrder('order-1')).rejects.toBeInstanceOf(LabResultLookupError);
  });
});
