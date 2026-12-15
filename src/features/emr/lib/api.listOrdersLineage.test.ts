import { beforeEach, describe, expect, it, vi } from 'vitest';

// PR 95: the stage sequence of a room (C -> B -> A). When it cannot be walked to its end (a stage row missing, a loop, an
// unreadable row) the earlier stages' orders would be silently absent: listOrders still returns the list but reports the
// history as INCOMPLETE through onIncomplete. A complete A/B/C sequence carries all three stages over, unflagged.
const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: mocks.from } }));
import { emrApi } from './api';

type RoomRow = { continues_from: number | null } | null | 'ERROR';
const orderRow = (id: string, roomId: number, name: string) => ({
  id, patient_id: 'p1', category: 'Medication', order_name: name, status: 'Active', override_scope: 'room', room_id: roomId, assignment_id: null,
  priority: 'Routine', ordered_by: 'Dr', order_time: '2026-12-15T00:00:00Z', record_version: 1, deleted_at: null,
});
const world = (rooms: Record<number, RoomRow>, orders: ReturnType<typeof orderRow>[]) => {
  mocks.from.mockImplementation((table: string) => {
    if (table === 'rooms') {
      return { select: () => ({ eq: (_c: string, id: number) => ({ maybeSingle: () => {
        const r = rooms[id];
        return Promise.resolve(r === 'ERROR' ? { data: null, error: { message: 'boom' } } : { data: r ?? null, error: null });
      } }) }) };
    }
    return { select: () => ({ eq: () => ({ is: () => ({ order: () => Promise.resolve({ data: orders, error: null }) }) }) }) };
  });
};
const ORDERS = [orderRow('oa', 1, 'Med A'), orderRow('ob', 2, 'Med B'), orderRow('oc', 3, 'Med C')];
beforeEach(() => { vi.resetAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });

describe('emrApi.listOrders stage sequence integrity', () => {
  it('a complete C -> B -> A sequence carries all three stages over and reports nothing', async () => {
    world({ 3: { continues_from: 2 }, 2: { continues_from: 1 }, 1: { continues_from: null } }, ORDERS);
    const onIncomplete = vi.fn();
    const list = await emrApi.listOrders('p1', undefined, 3, undefined, onIncomplete);
    expect(list.map((o) => o.orderName).sort()).toEqual(['Med A', 'Med B', 'Med C']);
    expect(onIncomplete).not.toHaveBeenCalled();
  });
  it('C pointing to a MISSING B: B and C are listed, A cannot be, and the history is flagged incomplete', async () => {
    world({ 3: { continues_from: 2 } /* room 2 does not exist */ }, ORDERS);
    const onIncomplete = vi.fn();
    const list = await emrApi.listOrders('p1', undefined, 3, undefined, onIncomplete);
    expect(list.map((o) => o.orderName).sort()).toEqual(['Med B', 'Med C']);
    expect(onIncomplete).toHaveBeenCalledWith(expect.stringMatching(/not found/i));
  });
  it('a B <-> C loop is flagged (A is omitted)', async () => {
    world({ 3: { continues_from: 2 }, 2: { continues_from: 3 } }, ORDERS);
    const onIncomplete = vi.fn();
    const list = await emrApi.listOrders('p1', undefined, 3, undefined, onIncomplete);
    expect(list.map((o) => o.orderName).sort()).toEqual(['Med B', 'Med C']);
    expect(onIncomplete).toHaveBeenCalledWith(expect.stringMatching(/loops back/i));
  });
  it('an unreadable stage row is flagged (lenient mode keeps the list)', async () => {
    world({ 3: { continues_from: 2 }, 2: 'ERROR' }, ORDERS);
    const onIncomplete = vi.fn();
    const list = await emrApi.listOrders('p1', undefined, 3, undefined, onIncomplete);
    expect(list.length).toBeGreaterThan(0);
    expect(onIncomplete).toHaveBeenCalledWith(expect.stringMatching(/could not be read/i));
  });
  it('with an error callback an unreadable stage row makes the whole list unavailable (not "incomplete")', async () => {
    world({ 3: { continues_from: 2 }, 2: 'ERROR' }, ORDERS);
    const onError = vi.fn();
    const onIncomplete = vi.fn();
    await expect(emrApi.listOrders('p1', undefined, 3, onError, onIncomplete)).resolves.toEqual([]);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onIncomplete).not.toHaveBeenCalled();
  });
  it('a single room with no earlier stage is complete; callers without onIncomplete are unaffected', async () => {
    world({ 3: { continues_from: null } }, ORDERS);
    const onIncomplete = vi.fn();
    await emrApi.listOrders('p1', undefined, 3, undefined, onIncomplete);
    expect(onIncomplete).not.toHaveBeenCalled();
    world({ 3: { continues_from: 2 } }, ORDERS);
    await expect(emrApi.listOrders('p1', undefined, 3)).resolves.toBeInstanceOf(Array);
  });
});
