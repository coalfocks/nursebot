import { describe, expect, it } from 'vitest';
import { getMarVersionMismatches, materializationRpcArgs, pendingAssignmentInsert, pendingMaterializationArgs, resolveRoomMarPlan, testUserAssignmentInsert, testUserAssignmentRpcArgs } from './assignmentCreation';

describe('fresh assignment MAR materialization envelope', () => {
  it('binds the immutable case version and stable request identity', () => {
    expect(materializationRpcArgs('request-1', {
      id: 'assignment-1', student_id: 'student-1', room_id: 204, assigned_by: 'admin-1', status: 'assigned',
      effective_date: '2026-10-29T16:00:00.000Z', window_start: '2026-10-29T15:30:00.000Z', window_end: '2026-10-29T17:30:00.000Z',
      school_id: 'school-1', case_key_version: 'room-204-mar-v3',
    })).toMatchObject({ p_request_id: 'request-1', p_assignment_id: 'assignment-1', p_case_version: 'room-204-mar-v3' });
  });

  it('marks test-user creations as sandbox attempts without losing the case version', () => {
    expect(testUserAssignmentInsert({
      id: 'assignment-2', student_id: 'student-2', room_id: 304, assigned_by: 'student-2', status: 'assigned',
      effective_date: null, window_start: null, window_end: null, school_id: 'school-1', case_key_version: 'room-304-mar-v1',
    })).toMatchObject({ is_sandbox: true, case_key_version: 'room-304-mar-v1' });
  });

  it('freezes the complete test-user RPC envelope for response-loss reconciliation', () => {
    expect(testUserAssignmentRpcArgs({
      id: 'assignment-3', student_id: 'student-3', room_id: 204, assigned_by: 'student-3', status: 'assigned',
      effective_date: '2026-10-29T16:00:00.000Z', window_start: '2026-10-29T15:30:00.000Z', window_end: null,
      school_id: 'school-1', case_key_version: 'room-204-manual-r1',
    })).toEqual({
      p_assignment_id: 'assignment-3', p_room_id: 204, p_case_version: 'room-204-manual-r1',
      p_effective_date: '2026-10-29T16:00:00.000Z', p_window_start: '2026-10-29T15:30:00.000Z', p_window_end: null,
    });
  });
});


describe('Assign Cases MAR source resolution (read-only, frozen before any write)', () => {
  const rpcWith = (responses: Record<string, { data: unknown; error: { code?: string; message?: string } | null }>) => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const rpc = (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return Promise.resolve(responses[name] ?? { data: null, error: { code: 'PGRST202', message: 'missing' } });
    };
    return { rpc, calls };
  };

  it('prefers the published authored version (automatic source)', async () => {
    const { rpc, calls } = rpcWith({ get_mar_published_case_version: { data: { caseVersion: 'room-204-manual-r1' }, error: null } });
    await expect(resolveRoomMarPlan(rpc, { id: 204, patient_id: 'p' })).resolves.toEqual({ source: 'automatic', caseVersion: 'room-204-manual-r1', unconfirmed: false });
    expect(calls.map((call) => call.name)).toEqual(['get_mar_published_case_version']);
  });

  it('falls back to an accepted manual packet under the stable room case key', async () => {
    const { rpc, calls } = rpcWith({
      get_mar_published_case_version: { data: {}, error: null },
      get_manual_mar_packet: { data: { caseVersion: 'room-12-mar-v1' }, error: null },
    });
    await expect(resolveRoomMarPlan(rpc, { id: 12, patient_id: 'p' })).resolves.toEqual({ source: 'manual', caseVersion: 'room-12-mar-v1', unconfirmed: false });
    expect(calls[1].args).toEqual({ p_patient_id: 'p', p_room_id: 12, p_assignment_id: null, p_case_version: 'room-12-mar-v1' });
  });

  it('no MAR, not-installed RPCs or no chart -> unchanged unversioned row', async () => {
    const none = rpcWith({ get_mar_published_case_version: { data: {}, error: null }, get_manual_mar_packet: { data: null, error: null } });
    await expect(resolveRoomMarPlan(none.rpc, { id: 13, patient_id: 'p' })).resolves.toMatchObject({ source: 'none', caseVersion: null });
    await expect(resolveRoomMarPlan(rpcWith({}).rpc, { id: 13, patient_id: 'p' })).resolves.toMatchObject({ source: 'none', unconfirmed: false });
    await expect(resolveRoomMarPlan(none.rpc, { id: 13, patient_id: null })).resolves.toMatchObject({ source: 'none' });
  });

  it('another school admin on a shared case without a published version: pinned to the stable room case key', async () => {
    const { rpc } = rpcWith({
      get_mar_published_case_version: { data: {}, error: null },
      get_manual_mar_packet: { data: null, error: { code: 'P0001', message: 'MANUAL_MAR_SCHOOL_SCOPE_MISMATCH' } },
    });
    await expect(resolveRoomMarPlan(rpc, { id: 204, patient_id: 'p' })).resolves.toEqual({ source: 'manual', caseVersion: 'room-204-mar-v1', unconfirmed: true });
  });

  it('any other lookup error fails closed', async () => {
    const { rpc } = rpcWith({ get_mar_published_case_version: { data: null, error: { code: '', message: 'Failed to fetch' } } });
    await expect(resolveRoomMarPlan(rpc, { id: 11, patient_id: 'p' })).rejects.toThrow(/MAR_HISTORY_LOOKUP_FAILED/);
    const scope = rpcWith({ get_mar_published_case_version: { data: null, error: { code: 'P0001', message: 'MAR_SCHOOL_SCOPE_MISMATCH' } } });
    await expect(resolveRoomMarPlan(scope.rpc, { id: 11, patient_id: 'p' })).rejects.toThrow(/MAR_HISTORY_LOOKUP_FAILED/);
  });

  it('insert shapes: manual pins the case version; no-MAR keeps the pre-existing columns; automatic is never inserted directly', () => {
    const base = { id: 'a', student_id: 's', room_id: 12, assigned_by: 'u', status: 'assigned' as const, effective_date: 'e', window_start: 'ws', window_end: 'we', school_id: 'sc' };
    expect(pendingAssignmentInsert({ ...base, mar_source: 'manual', case_key_version: 'room-12-mar-v1', mar_request_id: null })).toEqual({ ...base, case_key_version: 'room-12-mar-v1' });
    expect(pendingAssignmentInsert({ ...base, mar_source: 'none', case_key_version: null, mar_request_id: null })).toEqual(base);
    expect(() => pendingMaterializationArgs({ ...base, mar_source: 'manual', case_key_version: 'x', mar_request_id: null })).toThrow();
    expect(pendingMaterializationArgs({ ...base, mar_source: 'automatic', case_key_version: 'room-12-mar-v2', mar_request_id: 'r' }))
      .toEqual({ p_request_id: 'r', p_assignment_id: 'a', p_student_id: 's', p_room_id: 12, p_school_id: 'sc', p_case_version: 'room-12-mar-v2', p_effective_date: 'e', p_window_start: 'ws', p_window_end: 'we' });
    const row = { ...base, mar_source: 'automatic' as const, case_key_version: 'v', mar_request_id: 'r' };
    expect(getMarVersionMismatches([row], new Map([['a', 'v']]))).toEqual([]);
    expect(getMarVersionMismatches([row], new Map([['a', null]]))).toEqual([row]);
  });
});
