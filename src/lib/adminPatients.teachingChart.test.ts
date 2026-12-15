import { describe, expect, it, vi } from 'vitest';
import {
  canEditAdminPatient,
  fetchTeachingChartIds,
  fetchAdminPatients,
  isTeachingChartLocked,
  patientWriteErrorMessage,
  TEACHING_CHART_IDS_RPC,
  withTeachingCharts,
  type AdminPatientRow,
} from './adminPatients';
import type { Profile } from './roles';

// PR 93 item 17: teaching chart (rooms.patient_id of any room) helpers. Synthetic ids only.
const as = (role: string) => ({ role, school_id: 'school-a' }) as unknown as Profile;
const client = (data: unknown, error: unknown = null) => ({ rpc: vi.fn(async () => ({ data, error })) as never });

describe('teaching chart helpers', () => {
  it('a visible linking room marks the row as a teaching chart; no rooms -> not (until the server says so)', async () => {
    const c = client([
      { id: 'a', access: 'owned', editable: true, room_labels: ['301'] },
      { id: 'b', access: 'owned', editable: true, room_labels: [] },
    ]);
    const rows = await fetchAdminPatients('school-a', c as never);
    expect(rows.map((r) => r.teaching_chart)).toEqual([true, false]);
    const merged = withTeachingCharts(rows, new Set(['b']));
    expect(merged.map((r) => r.teaching_chart)).toEqual([true, true]);
    expect(withTeachingCharts(rows, null).map((r) => r.teaching_chart)).toEqual([true, false]);
  });

  it('fetchTeachingChartIds: calls the server helper with unique ids, null when unavailable', async () => {
    const ok = client(['a', 7, null]);
    expect(await fetchTeachingChartIds(['a', 'a', 'b', ''], ok as never)).toEqual(new Set(['a']));
    expect((ok as { rpc: ReturnType<typeof vi.fn> }).rpc).toHaveBeenCalledWith(TEACHING_CHART_IDS_RPC, { p_patient_ids: ['a', 'b'] });
    expect(await fetchTeachingChartIds(['a'], client(null, { message: 'missing' }) as never)).toBeNull();
    const none = client([]);
    expect(await fetchTeachingChartIds([], none as never)).toEqual(new Set());
    expect((none as { rpc: ReturnType<typeof vi.fn> }).rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['school_admin', true, false],
    ['student', true, false],
    ['test_user', true, false],
    ['super_admin', false, true],
  ])('%s: linked chart locked=%s, editable=%s; unlinked row follows the server flag', (role, locked, editable) => {
    const linked = { editable: true, teaching_chart: true } as AdminPatientRow;
    const unlinked = { editable: true, teaching_chart: false } as AdminPatientRow;
    expect(isTeachingChartLocked(linked, as(role))).toBe(locked);
    expect(canEditAdminPatient(linked, as(role))).toBe(editable);
    expect(canEditAdminPatient(unlinked, as(role))).toBe(true);
    expect(canEditAdminPatient({ ...unlinked, editable: false }, as(role))).toBe(false);
    expect(isTeachingChartLocked(linked, null)).toBe(true);
  });

  it('maps server refusals to clear messages', () => {
    expect(patientWriteErrorMessage({ message: 'TEACHING_CHART_READ_ONLY: x' }, 'f')).toMatch(/teaching chart/i);
    expect(patientWriteErrorMessage({ message: 'CASE_READ_ONLY: only a Super Admin can link' }, 'f')).toMatch(/Super Admin/);
    expect(patientWriteErrorMessage(new Error('boom'), 'fallback')).toBe('fallback');
    expect(patientWriteErrorMessage(null, 'fallback')).toBe('fallback');
  });
});
