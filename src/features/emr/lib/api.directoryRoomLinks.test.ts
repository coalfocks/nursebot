import { beforeEach, describe, expect, it, vi } from 'vitest';

// PR 95: a chart linked only by rooms.patient_id (patients.room_id blank) must open with its authorized room label and
// standing orders. listPatientDirectory resolves the school's authorized ACTIVE room links: one link -> the exact room,
// several (L&D 04/05 A-C) -> explicit stage choices, never a guess. Synthetic data: 42 simulated schools x 60 cases.
const mocks = vi.hoisted(() => ({ fetchAdminPatients: vi.fn(), from: vi.fn() }));
vi.mock('../../../lib/adminPatients', () => ({ fetchAdminPatients: mocks.fetchAdminPatients }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: mocks.from } }));
import { emrApi } from './api';

type RoomRow = { id: number; room_number: string; patient_id: string | null; school_id: string | null; available_school_ids: string[] | null; is_active: boolean | null; school: { name: string } | null };
type PatientRow = Record<string, unknown>;

const patientRow = (id: string, n: number, over: Partial<PatientRow> = {}): PatientRow => ({
  id, first_name: 'Synth', last_name: `Case${String(n).padStart(2, '0')}`, mrn: `MRN-${id}`, date_of_birth: '2000-01-01', gender: 'Female',
  allergies: [], school_id: null, room_id: null, service: 'Synthetic Service', deleted_at: null, room: null, ...over,
});
const dirRow = (id: string, labels: string[]) => ({ id, room_labels: labels });

type World = { patients: PatientRow[]; rooms: RoomRow[]; directory: Array<{ id: string; room_labels: string[] }>; roomsError?: boolean; capped?: 'rooms' | 'patients' };
const install = (world: World) => {
  mocks.fetchAdminPatients.mockResolvedValue(world.directory);
  mocks.from.mockImplementation((table: string) => ({
    select: () => ({
      in: (_col: string, ids: string[]) => {
        if (table === 'patients') {
          return { is: () => Promise.resolve({ count: world.capped === 'patients' ? 999 : undefined, data: world.patients.filter((p) => ids.includes(String(p.id))), error: null }) };
        }
        if (world.roomsError) return Promise.resolve({ data: null, error: { message: 'rooms read failed' } });
        return Promise.resolve({ count: world.capped === 'rooms' ? 999 : undefined, data: world.rooms.filter((r) => r.patient_id && ids.includes(r.patient_id)), error: null });
      },
    }),
  }));
};
beforeEach(() => { vi.resetAllMocks(); vi.spyOn(console, 'error').mockImplementation(() => undefined); });

const room = (id: number, label: string, patientId: string | null, over: Partial<RoomRow> = {}): RoomRow => ({
  id, room_number: label, patient_id: patientId, school_id: null, available_school_ids: [], is_active: true, school: { name: 'Synthetic School' }, ...over,
});

// One school's 60 cases: 52 single-room teaching cases (incl. 201 and 205), L&D 04 A-C and 05 A-C (2 shared charts = 2 cases),
// plus 6 cases that must NOT resolve (archived room, QA room, reserved 0101, room of an unrelated school, label not named by the
// server list, no room link at all).
const buildSchool = (s: number): World & { schoolId: string } => {
  const schoolId = `sch-${s}`;
  const base = s * 1000;
  const patients: PatientRow[] = [];
  const rooms: RoomRow[] = [];
  const directory: World['directory'] = [];
  const add = (key: string, labels: string[], roomRows: RoomRow[], over: Partial<PatientRow> = {}) => {
    const id = `p-${s}-${key}`;
    patients.push(patientRow(id, patients.length, over));
    directory.push(dirRow(id, labels));
    for (const r of roomRows) rooms.push({ ...r, patient_id: id, school_id: r.school_id ?? schoolId });
  };
  add('201', ['201'], [room(base + 1, '201', null)]);
  add('205', ['205'], [room(base + 2, '205', null)]);
  for (let i = 0; i < 50; i += 1) add(`c${i}`, [`3${String(i).padStart(2, '0')}`], [room(base + 10 + i, `3${String(i).padStart(2, '0')}`, null)]);
  add('ld04', ['L&D 04 A', 'L&D 04 B', 'L&D 04 C'], ['A', 'B', 'C'].map((st, k) => room(base + 100 + k, `L&D 04 ${st}`, null)));
  add('ld05', ['L&D 05 A', 'L&D 05 B', 'L&D 05 C'], ['A', 'B', 'C'].map((st, k) => room(base + 110 + k, `L&D 05 ${st}`, null)));
  // must not resolve:
  add('archived', ['801'], [room(base + 200, '801', null, { is_active: false })]);
  add('qa', ['QA-1'], [room(base + 201, 'QA-1', null)]);
  add('reserved', ['0101'], [room(base + 202, '0101', null)]);
  add('other-school', ['803'], [room(base + 203, '803', null, { school_id: 'other', available_school_ids: ['another-school'] })]);
  add('not-in-server-labels', [], [room(base + 204, '804', null)]);
  add('no-link', [], []);
  return { schoolId, patients, rooms, directory };
};

describe('listPatientDirectory resolves authorized active room links (42 schools x 60 cases)', () => {
  it.each(Array.from({ length: 42 }, (_v, s) => [s]))('school %i', async (s) => {
    const world = buildSchool(s);
    expect(world.patients).toHaveLength(60);
    install(world);
    const list = await emrApi.listPatientDirectory(world.schoolId);
    expect(list).toHaveLength(60);
    const by = (key: string) => list.find((p) => p.id === `p-${s}-${key}`)!;
    // single link: exact room + label (201 and 205 included)
    expect(by('201')).toMatchObject({ roomId: s * 1000 + 1, room: '201' });
    expect(by('205')).toMatchObject({ roomId: s * 1000 + 2, room: '205' });
    expect(by('201').roomChoices).toBeUndefined();
    for (let i = 0; i < 50; i += 1) expect(by(`c${i}`).roomId).toBe(s * 1000 + 10 + i);
    // shared L&D charts: explicit stage choices A-C, no guess, combined searchable label
    for (const [key, ld, firstId] of [['ld04', 'L&D 04', 100], ['ld05', 'L&D 05', 110]] as const) {
      const p = by(key);
      expect(p.roomId ?? null).toBeNull();
      expect(p.roomChoices).toEqual(['A', 'B', 'C'].map((st, k) => ({ id: s * 1000 + firstId + k, label: `${ld} ${st}` })));
      expect(p.room).toBe(`${ld} A / ${ld} B / ${ld} C`);
    }
    // not authorized / not eligible: nothing resolved (service text stays as before)
    for (const key of ['archived', 'qa', 'reserved', 'other-school', 'not-in-server-labels', 'no-link']) {
      expect(by(key).roomId ?? null).toBeNull();
      expect(by(key).roomChoices).toBeUndefined();
      expect(by(key).room).toBe('Synthetic Service');
    }
  });

  it('ignores stale reverse links when the forward link is missing, inaccessible or unnamed', async () => {
    const world = buildSchool(4);
    world.rooms = world.rooms.filter((r) => r.id !== 4001);
    for (const p of world.patients) {
      Object.assign(p, { room_id: 4102, room: { id: 4102, room_number: 'L&D 04 C' } });
    }
    world.patients[0].service = null;
    install(world);
    const patients = await emrApi.listPatientDirectory(world.schoolId);
    const chart = (key: string) => patients.find((p) => p.id === 'p-4-' + key)!;
    for (const key of ['201', 'other-school', 'archived', 'no-link']) {
      expect(chart(key).roomId ?? null).toBeNull();
      expect(chart(key).room).not.toBe('L&D 04 C');
    }
    expect(chart('201').room).toBe('201');
    expect(chart('201').roomStagesUnverified).toMatch(/201 could not be found/);
    expect(chart('no-link').room).toBe('Synthetic Service');
    expect(chart('no-link').roomStagesUnverified).toBeUndefined();
    expect(chart('205')).toMatchObject({ roomId: 4002, room: '205' });
  });

  it.each(['rooms', 'patients'] as const)('refuses a truncated %s lookup', async (table) => {
    const world = buildSchool(4);
    install({ ...world, capped: table });
    await expect(emrApi.listPatientDirectory(world.schoolId)).rejects.toThrow(/reload the directory/i);
  });

  it('resolves in chunks for large directories', async () => {
    const patients: PatientRow[] = [];
    const rooms: RoomRow[] = [];
    const directory: World['directory'] = [];
    for (let i = 0; i < 250; i += 1) {
      patients.push(patientRow(`p-${i}`, i));
      directory.push(dirRow(`p-${i}`, [`R${i}`]));
      rooms.push(room(5000 + i, `R${i}`, `p-${i}`, { school_id: 'sch-0' }));
    }
    install({ patients, rooms, directory });
    const list = await emrApi.listPatientDirectory('sch-0');
    expect(list).toHaveLength(250);
    expect(list.every((p, i) => p.roomId === 5000 + i)).toBe(true);
  });

  it('a failed room-link lookup fails closed (directory unavailable), never "no room"', async () => {
    const world = buildSchool(0);
    install({ ...world, roomsError: true });
    await expect(emrApi.listPatientDirectory(world.schoolId)).rejects.toThrow(/room links|rooms read failed/i);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The FULL authorized stage set of a shared chart, whatever patients.room_id says; unverifiable sets pick no stage.
// ---------------------------------------------------------------------------------------------------------------------
describe('shared L&D charts: full stage set, never a default, unverified when it cannot be proven', () => {
  const stageWorld = (s: number, over: { pointRoomIdAtC?: boolean; drop?: string[]; duplicate?: string; archive?: string[] } = {}) => {
    const schoolId = `sch-${s}`;
    const base = s * 1000;
    const patients: PatientRow[] = [];
    const rooms: RoomRow[] = [];
    const directory: World['directory'] = [];
    const chart = (key: string, ld: string, first: number) => {
      const id = `p-${s}-${key}`;
      const labels = ['A', 'B', 'C'].map((st) => `${ld} ${st}`);
      const cId = base + first + 2;
      patients.push(patientRow(id, patients.length, over.pointRoomIdAtC ? { room_id: cId, room: { id: cId, room_number: `${ld} C` } } : {}));
      directory.push(dirRow(id, labels));
      labels.forEach((label, k) => {
        if (over.drop?.includes(label)) return;
        rooms.push(room(base + first + k, label, id, { school_id: schoolId, is_active: over.archive?.includes(label) ? false : true }));
      });
      if (over.duplicate && labels.includes(over.duplicate)) rooms.push(room(base + first + 50, over.duplicate, id, { school_id: schoolId }));
    };
    chart('ld04', 'L&D 04', 100);
    chart('ld05', 'L&D 05', 110);
    // another chart that must stay usable in the same directory
    const okId = `p-${s}-201`;
    patients.push(patientRow(okId, 9));
    directory.push(dirRow(okId, ['201']));
    rooms.push(room(base + 1, '201', okId, { school_id: schoolId }));
    return { schoolId, patients, rooms, directory };
  };
  const stageIds = (s: number, first: number) => ['A', 'B', 'C'].map((_st, k) => s * 1000 + first + k);

  it.each(Array.from({ length: 42 }, (_v, s) => [s]))('school %i: patients.room_id pointing at stage C still yields A/B/C with no default', async (s) => {
    const world = stageWorld(s, { pointRoomIdAtC: true });
    install(world);
    const list = await emrApi.listPatientDirectory(world.schoolId);
    for (const [key, ld, first] of [['ld04', 'L&D 04', 100], ['ld05', 'L&D 05', 110]] as const) {
      const p = list.find((x) => x.id === `p-${s}-${key}`)!;
      expect(p.roomId ?? null).toBeNull();
      expect(p.roomChoices).toEqual(['A', 'B', 'C'].map((st, k) => ({ id: stageIds(s, first)[k], label: `${ld} ${st}` })));
      expect(p.room).toBe(`${ld} A / ${ld} B / ${ld} C`);
      expect(p.roomStagesUnverified).toBeUndefined();
    }
    expect(list.find((x) => x.id === `p-${s}-201`)).toMatchObject({ roomId: s * 1000 + 1, room: '201' });
  });

  it.each([
    ['only stage C comes back', { drop: ['L&D 04 A', 'L&D 04 B'], pointRoomIdAtC: true }, /could not be found/i],
    ['stage B is missing', { drop: ['L&D 04 B'] }, /L&D 04 B could not be found/i],
    ['stage A is archived (not eligible)', { archive: ['L&D 04 A'] }, /L&D 04 A could not be found/i],
    ['two rooms share a stage label', { duplicate: 'L&D 04 B' }, /more than one room is labelled L&D 04 B/i],
  ])('%s: unverified, no stage chosen or offered, other charts still resolve', async (_label, over, reason) => {
    const world = stageWorld(3, over);
    install(world);
    const list = await emrApi.listPatientDirectory(world.schoolId);
    const p = list.find((x) => x.id === 'p-3-ld04')!;
    expect(p.roomId ?? null).toBeNull();
    expect(p.roomChoices).toBeUndefined();
    expect(p.roomStagesUnverified).toMatch(reason);
    expect(p.room).toBe('L&D 04 A / L&D 04 B / L&D 04 C');
    // the sibling shared chart is unaffected, and so is an ordinary chart
    expect(list.find((x) => x.id === 'p-3-ld05')!.roomChoices).toHaveLength(3);
    expect(list.find((x) => x.id === 'p-3-201')).toMatchObject({ roomId: 3001, room: '201' });
  });

  it('a single-label chart: the authorized link wins over a stale patients.room_id; a duplicate label is unverified', async () => {
    const world = stageWorld(4);
    world.patients[2] = patientRow('p-4-201', 9, { room_id: 7, room: { id: 7, room_number: '7' } });
    install(world);
    expect((await emrApi.listPatientDirectory(world.schoolId)).find((x) => x.id === 'p-4-201')).toMatchObject({ roomId: 4001, room: '201' });
    const dup = stageWorld(4);
    dup.rooms.push(room(4999, '201', 'p-4-201', { school_id: 'sch-4' }));
    install(dup);
    const p = (await emrApi.listPatientDirectory(dup.schoolId)).find((x) => x.id === 'p-4-201')!;
    expect(p.roomId ?? null).toBeNull();
    expect(p.roomStagesUnverified).toMatch(/more than one room is labelled 201/i);
  });
});

