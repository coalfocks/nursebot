import { beforeEach, describe, expect, it, vi } from 'vitest';

// PR 95: with an error callback, listOrders reports an UNAVAILABLE list (query error, null/non-array data, failed room
// continuity read) instead of passing a silent [] off as "no orders". Without a callback the old lenient behavior stays.
const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: mocks.from } }));
import { emrApi } from './api';

type Reply = { data: unknown; error: unknown };
const setup = (orders: Reply, room: Reply = { data: { continues_from: null }, error: null }) => {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'rooms') return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve(room) }) }) };
    return { select: () => ({ eq: () => ({ is: () => ({ order: () => Promise.resolve(orders) }) }) }) };
  });
};
beforeEach(() => { vi.resetAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });

describe('emrApi.listOrders availability', () => {
  it('a confirmed empty list does not call onError', async () => {
    setup({ data: [], error: null });
    const onError = vi.fn();
    await expect(emrApi.listOrders('p1', 'a1', 201, onError)).resolves.toEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });
  it.each([
    ['query error', { data: null, error: { message: 'boom' } }],
    ['null data without error', { data: null, error: null }],
    ['non-array data', { data: {}, error: null }],
  ])('%s is reported through onError', async (_l, reply) => {
    setup(reply);
    const onError = vi.fn();
    await expect(emrApi.listOrders('p1', 'a1', 201, onError)).resolves.toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
  it('a failed room-continuity read is reported (earlier stages could be missing), not silently partial', async () => {
    setup({ data: [], error: null }, { data: null, error: { message: 'rooms down' } });
    const onError = vi.fn();
    await expect(emrApi.listOrders('p1', 'a1', 201, onError)).resolves.toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
  });
  it('without onError the historical lenient behavior is unchanged (other callers)', async () => {
    setup({ data: null, error: null });
    await expect(emrApi.listOrders('p1', 'a1', 201)).resolves.toEqual([]);
    setup({ data: [], error: null }, { data: null, error: { message: 'rooms down' } });
    await expect(emrApi.listOrders('p1', 'a1', 201)).resolves.toEqual([]);
  });
});
