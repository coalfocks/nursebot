import { describe, expect, it } from 'vitest';
import { parseRerunRequest } from './request.ts';

const id = '8180e2ac-7560-41a4-94dc-65ad00dd110e';

describe('assessment rerun selection', () => {
  it.each([
    null, {}, [], { assignment_ids: [] }, { room_ids: [] }, { room_ids: null },
    { room_ids: [210, ''] }, { room_ids: ['01'] }, { room_ids: ['1e3'] },
    { room_ids: [0] }, { room_ids: [210.5] }, { room_ids: [Number.MAX_SAFE_INTEGER + 1] },
    { assignment_ids: [id, null] }, { assignment_ids: id }, { assignment_ids: [id, ''] },
    { assignment_ids: [id], room_ids: [210] }, { assignment_ids: [], rerun_all: true },
    { rerun_all: 'false' }, { rerun_all: false }, { rerun_all: true, room_id: 210 },
    { room_ids: [210], rerun_all: true }, { room_ids: [210], full_regrade: 'true' },
    { room_ids: [210], comments_only: 1 }, { rerun_all: true, comments_only: true, full_regrade: true },
  ])('rejects invalid or ambiguous request %#', input => {
    expect(parseRerunRequest(input)).toBeNull();
  });

  it('deduplicates selected assignment UUIDs and preserves saved scores by default', () => {
    expect(parseRerunRequest({ assignment_ids: [id.toUpperCase(), id], rerun_all: false })).toEqual({
      scope: { kind: 'assignments', ids: [id] }, comments_only: false, full_regrade: false,
    });
  });

  it('supports numeric and legacy decimal room IDs', () => {
    expect(parseRerunRequest({ room_ids: [210, '210', '211'], comments_only: true })).toEqual({
      scope: { kind: 'rooms', ids: [210, 211] }, comments_only: true, full_regrade: false,
    });
  });

  it('keeps explicit full regrade separate from selecting all completed assignments', () => {
    expect(parseRerunRequest({ rerun_all: true })).toEqual({
      scope: { kind: 'all' }, comments_only: false, full_regrade: false,
    });
    expect(parseRerunRequest({ assignment_ids: [id], full_regrade: true })).toEqual({
      scope: { kind: 'assignments', ids: [id] }, comments_only: false, full_regrade: true,
    });
  });
});
