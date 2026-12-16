import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, inCalls } = vi.hoisted(() => ({ rpc: vi.fn(), inCalls: [] as string[][] }));

vi.mock('../../../lib/supabase', () => {
  const from = (table: string) => {
    const state: { ids: string[] } = { ids: [] };
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.in = (_col: string, ids: string[]) => {
      state.ids = ids;
      inCalls.push(ids);
      return chain;
    };
    chain.is = async () => ({
      data:
        table === 'patients'
          ? state.ids.filter((id) => id !== 'unreadable').map((id) => ({ id, first_name: 'S', last_name: id, mrn: id, room_id: null, room: null }))
          : [],
      error: null,
    });
    return chain;
  };
  return { supabase: { from, rpc } };
});

import { emrApi } from './api';
import { emrDirectoryScope, emrDirectoryScopeKey, isRoomLinkInDirectory, type EmrRoomScope } from './emrChartScope';

beforeEach(() => {
  rpc.mockReset();
  inCalls.length = 0;
});

describe('emrDirectoryScope', () => {
  it('school admin is always their own school; Super Admin follows the picker; learners use assignment scope', () => {
    expect(emrDirectoryScope({ id: 'a', role: 'school_admin', school_id: 'A' } as never, 'B')).toEqual({ kind: 'school', schoolId: 'A' });
    expect(emrDirectoryScope({ id: 'a', role: 'school_admin', school_id: null } as never, null)).toEqual({ kind: 'none' });
    expect(emrDirectoryScope({ id: 's', role: 'super_admin', school_id: null } as never, null)).toEqual({ kind: 'all' });
    expect(emrDirectoryScope({ id: 's', role: 'super_admin', school_id: null } as never, 'B')).toEqual({ kind: 'school', schoolId: 'B' });
    expect(emrDirectoryScope({ id: 'l', role: 'student', school_id: 'A' } as never, null)).toEqual({ kind: 'learner' });
    expect(emrDirectoryScope({ id: 't', role: 'test_user', school_id: 'A' } as never, null)).toEqual({ kind: 'learner' });
  });

  it('scope key changes with the signed-in user and the school', () => {
    const a = emrDirectoryScopeKey('u1', { kind: 'school', schoolId: 'A' });
    expect(a).not.toBe(emrDirectoryScopeKey('u2', { kind: 'school', schoolId: 'A' }));
    expect(a).not.toBe(emrDirectoryScopeKey('u1', { kind: 'school', schoolId: 'B' }));
    expect(a).not.toBe(emrDirectoryScopeKey('u1', { kind: 'all' }));
  });
});

describe('isRoomLinkInDirectory (same rule as the RPC eligible linking rooms)', () => {
  const room = (over: Partial<EmrRoomScope>): EmrRoomScope => ({
    id: 5, room_number: '205', patient_id: 'p1', school_id: 'A', available_school_ids: null, is_active: true, school_name: 'School A', ...over,
  });
  const ids = new Set(['p1']);
  it.each([
    ['own school room', room({}), true],
    ['shared with all schools', room({ school_id: 'B', available_school_ids: [] }), true],
    ['shared with A', room({ school_id: 'B', available_school_ids: ['A'] }), true],
    ['other school private', room({ school_id: 'B' }), false],
    ['archived', room({ is_active: false }), false],
    ['QA room number', room({ room_number: 'QA-1' }), false],
    ['Room 00', room({ room_number: '00' }), false],
    ['QA-named school', room({ school_id: 'B', available_school_ids: [], school_name: 'QA Test School' }), false],
    ['chart not in directory', room({ patient_id: 'p2' }), false],
    ['no chart', room({ patient_id: null }), false],
  ])('%s -> %s', (_label, r, expected) => {
    expect(isRoomLinkInDirectory(r, 'A', ids)).toBe(expected);
  });
  it('missing room is never in scope', () => expect(isRoomLinkInDirectory(null, 'A', ids)).toBe(false));
});

describe('emrApi.listPatientDirectory', () => {
  it('uses the Admin > Patients RPC for the school, reads only those ids (chunked), keeps directory order', async () => {
    const rows = Array.from({ length: 150 }, (_, i) => ({ id: `p${String(149 - i).padStart(3, '0')}`, access: 'owned' }));
    rpc.mockResolvedValue({ data: [...rows, { id: 'unreadable', access: 'shared' }], error: null });
    const out = await emrApi.listPatientDirectory('A');
    expect(rpc).toHaveBeenCalledWith('admin_list_school_patients', { p_school_id: 'A' }, { count: 'exact' });
    expect(inCalls.map((c) => c.length)).toEqual([100, 51]);
    expect(out.map((p) => p.id)).toEqual(rows.map((r) => r.id));
  });

  it('throws on RPC failure (callers fail closed)', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'Could not find the function', code: 'PGRST202' } });
    await expect(emrApi.listPatientDirectory('A')).rejects.toThrow('Could not find the function');
    expect(inCalls).toEqual([]);
  });

  it('empty directory reads no charts', async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    await expect(emrApi.listPatientDirectory('A')).resolves.toEqual([]);
    expect(inCalls).toEqual([]);
  });
});
