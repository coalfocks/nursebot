import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OrdersManagement } from './OrdersManagement';
import { assessPersistedLabPanel } from '../lib/labGeneration';
import { resolveLabTemplates } from '../lib/aiLabGenerator';
import { decideOrderWriteAccess } from '../lib/orderAccess';
import type { OrderAttemptState } from '../lib/orderAccess';
import type { LabResult, MedicalOrder, Patient } from '../lib/types';

// PR 95 lab retry verification. After an uncertain lab save the follow-up read must judge the EXACT panel: this order id,
// this attempt, every requested test exactly once, each with a value (a valid zero counts). A row COUNT proves nothing
// (a duplicate can hide a missing test; a blank is not a result). If a status write is not confirmed, generation for
// that order pauses until the learner rechecks the SAME order; the warning clears only after a confirmed write.
// Repeat panels stay separate. Synthetic data only.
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
// A stand-in for the order form: one button places a NEW CBC through the real handleOrderPlaced path.
vi.mock('./OrderEntry', async () => {
  const React = await import('react');
  return {
    OrderEntry: ({ patient, assignmentId, onOrderPlaced }: { patient: { id: string; roomId?: number | null }; assignmentId?: string; onOrderPlaced: (o: unknown) => void }) =>
      React.createElement('button', {
        onClick: () => onOrderPlaced({
          id: 'draft', patientId: patient.id, assignmentId: assignmentId ?? null, roomId: patient.roomId ?? null, overrideScope: 'assignment',
          category: 'Lab', orderName: 'CBC with differential', priority: 'STAT', status: 'Active', orderedBy: 'Student',
          orderTime: '2026-12-15T07:00:00Z', recordVersion: 1,
        }),
      }, 'Stub place CBC'),
  };
});
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke } } }));
// Short lookup timeout for the hung-read case (the production bound is LAB_RESULT_LOOKUP_TIMEOUT_MS).
vi.mock('../lib/labGenerationRecovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/labGenerationRecovery')>()),
  LAB_RESULT_LOOKUP_TIMEOUT_MS: 30,
}));


const roles = {
  adminOwning: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' },
  adminOther: { id: 'syn-admin-b', role: 'school_admin', school_id: 'syn-school-b' },
  superAdmin: { id: 'syn-super', role: 'super_admin', school_id: null },
  learner: { id: 'syn-learner', role: 'student', school_id: 'syn-school-a' },
  testUser: { id: 'syn-test', role: 'test_user', school_id: 'syn-school-a' },
};
const T201: Patient = { id: 'syn-t201', roomId: 201, mrn: 'T-201', firstName: 'Teaching', lastName: 'Two', dateOfBirth: '2000-01-01', gender: 'Female', allergies: [] } as Patient;
const ATTEMPT = 'syn-attempt-a';

const order = (over: Partial<MedicalOrder>): MedicalOrder => ({
  id: 'o', patientId: T201.id, assignmentId: ATTEMPT, roomId: 201, overrideScope: 'assignment', category: 'Nursing',
  orderName: 'Synthetic nursing order', priority: 'Routine', status: 'Active', orderedBy: 'Student',
  orderTime: '2026-12-15T07:00:00Z', recordVersion: 1, ...over,
});
const failedLab = (over: Partial<MedicalOrder> = {}) => order({ id: 'lab-failed', category: 'Lab', orderName: 'CBC with differential', priority: 'STAT', labGenerationStatus: 'failed', ...over });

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


const templates = () => resolveLabTemplates('CBC with differential');
const row = (orderId: string, i: number, over: Record<string, unknown> = {}) => {
  const t = templates()[i];
  return { id: `${orderId}-lab-${i}`, patientId: T201.id, assignmentId: ATTEMPT, roomId: 201, testName: t.testName, value: 1, unit: t.unit,
    referenceRange: t.referenceRange, status: 'Normal', sourceOrderId: orderId, ...over };
};
const panel = (orderId: string, over: (i: number) => Record<string, unknown> = () => ({})) => templates().map((_t, i) => row(orderId, i, over(i)));
const clickButton = async (name: RegExp) => {
  const button = await screen.findByRole('button', { name });
  await act(async () => { fireEvent.click(button); });
  await settle();
};
const statusCalls = (status: string) => api.updateLabGenerationState.mock.calls.filter(([, s]) => s.labGenerationStatus === status).length;

// An uncertain insert: the server may have saved the rows, the response said otherwise.
const uncertainInsert = (reread: unknown[]) => {
  api.listLabResultsForOrder.mockReset();
  api.listLabResultsForOrder.mockResolvedValueOnce([]).mockResolvedValue(reread);
  api.addLabResults.mockResolvedValue({ ok: false, error: 'response lost' });
};

describe('uncertain insert: the follow-up read judges exact tests and values, never a row count', () => {
  it('both reads are for the same order id', async () => {
    uncertainInsert(panel('lab-failed'));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('completed')).toBe(1));
    expect(api.listLabResultsForOrder.mock.calls.map(([id]) => id)).toEqual(['lab-failed', 'lab-failed']);
  });

  it('right count but a DUPLICATE test standing in for a missing one: not completed, marked failed', async () => {
    const rows = panel('lab-failed');
    rows[rows.length - 1] = { ...rows[0], id: 'dup' };
    uncertainInsert(rows);
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
    expect(api.updateLabGenerationState).toHaveBeenCalledWith('lab-failed', expect.objectContaining({ labGenerationStatus: 'failed', labGenerationError: expect.stringMatching(/duplicate/i) }));
  });

  it.each([
    ['empty string', ''],
    ['whitespace only', '   '],
    ['null', null],
    ['NaN', Number.NaN],
  ])('right count but a blank value (%s): not completed', async (_l, value) => {
    uncertainInsert(panel('lab-failed', (i) => (i === 1 ? { value } : {})));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
  });

  it.each([
    ['numeric 0', 0],
    ['string "0"', '0'],
    ['string "0.0"', '0.0'],
  ])('a valid zero (%s) is a result: panel completes', async (_l, value) => {
    uncertainInsert(panel('lab-failed', () => ({ value })));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('completed')).toBe(1));
    expect(statusCalls('failed')).toBe(0);
  });

  it('an extra row beyond the requested tests: not completed', async () => {
    uncertainInsert([...panel('lab-failed'), row('lab-failed', 0, { id: 'extra' })]);
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
  });

  it('rows of a DIFFERENT ATTEMPT or a different order are not this order\'s panel', async () => {
    uncertainInsert(panel('lab-failed', (i) => (i === 0 ? { assignmentId: 'syn-attempt-other' } : {})));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
  });

  it('rows whose source order is another order are not this order\'s panel', async () => {
    uncertainInsert(panel('lab-failed', (i) => (i === 2 ? { sourceOrderId: 'other-order' } : {})));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
  });

  it('a first read that finds a panel with a duplicate/missing test (existing results) is not completed', async () => {
    const rows = panel('lab-failed');
    rows[rows.length - 1] = { ...rows[0], id: 'dup' };
    api.listLabResultsForOrder.mockResolvedValue(rows);
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
    expect(labWrites()).toBe(0);
  });

  it('a first read of another attempt\'s rows is not completed either (same order AND attempt on both reads)', async () => {
    api.listLabResultsForOrder.mockResolvedValue(panel('lab-failed', () => ({ assignmentId: 'syn-attempt-other' })));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
  });
});

describe('unconfirmed order status save: generation pauses, the learner rechecks the same order, the warning clears on success', () => {
  it.each([
    ['rejected (false)', () => Promise.resolve(false)],
    ['threw', () => Promise.reject(new Error('network down'))],
  ])('claim %s: nothing generated, warning + Recheck offered; recheck confirms and generates once', async (_l, failing) => {
    api.updateLabGenerationState.mockImplementationOnce(failing as never);
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    expect((await screen.findAllByText(/could not be confirmed/i)).length).toBeGreaterThan(0);
    expect(labWrites()).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
    const recheck = screen.getByRole('button', { name: /recheck order/i });
    expect(recheck).toBeInTheDocument();
    await act(async () => { fireEvent.click(recheck); });
    await settle();
    await waitFor(() => expect(labWrites()).toBe(1));
    await waitFor(() => expect(screen.queryByText(/could not be confirmed/i)).not.toBeInTheDocument());
    expect(api.listLabResultsForOrder.mock.calls.every(([id]) => id === 'lab-failed')).toBe(true);
    const [labs] = api.addLabResults.mock.calls[0];
    expect(new Set(labs.map((l: { sourceOrderId: string }) => l.sourceOrderId))).toEqual(new Set(['lab-failed']));
  });

  it('results already complete but the COMPLETED status save is unconfirmed: warning, no new panel; recheck clears it with no lab write', async () => {
    api.listLabResultsForOrder.mockResolvedValue(panel('lab-failed'));
    api.updateLabGenerationState.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    expect((await screen.findAllByText(/could not be confirmed/i)).length).toBeGreaterThan(0);
    expect(labWrites()).toBe(0);
    await clickButton(/recheck order/i);
    await waitFor(() => expect(screen.queryByText(/could not be confirmed/i)).not.toBeInTheDocument());
    expect(labWrites()).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
    expect(statusCalls('completed')).toBe(2);
  });

  it('still unconfirmed on recheck: the warning stays and nothing is generated', async () => {
    api.updateLabGenerationState.mockResolvedValue(false);
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await clickButton(/recheck order/i);
    expect((await screen.findAllByText(/could not be confirmed/i)).length).toBeGreaterThan(0);
    expect(labWrites()).toBe(0);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('the recheck targets only that order: a repeat panel (other order id) is untouched', async () => {
    api.updateLabGenerationState.mockImplementation(async (id: string) => id !== 'cbc-1');
    api.listLabResultsForOrder.mockResolvedValue([]);
    await renderOrders(learnerActive, [failedLab({ id: 'cbc-2' }), failedLab({ id: 'cbc-1' })]);
    await clickButton(/retry labs/i).catch(() => undefined);
    const buttons = await screen.findAllByRole('button', { name: /retry labs/i });
    await act(async () => { fireEvent.click(buttons[buttons.length - 1]); });
    await settle();
    await waitFor(() => expect(screen.queryAllByRole('button', { name: /recheck order/i }).length).toBeGreaterThan(0));
    const sources = api.addLabResults.mock.calls.flatMap(([labs]) => labs.map((l: { sourceOrderId: string }) => l.sourceOrderId));
    expect(sources.every((id: string) => id === 'cbc-2')).toBe(true);
  });
});

describe('assessPersistedLabPanel: the expected patient is required when known', () => {
  const requested = templates().map((t) => ({ testName: t.testName, unit: t.unit, referenceRange: t.referenceRange }));
  const typed = (over: (i: number) => Record<string, unknown> = () => ({})): LabResult[] => templates().map((_t, i) => row('o1', i, over(i))) as unknown as LabResult[];
  const known = { orderId: 'o1', assignmentId: ATTEMPT, patientId: T201.id };
  it.each([['empty string', ''], ['undefined', undefined], ['null', null]])('a result with a %s patient id is NOT a match', (_l, patientId) => {
    expect(assessPersistedLabPanel(requested, typed((i) => (i === 0 ? { patientId } : {})), known)).toMatchObject({ complete: false, reason: expect.stringMatching(/no patient id/i) });
  });
  it('when the expected patient is unknown the patient is not judged', () => {
    expect(assessPersistedLabPanel(requested, typed(() => ({ patientId: '' })), { ...known, patientId: null })).toEqual({ complete: true });
    expect(assessPersistedLabPanel(requested, typed(), { ...known, patientId: undefined })).toEqual({ complete: true });
  });
});

describe('assessPersistedLabPanel: result state and stage', () => {
  const requested = templates().map((t) => ({ testName: t.testName, unit: t.unit, referenceRange: t.referenceRange }));
  const stageScope = { orderId: 'o1', assignmentId: ATTEMPT, patientId: T201.id, roomId: 201 };
  const typed = (over: (i: number) => Record<string, unknown> = () => ({})): LabResult[] => templates().map((_t, i) => row('o1', i, over(i))) as unknown as LabResult[];
  it.each(['canceled', 'rejected', 'pending', 'ordered', 'collected', 'not_ordered'])('a %s row is not a result and blocks completion', (lifecycleStatus) => {
    expect(assessPersistedLabPanel(requested, typed((i) => (i === 0 ? { lifecycleStatus } : {})), stageScope)).toMatchObject({ complete: false });
  });
  it('resulted / corrected / legacy (no lifecycle) rows complete the panel', () => {
    expect(assessPersistedLabPanel(requested, typed(() => ({ lifecycleStatus: 'resulted' })), stageScope)).toEqual({ complete: true });
    expect(assessPersistedLabPanel(requested, typed((i) => (i === 0 ? { lifecycleStatus: 'corrected' } : {})), stageScope)).toEqual({ complete: true });
    expect(assessPersistedLabPanel(requested, typed(), stageScope)).toEqual({ complete: true });
  });
  it('status Pending, a deleted row, a sibling-stage row and a stage-less row are excluded', () => {
    expect(assessPersistedLabPanel(requested, typed((i) => (i === 1 ? { status: 'Pending' } : {})), stageScope)).toMatchObject({ complete: false });
    expect(assessPersistedLabPanel(requested, typed((i) => (i === 1 ? { deletedAt: '2026-12-15T00:00:00Z' } : {})), stageScope)).toMatchObject({ complete: false, reason: expect.stringMatching(/deleted/i) });
    expect(assessPersistedLabPanel(requested, typed((i) => (i === 1 ? { roomId: 202 } : {})), stageScope)).toMatchObject({ complete: false, reason: expect.stringMatching(/different stage/i) });
    expect(assessPersistedLabPanel(requested, typed((i) => (i === 1 ? { roomId: null } : {})), stageScope)).toMatchObject({ complete: false, reason: expect.stringMatching(/different stage/i) });
  });
  it('a case-level baseline scope (roomId null) accepts only stage-less rows', () => {
    expect(assessPersistedLabPanel(requested, typed(() => ({ roomId: null })), { ...stageScope, roomId: null })).toEqual({ complete: true });
    expect(assessPersistedLabPanel(requested, typed(), { ...stageScope, roomId: null })).toMatchObject({ complete: false });
  });
});

describe('assessPersistedLabPanel (exact tests and values)', () => {
  const requested = templates().map((t) => ({ testName: t.testName, unit: t.unit, referenceRange: t.referenceRange }));
  const scope = { orderId: 'o1', assignmentId: ATTEMPT, patientId: T201.id };
  const rows = (over: (i: number) => Record<string, unknown> = () => ({})): LabResult[] => templates().map((_t, i) => row('o1', i, over(i))) as unknown as LabResult[];
  it('complete panel, including valid zeros', () => {
    expect(assessPersistedLabPanel(requested, rows(), scope)).toEqual({ complete: true });
    expect(assessPersistedLabPanel(requested, rows(() => ({ value: 0 })), scope)).toEqual({ complete: true });
    expect(assessPersistedLabPanel(requested, rows(() => ({ value: '0' })), scope)).toEqual({ complete: true });
  });
  it('flags missing, duplicate, extra, blank, wrong order/attempt/patient', () => {
    expect(assessPersistedLabPanel(requested, rows().slice(1), scope)).toMatchObject({ complete: false, reason: expect.stringMatching(/missing/i) });
    const dup = rows(); dup[1] = { ...dup[0] };
    expect(assessPersistedLabPanel(requested, dup, scope)).toMatchObject({ complete: false, reason: expect.stringMatching(/duplicate/i) });
    expect(assessPersistedLabPanel(requested, [...rows(), { ...rows()[0], testName: 'Synthetic Unlisted Test' }], scope)).toMatchObject({ complete: false, reason: expect.stringMatching(/unexpected/i) });
    expect(assessPersistedLabPanel(requested, rows((i) => (i === 0 ? { value: '' } : {})), scope)).toMatchObject({ complete: false, reason: expect.stringMatching(/no value/i) });
    expect(assessPersistedLabPanel(requested, rows((i) => (i === 0 ? { value: undefined } : {})), scope)).toMatchObject({ complete: false });
    expect(assessPersistedLabPanel(requested, rows((i) => (i === 0 ? { sourceOrderId: 'x' } : {})), scope)).toMatchObject({ complete: false, reason: expect.stringMatching(/different order/i) });
    expect(assessPersistedLabPanel(requested, rows((i) => (i === 0 ? { assignmentId: 'x' } : {})), scope)).toMatchObject({ complete: false, reason: expect.stringMatching(/different attempt/i) });
    expect(assessPersistedLabPanel(requested, rows((i) => (i === 0 ? { patientId: 'x' } : {})), scope)).toMatchObject({ complete: false, reason: expect.stringMatching(/different patient/i) });
  });
});

describe('result state, stage, bounded re-read and stale alerts (component)', () => {
  it.each([
    ['canceled', { lifecycleStatus: 'canceled' }],
    ['rejected', { lifecycleStatus: 'rejected' }],
    ['pending lifecycle', { lifecycleStatus: 'pending' }],
    ['Pending status', { status: 'Pending' }],
    ['wrong stage (sibling room)', { roomId: 202 }],
  ])('uncertain insert whose re-read has one %s row: not completed, marked failed', async (_l, over) => {
    uncertainInsert(panel('lab-failed', (i) => (i === 0 ? over : {})));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
  });

  it('the same state/stage rule applies to the FIRST read of an existing order', async () => {
    api.listLabResultsForOrder.mockResolvedValue(panel('lab-failed', (i) => (i === 2 ? { lifecycleStatus: 'canceled' } : {})));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
    expect(labWrites()).toBe(0);
  });

  it('the second read is bounded: a re-read that never answers does not hang, the order is marked failed (never completed)', async () => {
    api.listLabResultsForOrder.mockReset();
    api.listLabResultsForOrder.mockResolvedValueOnce([]).mockImplementation(() => new Promise(() => {}));
    api.addLabResults.mockResolvedValue({ ok: false, error: 'response lost' });
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1), { timeout: 3000 });
    expect(statusCalls('completed')).toBe(0);
  });

  it('a successful retry clears the stale "could not check existing results" alert for that order', async () => {
    api.listLabResultsForOrder.mockReset();
    api.listLabResultsForOrder.mockRejectedValueOnce(Object.assign(new Error('PGRST 503'), { code: 'PGRST000' })).mockResolvedValue(panel('lab-failed'));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    expect((await screen.findAllByText(/could not check existing results/i)).length).toBeGreaterThan(0);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(screen.queryByText(/could not check existing results/i)).not.toBeInTheDocument());
    expect(statusCalls('completed')).toBe(1);
  });

  it('an alert for ANOTHER order is not cleared by a successful retry of this order', async () => {
    api.listLabResultsForOrder.mockReset();
    api.listLabResultsForOrder.mockImplementation(async (id: string) => {
      if (id === 'cbc-2') throw Object.assign(new Error('PGRST 503'), { code: 'PGRST000' });
      return panel('cbc-1');
    });
    await renderOrders(learnerActive, [failedLab({ id: 'cbc-2' }), failedLab({ id: 'cbc-1' })]);
    const buttons = await screen.findAllByRole('button', { name: /retry labs/i });
    await act(async () => { fireEvent.click(buttons[0]); });
    await settle();
    expect((await screen.findAllByText(/could not check existing results/i)).length).toBeGreaterThan(0);
    const again = await screen.findAllByRole('button', { name: /retry labs/i });
    await act(async () => { fireEvent.click(again[again.length - 1]); });
    await settle();
    expect((await screen.findAllByText(/could not check existing results/i)).length).toBeGreaterThan(0);
  });
});

describe('a NEWLY PLACED CBC: lost result-save response, then a failed / timed-out re-read', () => {
  const placeNewCbc = async (profile: typeof roles.learner) => {
    auth.profile = profile;
    const setup = { profile, assignmentId: ATTEMPT, attempt: 'active' as const };
    api.listOrders.mockResolvedValue([]);
    render(ui(setup));
    await waitFor(() => expect(api.listOrders).toHaveBeenCalled());
    await settle();
    await clickButton(/new order/i);
    await clickButton(/stub place cbc/i);
    await settle();
  };
  const rereadFailures = [
    ['re-read rejects (PostgREST)', () => Promise.reject(Object.assign(new Error('PGRST 503'), { code: 'PGRST000' }))],
    ['re-read never answers (timeout)', () => new Promise<never>(() => {})],
  ] as const;
  const profiles = [['student', roles.learner], ['sandbox / test user', roles.testUser]] as const;

  it.each(profiles.flatMap(([who, profile]) => rereadFailures.map(([how, failing]) => [who, profile, how, failing] as const)))(
    '%s, %s: the failed row shows Retry labs IMMEDIATELY (no Orders reopen); retry rechecks the same order, clears the alert, keeps one panel',
    async (_who, profile, _how, failing) => {
      api.listLabResultsForOrder.mockReset();
      api.listLabResultsForOrder.mockImplementationOnce(failing as never);
      api.addLabResults.mockResolvedValue({ ok: false, error: 'response lost' });
      await placeNewCbc(profile);
      await waitFor(() => expect(statusCalls('failed')).toBe(1), { timeout: 3000 });
      // Retry is on the row right away: listOrders was only called for the initial mount.
      expect(api.listOrders).toHaveBeenCalledTimes(1);
      expect(await screen.findByRole('button', { name: /retry labs/i })).toBeInTheDocument();
      expect((await screen.findAllByText(/results could not be generated/i)).length).toBeGreaterThan(0);
      expect(labWrites()).toBe(1);
      // The first (lost-response) save actually persisted the rows: the retry's read finds exactly this order's panel.
      api.listLabResultsForOrder.mockReset();
      api.listLabResultsForOrder.mockResolvedValue(panel('saved-CBC with differential'));
      await clickButton(/retry labs/i);
      await waitFor(() => expect(statusCalls('completed')).toBe(1));
      await waitFor(() => expect(screen.queryByText(/results could not be generated/i)).not.toBeInTheDocument());
      expect(api.listLabResultsForOrder.mock.calls.every(([id]) => id === 'saved-CBC with differential')).toBe(true);
      expect(labWrites()).toBe(1); // still exactly one insert: no duplicate panel
      expect(screen.queryByRole('button', { name: /retry labs/i })).not.toBeInTheDocument();
    },
  );

  it('results already saved (lost response) and the re-read succeeds: completed at once, one insert, no retry needed', async () => {
    api.listLabResultsForOrder.mockReset();
    api.listLabResultsForOrder.mockResolvedValue(panel('saved-CBC with differential'));
    api.addLabResults.mockResolvedValue({ ok: false, error: 'response lost' });
    await placeNewCbc(roles.learner);
    await waitFor(() => expect(statusCalls('completed')).toBe(1));
    expect(statusCalls('failed')).toBe(0);
    expect(labWrites()).toBe(1);
    expect(screen.queryByRole('button', { name: /retry labs/i })).not.toBeInTheDocument();
  });

  it('results saved WITHOUT a patient id (re-read) are not a match: failed, Retry offered at once', async () => {
    api.listLabResultsForOrder.mockReset();
    api.listLabResultsForOrder.mockResolvedValue(panel('saved-CBC with differential', (i) => (i === 0 ? { patientId: '' } : {})));
    api.addLabResults.mockResolvedValue({ ok: false, error: 'response lost' });
    await placeNewCbc(roles.learner);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
    expect(await screen.findByRole('button', { name: /retry labs/i })).toBeInTheDocument();
  });

  it('a first read of existing results with a missing patient id is not completed either', async () => {
    api.listLabResultsForOrder.mockResolvedValue(panel('lab-failed', () => ({ patientId: undefined })));
    await renderOrders(learnerActive, [failedLab()]);
    await clickButton(/retry labs/i);
    await waitFor(() => expect(statusCalls('failed')).toBe(1));
    expect(statusCalls('completed')).toBe(0);
    expect(labWrites()).toBe(0);
  });
});
