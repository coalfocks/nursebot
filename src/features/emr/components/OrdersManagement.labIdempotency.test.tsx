import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OrdersManagement } from './OrdersManagement';
import { resolveLabTemplates } from '../lib/aiLabGenerator';
import { decideOrderWriteAccess } from '../lib/orderAccess';
import type { OrderAttemptState } from '../lib/orderAccess';
import type { MedicalOrder, Patient } from '../lib/types';

// PR 95 lab idempotency (duplicate panels). Reopening an EXISTING lab order (Retry labs, automatic stale recovery)
// must never generate a second panel when the read of that order's results FAILS (error, non-2xx, PGRST error or
// timeout): a failed read is UNKNOWN, so nothing is generated and nothing is written, and the row offers a retry.
// Generation runs only after a successful read confirms no result for that exact order id. Repeat panels (the same
// panel ordered again = a different order id) stay separate results. Synthetic data only.
const { api, auth, invoke } = vi.hoisted(() => ({
  api: {
    listOrders: vi.fn(), getRoomContext: vi.fn(), addOrder: vi.fn(), updateOrder: vi.fn(), deleteOrder: vi.fn(),
    updateLabGenerationState: vi.fn(), listLabResultsForOrder: vi.fn(), addLabResults: vi.fn(),
    addImagingStudy: vi.fn(), updateImagingStudy: vi.fn(), listLabResults: vi.fn(), listClinicalNotes: vi.fn(), listVitals: vi.fn(),
  },
  auth: { profile: null as Record<string, unknown> | null },
  invoke: vi.fn(),
}));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke } } }));
// Short lookup timeout for the hung-read case (the production bound is LAB_RESULT_LOOKUP_TIMEOUT_MS).
vi.mock('../lib/labGenerationRecovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/labGenerationRecovery')>()),
  LAB_RESULT_LOOKUP_TIMEOUT_MS: 30,
}));

const WRITES = ['addOrder', 'updateOrder', 'deleteOrder', 'updateLabGenerationState', 'addLabResults', 'addImagingStudy', 'updateImagingStudy'] as const;
const writeCount = () => WRITES.reduce((n, k) => n + api[k].mock.calls.length, 0) + invoke.mock.calls.length;

const roles = {
  adminOwning: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' },
  adminOther: { id: 'syn-admin-b', role: 'school_admin', school_id: 'syn-school-b' },
  superAdmin: { id: 'syn-super', role: 'super_admin', school_id: null },
  learner: { id: 'syn-learner', role: 'student', school_id: 'syn-school-a' },
  testUser: { id: 'syn-test', role: 'test_user', school_id: 'syn-school-a' },
};
const T201: Patient = { id: 'syn-t201', roomId: 201, mrn: 'T-201', firstName: 'Teaching', lastName: 'Two', dateOfBirth: '2000-01-01', gender: 'Female', allergies: [] } as Patient;
const T205: Patient = { id: 'syn-t205', roomId: 205, mrn: 'T-205', firstName: 'Teaching', lastName: 'Five', dateOfBirth: '2000-01-01', gender: 'Female', allergies: [] } as Patient;
const ATTEMPT = 'syn-attempt-a';

const order = (over: Partial<MedicalOrder>): MedicalOrder => ({
  id: 'o', patientId: T201.id, assignmentId: ATTEMPT, roomId: 201, overrideScope: 'assignment', category: 'Nursing',
  orderName: 'Synthetic nursing order', priority: 'Routine', status: 'Active', orderedBy: 'Student',
  orderTime: '2026-12-15T07:00:00Z', recordVersion: 1, ...over,
});
const staleLab = (over: Partial<MedicalOrder> = {}) => order({
  id: 'lab-stale', category: 'Lab', orderName: 'CBC with differential', priority: 'STAT',
  labGenerationStatus: 'generating', labGenerationAttemptedAt: '2026-12-15T06:00:00Z', ...over,
});
const failedLab = (over: Partial<MedicalOrder> = {}) => order({ id: 'lab-failed', category: 'Lab', orderName: 'CBC with differential', priority: 'STAT', labGenerationStatus: 'failed', ...over });
const caseOrder = order({ id: 'case-order', assignmentId: null, roomId: null, overrideScope: 'baseline', orderName: 'Case-level order' });

type Setup = { profile: Record<string, unknown>; patient?: Patient; assignmentId?: string; attempt: OrderAttemptState; forceBaseline?: boolean };
const accessFor = ({ profile, patient = T201, assignmentId, attempt, forceBaseline = false }: Setup) =>
  decideOrderWriteAccess({ profile: profile as never, forceBaseline, assignmentId, attempt, patientId: patient.id, roomId: patient.roomId ?? null });

const ui = (s: Setup) => (
  <MemoryRouter>
    <OrdersManagement
      patient={s.patient ?? T201}
      assignmentId={s.assignmentId}
      forceBaseline={s.forceBaseline}
      studentView={s.profile.role === 'student' || s.profile.role === 'test_user'}
      orderAccess={accessFor(s)}
    />
  </MemoryRouter>
);
const settle = async () => { for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); }); };
const renderOrders = async (s: Setup, orders: MedicalOrder[]) => {
  auth.profile = s.profile;
  api.listOrders.mockResolvedValue(orders);
  const view = render(ui(s));
  await waitFor(() => expect(api.listOrders).toHaveBeenCalled());
  if (orders.length) await screen.findByText(orders[0].orderName, undefined, { timeout: 2000 }).catch(() => null);
  await settle();
  return view;
};
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };

beforeEach(() => {
  vi.resetAllMocks();
  api.getRoomContext.mockResolvedValue({ data: { id: 201, emr_context: null }, error: null });
  api.listLabResultsForOrder.mockResolvedValue([]);
  api.listLabResults.mockResolvedValue([]);
  api.listClinicalNotes.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]);
  api.updateLabGenerationState.mockResolvedValue(true);
  api.addLabResults.mockResolvedValue({ ok: true });
  api.addOrder.mockImplementation(async (o: MedicalOrder) => ({ ...o, id: `saved-${o.orderName}` }));
  api.updateOrder.mockImplementation(async (id: string, u: Partial<MedicalOrder>) => order({ id, ...u }));
  invoke.mockResolvedValue({ data: null, error: new Error('edge unavailable in test') });
});


const learnerActive = { profile: roles.learner, assignmentId: ATTEMPT, attempt: 'active' as const };
const labWrites = () => api.addLabResults.mock.calls.length;
const pgrstError = () => Object.assign(new Error('PGRST: could not read lab_results (503)'), { code: 'PGRST000', status: 503 });
const panelFor = (orderId: string, orderName: string) => resolveLabTemplates(orderName).map((t, i) => ({
  id: `${orderId}-lab-${i}`, patientId: T201.id, assignmentId: ATTEMPT, roomId: 201, testName: t.testName, value: 1, unit: t.unit,
  referenceRange: t.referenceRange, status: 'Normal', sourceOrderId: orderId,
}));
const clickRetry = async (index = 0) => {
  const buttons = await screen.findAllByRole('button', { name: /retry labs/i });
  await act(async () => { fireEvent.click(buttons[index]); });
  await settle();
};
const bmp = (id: string, over: Partial<MedicalOrder> = {}) => failedLab({ id, orderName: 'BMP', ...over });

describe('Lab results: a failed lookup of an existing order never generates a duplicate panel', () => {
  it.each([
    ['PostgREST error (rejected read)', () => Promise.reject(pgrstError())],
    ['network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('Retry labs after %s: zero lab writes, zero generation, zero status writes, retry offered', async (_l, failure) => {
    api.listLabResultsForOrder.mockImplementation(failure);
    await renderOrders(learnerActive, [failedLab()]);
    await clickRetry();
    expect(api.listLabResultsForOrder).toHaveBeenCalledWith('lab-failed');
    expect(labWrites()).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
    expect(api.updateLabGenerationState).not.toHaveBeenCalled();
    expect((await screen.findAllByText(/could not check existing results/i)).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /retry labs/i })).toBeInTheDocument();
  });

  it('Retry labs when the lookup never answers (timeout): zero writes, retry offered', async () => {
    api.listLabResultsForOrder.mockImplementation(() => new Promise(() => {}));
    await renderOrders(learnerActive, [failedLab()]);
    await clickRetry();
    await screen.findAllByText(/could not check existing results/i, undefined, { timeout: 2000 });
    expect(labWrites()).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
    expect(api.updateLabGenerationState).not.toHaveBeenCalled();
  });

  it('automatic stale recovery with a failed lookup: zero writes and no retry loop', async () => {
    api.listLabResultsForOrder.mockRejectedValue(pgrstError());
    const view = await renderOrders(learnerActive, [staleLab()]);
    await waitFor(() => expect(api.listLabResultsForOrder).toHaveBeenCalledWith('lab-stale'));
    await settle();
    view.rerender(ui(learnerActive));
    await settle();
    expect(api.listLabResultsForOrder).toHaveBeenCalledTimes(1);
    expect(labWrites()).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
    expect(api.updateLabGenerationState).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /retry labs/i })).toBeInTheDocument();
  });

  it('a failed lookup then a successful EMPTY lookup on the next retry generates exactly one panel', async () => {
    api.listLabResultsForOrder.mockRejectedValueOnce(pgrstError()).mockResolvedValue([]);
    await renderOrders(learnerActive, [failedLab()]);
    await clickRetry();
    expect(labWrites()).toBe(0);
    await clickRetry();
    await waitFor(() => expect(labWrites()).toBe(1));
    const [labs] = api.addLabResults.mock.calls[0];
    expect(labs.length).toBe(resolveLabTemplates('CBC with differential').length);
    expect(new Set(labs.map((l: { sourceOrderId: string }) => l.sourceOrderId))).toEqual(new Set(['lab-failed']));
    expect(labs.every((l: { assignmentId: string }) => l.assignmentId === ATTEMPT)).toBe(true);
  });

  it('a successful lookup that finds this order\'s complete panel: no generation, no lab write, order completed', async () => {
    api.listLabResultsForOrder.mockResolvedValue(panelFor('lab-failed', 'CBC with differential'));
    await renderOrders(learnerActive, [failedLab()]);
    await clickRetry();
    await waitFor(() => expect(api.updateLabGenerationState).toHaveBeenCalledWith('lab-failed', expect.objectContaining({ labGenerationStatus: 'completed' })));
    expect(labWrites()).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('generation insert fails and the follow-up read fails too: no second insert, order marked failed (retry stays)', async () => {
    api.listLabResultsForOrder.mockResolvedValueOnce([]).mockRejectedValue(pgrstError());
    api.addLabResults.mockResolvedValue({ ok: false, error: 'timeout' });
    await renderOrders(learnerActive, [failedLab()]);
    await clickRetry();
    await waitFor(() => expect(api.updateLabGenerationState).toHaveBeenCalledWith('lab-failed', expect.objectContaining({ labGenerationStatus: 'failed' })));
    expect(labWrites()).toBe(1);
  });
});

describe('Lab results: repeat panels stay separate (one result set per order id)', () => {
  it('BMP ordered again (+6h) is a different order: its own panel is generated even though the first BMP has results', async () => {
    api.listLabResultsForOrder.mockImplementation(async (id: string) => (id === 'bmp-1' ? panelFor('bmp-1', 'BMP') : []));
    await renderOrders(learnerActive, [bmp('bmp-2', { orderTime: '2026-12-15T13:00:00Z' }), bmp('bmp-1')]);
    await clickRetry(0);
    await clickRetry(1);
    await waitFor(() => expect(labWrites()).toBe(1));
    expect(api.listLabResultsForOrder).toHaveBeenCalledWith('bmp-1');
    expect(api.listLabResultsForOrder).toHaveBeenCalledWith('bmp-2');
    const [labs] = api.addLabResults.mock.calls[0];
    expect(new Set(labs.map((l: { sourceOrderId: string }) => l.sourceOrderId))).toEqual(new Set(['bmp-2']));
  });

  it('two repeat CBC orders without results: two separate panels, each tied to its own order (never merged)', async () => {
    api.listLabResultsForOrder.mockResolvedValue([]);
    await renderOrders(learnerActive, [failedLab({ id: 'cbc-2' }), failedLab({ id: 'cbc-1' })]);
    await clickRetry(0);
    await clickRetry(1);
    await waitFor(() => expect(labWrites()).toBe(2));
    const sources = api.addLabResults.mock.calls.map(([labs]) => [...new Set(labs.map((l: { sourceOrderId: string }) => l.sourceOrderId))]);
    expect(sources.flat().sort()).toEqual(['cbc-1', 'cbc-2']);
    for (const [labs] of api.addLabResults.mock.calls) expect(labs.length).toBe(resolveLabTemplates('CBC with differential').length);
  });
});
