import { describe, expect, it, vi } from 'vitest';
import {
  AdminPatientsError,
  createRequestSequencer,
  fetchAdminPatients,
  formatRoomLabels,
  sharingBadge,
} from './adminPatients';

const row = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  first_name: 'Synthetic',
  last_name: 'Chart',
  mrn: 'SYN-1',
  date_of_birth: '1990-01-01',
  gender: 'Other',
  allergies: [],
  school_id: 'school-a',
  access: 'owned',
  editable: true,
  default_all_schools: false,
  room_labels: [],
  ...over,
});

describe('formatRoomLabels', () => {
  it('keeps L&D stage rooms sharing one chart together', () => {
    expect(formatRoomLabels(['L&D 04 C', 'L&D 04 A', 'L&D 04 B'])).toEqual(['L&D 04 A/B/C']);
  });

  it('groups each stage family separately and sorts numerically', () => {
    expect(formatRoomLabels(['L&D 05 B', '101', 'L&D 04 A', 'ED 20', 'L&D 05 A', '20'])).toEqual([
      '20',
      '101',
      'ED 20',
      'L&D 04 A',
      'L&D 05 A/B',
    ]);
  });

  it('dedupes and trims labels and ignores blanks', () => {
    expect(formatRoomLabels([' 201 ', '201', '', 'L&D 06'])).toEqual(['201', 'L&D 06']);
  });
});

describe('sharingBadge / read-only flags', () => {
  it('labels shared rows from all-school rooms as Default · All schools', () => {
    expect(sharingBadge({ access: 'shared', default_all_schools: true })).toBe('Default · All schools');
  });
  it('labels rows shared only via listed-school rooms as a shared room', () => {
    expect(sharingBadge({ access: 'shared', default_all_schools: false })).toBe('Shared room');
  });
  it('never badges owned or legacy rows', () => {
    expect(sharingBadge({ access: 'owned', default_all_schools: true })).toBeNull();
    expect(sharingBadge({ access: 'all', default_all_schools: true })).toBeNull();
  });
});

describe('fetchAdminPatients', () => {
  it('sends only the requested school id to the server RPC', async () => {
    const rpc = vi.fn(async () => ({ data: [row()], error: null }));
    await fetchAdminPatients('school-a', { rpc });
    expect(rpc).toHaveBeenCalledWith('admin_list_school_patients', { p_school_id: 'school-a' });
    await fetchAdminPatients(null, { rpc });
    expect(rpc).toHaveBeenLastCalledWith('admin_list_school_patients', { p_school_id: null });
  });

  it('fails closed: shared rows are read-only even if the payload claims editable', async () => {
    const rpc = async () => ({ data: [row({ access: 'shared', editable: true }), row({ id: 'p2', access: 'bogus' })], error: null });
    const rows = await fetchAdminPatients('school-a', { rpc });
    expect(rows.map((r) => [r.access, r.editable])).toEqual([
      ['shared', false],
      ['shared', false],
    ]);
  });

  it('keeps owned rows editable only when the server says so', async () => {
    const rpc = async () => ({ data: [row(), row({ id: 'p2', editable: false })], error: null });
    const rows = await fetchAdminPatients('school-a', { rpc });
    expect(rows.map((r) => r.editable)).toEqual([true, false]);
  });

  it('surfaces a server refusal (school admin asking for another school) as an error', async () => {
    const rpc = async () => ({ data: null, error: { message: 'ADMIN_PATIENTS_SCHOOL_FORBIDDEN', code: '42501' } });
    await expect(fetchAdminPatients('school-b', { rpc })).rejects.toMatchObject({
      name: 'AdminPatientsError',
      code: '42501',
    });
  });

  it('rejects a malformed response instead of showing partial rows', async () => {
    const rpc = async () => ({ data: { not: 'an array' }, error: null });
    await expect(fetchAdminPatients('school-a', { rpc })).rejects.toBeInstanceOf(AdminPatientsError);
  });
});

describe('createRequestSequencer', () => {
  it('only the latest request is current; invalidate drops in-flight requests', () => {
    const seq = createRequestSequencer();
    const first = seq.next();
    const second = seq.next();
    expect(seq.isCurrent(first)).toBe(false);
    expect(seq.isCurrent(second)).toBe(true);
    seq.invalidate();
    expect(seq.isCurrent(second)).toBe(false);
  });
});
