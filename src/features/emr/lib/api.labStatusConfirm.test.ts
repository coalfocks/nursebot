import { beforeEach, describe, expect, it, vi } from 'vitest';

// PR 95 lab retry: an UPDATE that matches zero rows (wrong id, row hidden by RLS) returns no error, so success must
// be claimed only when exactly this order's row comes back with the requested status.
const mocks = vi.hoisted(() => ({ from: vi.fn(), update: vi.fn(), eq: vi.fn(), select: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: mocks.from } }));
import { emrApi } from './api';

const reply = (value: unknown) => {
  mocks.select.mockResolvedValue(value);
  mocks.eq.mockReturnValue({ select: mocks.select });
  mocks.update.mockReturnValue({ eq: mocks.eq });
  mocks.from.mockReturnValue({ update: mocks.update });
};
beforeEach(() => { vi.resetAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });

describe('emrApi.updateLabGenerationState confirms the saved row', () => {
  it('true only when exactly this order comes back with the requested status', async () => {
    reply({ data: [{ id: 'order-1', lab_generation_status: 'completed' }], error: null });
    await expect(emrApi.updateLabGenerationState('order-1', { labGenerationStatus: 'completed' })).resolves.toBe(true);
    expect(mocks.from).toHaveBeenCalledWith('medical_orders');
    expect(mocks.eq).toHaveBeenCalledWith('id', 'order-1');
    expect(mocks.select).toHaveBeenCalledWith('id, lab_generation_status');
  });
  it.each([
    ['zero rows matched', { data: [], error: null }],
    ['null data', { data: null, error: null }],
    ['a different order id back', { data: [{ id: 'order-2', lab_generation_status: 'completed' }], error: null }],
    ['a different status saved', { data: [{ id: 'order-1', lab_generation_status: 'generating' }], error: null }],
    ['more than one row', { data: [{ id: 'order-1', lab_generation_status: 'completed' }, { id: 'order-1', lab_generation_status: 'completed' }], error: null }],
    ['an API error', { data: null, error: { message: 'boom' } }],
  ])('false when %s', async (_label, value) => {
    reply(value);
    await expect(emrApi.updateLabGenerationState('order-1', { labGenerationStatus: 'completed' })).resolves.toBe(false);
  });
});
