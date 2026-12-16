import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: db }));
import { emrApi } from './api';

beforeEach(() => vi.resetAllMocks());

function reply(data: unknown, count: number | null) {
  const builder = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(),
    or: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(),
    then: (resolve: (result: unknown) => void) => resolve({ data, count, error: null }),
  };
  db.from.mockReturnValue(builder);
  return builder;
}

describe('MAR database receipts', () => {
  it('accepts a confirmed empty response from the exact attempt', async () => {
    const builder = reply([], 0);
    const fail = vi.fn();
    expect(await emrApi.listMarEvents('p', 'attempt', null, 'v1', fail)).toEqual([]);
    expect(fail).not.toHaveBeenCalled();
    expect(builder.eq).toHaveBeenCalledWith('assignment_id', 'attempt');
    expect(builder.select).toHaveBeenCalledWith('*', { count: 'exact' });
  });

  it.each([[null, null], [[], 2], [[], null]] as const)('flags a short or unconfirmed response (%#)', async (data, count) => {
    reply(data, count);
    const fail = vi.fn();
    await emrApi.listMarEvents('p', 'attempt', null, 'v1', fail);
    expect(fail).toHaveBeenCalledOnce();
  });

  it('keeps a failed revision lookup distinct from a new blank record', async () => {
    db.rpc.mockResolvedValue({ error: { message: 'offline' }, data: null });
    await expect(emrApi.getMarHistoryRevision('p', 24, null)).rejects.toThrow(/revision/i);
    db.rpc.mockResolvedValue({ error: null, data: 0 });
    await expect(emrApi.getMarHistoryRevision('p', 24, null)).resolves.toBe(0);
  });
});
