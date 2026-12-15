import { describe, expect, it } from 'vitest';
import {
  checkClassAssignment,
  classAssignmentRoomIneligibility,
  filterClassAssignableRooms,
  isQaSchoolName,
  isReservedOrQaRoom,
  loadClassAssignableRoomIds,
  type ClassAssignmentRoom,
} from './classAssignmentEligibility';

// Synthetic only. Parity with the server rule (migration 20261215010000; reason codes are the same strings).
const A = 'syn-a', B = 'syn-b', C = 'syn-content', F = 'syn-restricted', QA = 'syn-qa';
const names: Record<string, string> = { [A]: 'Synthetic Academy A', [B]: 'Synthetic Academy B', [C]: 'Synthetic Content Library', [F]: 'Synthetic Restricted Partner', [QA]: 'Synthetic QA Campus (Synthetic)' };
const schoolName = (id: string) => names[id];
let id = 1;
const room = (room_number: string, school_id: string, available_school_ids: string[] | null, extra: Partial<ClassAssignmentRoom> = {}): ClassAssignmentRoom =>
  ({ id: room_number === '00' ? 113 : id++, room_number, school_id, available_school_ids, is_active: true, patient_id: `chart-${room_number}`, ...extra });

const fixture = [
  room('204', C, []), room('L&D 04 A', C, [], { patient_id: 'staged' }), room('L&D 04 B', C, [], { patient_id: 'staged' }),
  room('101', C, []), room('00', C, []), room(' 0101 ', C, []), room('QA-LIB-1', C, []), room('qa lower', C, []), room('Q-101', QA, []),
  room('ARCH-1', C, [], { is_active: false }), room('EMPTY-1', C, [], { patient_id: null }), room('R-PRIM', F, null),
  room('R-LIST', F, [F, A]), room('B-PRIV', B, [B]), room('A-LOCAL-1', A, null), room('NULL-ACTIVE', C, [], { is_active: null }),
];
const reason = (n: string, schoolId: string | null) =>
  classAssignmentRoomIneligibility(fixture.find((r) => r.room_number === n)!, { schoolId, schoolName });

describe('class assignment eligibility: client mirror of the server rule', () => {
  it.each([
    ['00', 'ROOM_RESERVED_OR_QA'], [' 0101 ', 'ROOM_RESERVED_OR_QA'], ['QA-LIB-1', 'ROOM_RESERVED_OR_QA'], ['qa lower', 'ROOM_RESERVED_OR_QA'],
    ['Q-101', 'ROOM_RESERVED_OR_QA'], ['101', 'ROOM_LIBRARY_ONLY'], ['ARCH-1', 'ROOM_ARCHIVED'], ['EMPTY-1', 'ROOM_NO_CHART'],
    ['R-PRIM', 'ROOM_NOT_VISIBLE'], ['B-PRIV', 'ROOM_NOT_VISIBLE'],
    ['204', null], ['L&D 04 A', null], ['L&D 04 B', null], ['R-LIST', null], ['A-LOCAL-1', null], ['NULL-ACTIVE', null],
  ])('school A: %s -> %s', (n, expected) => {
    expect(reason(n, A)).toBe(expected);
  });

  it('Room 00 by id even when renamed', () => {
    expect(isReservedOrQaRoom({ id: 113, room_number: 'Renamed' })).toBe(true);
  });

  it('visibility is skipped only for Super Admin "all schools" (school null)', () => {
    expect(reason('R-PRIM', null)).toBeNull();
    expect(reason('B-PRIV', null)).toBeNull();
    expect(reason('B-PRIV', B)).toBeNull();
    expect(reason('101', null)).toBe('ROOM_LIBRARY_ONLY');
  });

  it('QA school naming matches the SQL regex (word "qa" only)', () => {
    expect(isQaSchoolName('Synthetic QA Campus (Synthetic)')).toBe(true);
    expect(isQaSchoolName('qa')).toBe(true);
    expect(isQaSchoolName('School-QA')).toBe(true);
    expect(isQaSchoolName('Aqua Nursing')).toBe(false);
    expect(isQaSchoolName('Qatar College')).toBe(false);
    expect(isQaSchoolName(null)).toBe(false);
  });

  it('filter = mirror AND server list; nothing while loading or unavailable', () => {
    const ids = new Set(fixture.map((r) => r.id));
    const all = filterClassAssignableRooms(fixture, { schoolId: A, schoolName, server: { status: 'loaded', ids } }).map((r) => r.room_number);
    expect(all.sort()).toEqual(['204', 'A-LOCAL-1', 'L&D 04 A', 'L&D 04 B', 'NULL-ACTIVE', 'R-LIST']);
    const only204 = new Set([fixture[0].id]);
    expect(filterClassAssignableRooms(fixture, { schoolId: A, schoolName, server: { status: 'loaded', ids: only204 } }).map((r) => r.room_number)).toEqual(['204']);
    expect(filterClassAssignableRooms(fixture, { schoolId: A, schoolName, server: { status: 'loading' } })).toEqual([]);
    expect(filterClassAssignableRooms(fixture, { schoolId: A, schoolName, server: { status: 'unavailable', message: 'x' } })).toEqual([]);
    expect(filterClassAssignableRooms(fixture, { schoolId: A, schoolName, server: { status: 'fallback' } })).toHaveLength(6);
  });

  it('loader: ids, missing function -> fallback, other errors -> unavailable', async () => {
    const client = (result: { data: unknown; error: { code?: string; message?: string } | null }) => ({ rpc: () => Promise.resolve(result) });
    expect(await loadClassAssignableRoomIds(client({ data: [{ room_id: 4 }, { room_id: '7' }], error: null }), A)).toEqual({ status: 'loaded', ids: new Set([4, 7]) });
    expect(await loadClassAssignableRoomIds(client({ data: null, error: { code: 'PGRST202' } }), A)).toEqual({ status: 'fallback' });
    expect(await loadClassAssignableRoomIds(client({ data: null, error: { code: '42883' } }), A)).toEqual({ status: 'fallback' });
    expect((await loadClassAssignableRoomIds(client({ data: null, error: { code: '42501', message: 'CLASS_ASSIGNMENT_SCHOOL_FORBIDDEN' } }), B)).status).toBe('unavailable');
    expect((await loadClassAssignableRoomIds(client({ data: null, error: null }), A)).status).toBe('unavailable');
    expect((await loadClassAssignableRoomIds({ rpc: () => Promise.reject(new Error('network')) }, A)).status).toBe('unavailable');
  });

  it('per-learner check: school admin own school; Super Admin learner school visibility', () => {
    const rlist = fixture.find((r) => r.room_number === 'R-LIST')!;
    expect(checkClassAssignment({ superAdmin: false, adminSchoolId: A, studentSchoolId: A, room: rlist })).toBeNull();
    expect(checkClassAssignment({ superAdmin: false, adminSchoolId: A, studentSchoolId: B, room: rlist })).toBe('ASSIGNMENT_CROSS_SCHOOL');
    expect(checkClassAssignment({ superAdmin: true, adminSchoolId: null, studentSchoolId: A, room: rlist })).toBeNull();
    expect(checkClassAssignment({ superAdmin: true, adminSchoolId: null, studentSchoolId: B, room: rlist })).toBe('ROOM_NOT_VISIBLE_TO_SCHOOL');
    expect(checkClassAssignment({ superAdmin: true, adminSchoolId: null, studentSchoolId: null, room: rlist })).toBe('LEARNER_SCHOOL_REQUIRED');
  });
});
