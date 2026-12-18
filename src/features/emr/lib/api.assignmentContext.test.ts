import { beforeEach, describe, expect, it, vi } from 'vitest';

// PR 95: getMarAssignmentContext answers null both for "not this actor's assignment" and when a lookup FAILED. With
// options.onUnconfirmed a failed lookup is reported, so callers that gate actions on the answer can treat it as UNCONFIRMED.
const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: mocks.from } }));
import { emrApi } from './api';

type Reply = { data: unknown; error: unknown };
const world = (assignment: Reply, room: Reply) => {
  mocks.from.mockImplementation((table: string) => {
    const chain: Record<string, unknown> = {};
    chain.select = () => chain;
    chain.eq = () => chain;
    chain.maybeSingle = () => Promise.resolve(table === 'rooms' ? room : assignment);
    return chain;
  });
};
const row = { id: 'asg-1', room_id: 3102, student_id: 'u-1', school_id: 'school-1', status: 'in_progress', case_key_version: 'v1' };
const roomRow = { id: 3102, patient_id: 'pA', school_id: 'school-1' };
const call = (onUnconfirmed?: (r: string) => void) => emrApi.getMarAssignmentContext('asg-1', 'u-1', 'student', 'school-1', 3102, onUnconfirmed ? { onUnconfirmed } : undefined);
beforeEach(() => { vi.resetAllMocks(); });

describe('getMarAssignmentContext: failed lookups are reported as unconfirmed', () => {
  it('found: returns the scope, no unconfirmed report; works without options', async () => {
    world({ data: row, error: null }, { data: roomRow, error: null });
    const cb = vi.fn();
    await expect(call(cb)).resolves.toMatchObject({ assignmentId: 'asg-1', patientId: 'pA', roomId: 3102, schoolId: 'school-1', status: 'in_progress' });
    expect(cb).not.toHaveBeenCalled();
    await expect(call()).resolves.toMatchObject({ assignmentId: 'asg-1' });
  });
  it('assignment query ERROR -> null + unconfirmed', async () => {
    world({ data: null, error: { message: 'boom' } }, { data: roomRow, error: null });
    const cb = vi.fn();
    await expect(call(cb)).resolves.toBeNull();
    expect(cb).toHaveBeenCalledWith(expect.stringMatching(/assignment lookup failed/i));
  });
  it('assignment read fine but nothing matches -> null, NOT unconfirmed (confirmed: not this actor\'s)', async () => {
    world({ data: null, error: null }, { data: roomRow, error: null });
    const cb = vi.fn();
    await expect(call(cb)).resolves.toBeNull();
    expect(cb).not.toHaveBeenCalled();
  });
  it.each([
    ['room query error', { data: null, error: { message: 'boom' } }, /room lookup failed/i],
    ['room not readable (null)', { data: null, error: null }, /could not be read/i],
    ['room without a patient', { data: { id: 3102, patient_id: null, school_id: 'school-1' }, error: null }, /could not be read/i],
  ])('%s -> null + unconfirmed', async (_l, room, reason) => {
    world({ data: row, error: null }, room);
    const cb = vi.fn();
    await expect(call(cb)).resolves.toBeNull();
    expect(cb).toHaveBeenCalledWith(expect.stringMatching(reason));
  });
  it('keeps the clinical clock distinct from the assignment creation fallback', async () => {
    const created_at = '2026-04-20T10:00:00Z';
    const case_started_at = '2026-04-20T12:15:00Z';
    world({ data: { ...row, created_at }, error: null }, { data: roomRow, error: null });
    expect(await call()).not.toHaveProperty('attemptStartedAt');
    world({ data: { ...row, created_at, case_started_at }, error: null }, { data: roomRow, error: null });
    await expect(call()).resolves.toMatchObject({ attemptStartedAt: case_started_at });
  });
  it('an empty status comes back as null status (callers treat it as unconfirmed)', async () => {
    world({ data: { ...row, status: null }, error: null }, { data: roomRow, error: null });
    await expect(call()).resolves.toMatchObject({ status: null });
  });
});
