import { describe, expect, it } from 'vitest';
import { checkSchoolAdminAssignment, isRoomVisibleToSchool } from './caseVisibility';
import { canEditCaseContent } from './roles';
import type { Profile } from './roles';

const A = 'syn-school-a';
const B = 'syn-school-b';

describe('isRoomVisibleToSchool (PR 93 scope rule)', () => {
  it('empty list = all schools', () => expect(isRoomVisibleToSchool({ school_id: 'c', available_school_ids: [] }, A)).toBe(true));
  it('null list = primary school only', () => {
    expect(isRoomVisibleToSchool({ school_id: B, available_school_ids: null }, A)).toBe(false);
    expect(isRoomVisibleToSchool({ school_id: A, available_school_ids: null }, A)).toBe(true);
  });
  it('otherwise primary + listed', () => {
    expect(isRoomVisibleToSchool({ school_id: 'c', available_school_ids: [B] }, A)).toBe(false);
    expect(isRoomVisibleToSchool({ school_id: 'c', available_school_ids: [A, B] }, A)).toBe(true);
    expect(isRoomVisibleToSchool({ school_id: 'c', available_school_ids: [B] }, 'c')).toBe(true);
  });
  it('no school = nothing', () => expect(isRoomVisibleToSchool({ school_id: A, available_school_ids: [] }, null)).toBe(false));
});

describe('checkSchoolAdminAssignment', () => {
  const shared = { school_id: 'c', available_school_ids: [] };
  it('allows own-school learner + visible case', () => expect(checkSchoolAdminAssignment({ adminSchoolId: A, studentSchoolId: A, room: shared })).toBeNull());
  it('refuses another school’s learner', () => expect(checkSchoolAdminAssignment({ adminSchoolId: A, studentSchoolId: B, room: shared })).toBe('ASSIGNMENT_CROSS_SCHOOL'));
  it('refuses a learner without a school', () => expect(checkSchoolAdminAssignment({ adminSchoolId: A, studentSchoolId: null, room: shared })).toBe('ASSIGNMENT_CROSS_SCHOOL'));
  it('refuses a case not visible to the school', () => expect(checkSchoolAdminAssignment({ adminSchoolId: A, studentSchoolId: A, room: { school_id: B, available_school_ids: null } })).toBe('ROOM_NOT_VISIBLE_TO_SCHOOL'));
  it('refuses an admin without a school', () => expect(checkSchoolAdminAssignment({ adminSchoolId: null, studentSchoolId: A, room: shared })).toBe('ADMIN_SCHOOL_REQUIRED'));
});

describe('canEditCaseContent', () => {
  it.each([
    ['super_admin', true],
    ['school_admin', false],
    ['student', false],
    ['test_user', false],
  ])('%s -> %s', (role, expected) => expect(canEditCaseContent({ id: 'x', role } as Profile)).toBe(expected));
  it('no profile -> false', () => expect(canEditCaseContent(null)).toBe(false));
});
