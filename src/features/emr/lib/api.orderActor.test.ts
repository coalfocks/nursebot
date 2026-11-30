import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MedicalOrder } from './types';
const mocks = vi.hoisted(() => ({ from: vi.fn(), getUser: vi.fn(), insert: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: mocks.from, auth: { getUser: mocks.getUser } } }));
import { emrApi } from './api';

const order = {
  id: 'client-id', patientId: 'patient', assignmentId: 'attempt', roomId: 44,
  overrideScope: 'assignment', category: 'Lab', orderName: 'Glucose POC',
  priority: 'STAT', status: 'Active', orderedBy: 'Dr Chart Attending', orderTime: '2026-11-28T00:00:00Z',
} as MedicalOrder;
const row = { id: 'saved-order', patient_id: 'patient', category: 'Lab', order_name: 'Glucose POC' };
function setup(role = 'student', owner = 'signed-in-learner') {
  mocks.getUser.mockResolvedValue({ data: { user: { id: 'signed-in-learner' } }, error: null });
  mocks.insert.mockImplementation(payload => ({ select: () => ({ maybeSingle: async () => ({ data: { ...row, ...payload }, error: null }) }) }));
  mocks.from.mockImplementation(table => {
    if (table === 'medical_orders') return { insert: mocks.insert };
    const chain = { select: () => chain, eq: () => chain, maybeSingle: async () => ({ data: table === 'profiles' ? { role } : { student_id: owner }, error: null }) };
    return chain;
  });
}
beforeEach(() => { vi.clearAllMocks(); setup(); });
describe('new order actor label capture', () => {
  it.each(['student', 'test_user'])('captures the authenticated %s owner, not the chart attending', async role => {
    setup(role);
    const saved = await emrApi.addOrder(order);
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ ordered_by: 'Student', assignment_id: 'attempt', override_scope: 'assignment' }));
    expect(saved?.orderedBy).toBe('Student');
  });
  it('does not invent learner authorship without authenticated identity', async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: null });
    await emrApi.addOrder(order);
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ ordered_by: null }));
  });
  it('does not attribute another learner’s assignment to the signed-in actor', async () => {
    setup('student', 'different-learner');
    await emrApi.addOrder(order);
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ ordered_by: null }));
  });
  it('preserves administrator labels without claiming a learner placed the order', async () => {
    setup('school_admin');
    await emrApi.addOrder(order);
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ ordered_by: 'Dr Chart Attending' }));
  });
  it('preserves baseline labels and does not look up assignment ownership', async () => {
    await emrApi.addOrder({ ...order, overrideScope: 'baseline', assignmentId: null });
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ ordered_by: 'Dr Chart Attending', override_scope: 'baseline' }));
  });
});
