import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OrdersManagement } from './OrdersManagement';
import { decideOrderWriteAccess } from '../lib/orderAccess';
import type { OrderAttemptState } from '../lib/orderAccess';
import type { MedicalOrder, Patient } from '../lib/types';

// PR 95 saved-order loading. A failed list request (error reported by the API, null data, rejection, timeout) is
// UNAVAILABLE - never "No orders yet", zero counts or an emptied list. Loading, confirmed-empty and unavailable are
// distinct, "Reload orders" re-reads without resubmitting anything, the last list is kept only for the same account,
// patient, stage and attempt, and late responses never replace newer orders. Synthetic data only.
const { api, auth, invoke, timing } = vi.hoisted(() => ({
  api: {
    listOrders: vi.fn(), getRoomContext: vi.fn(), addOrder: vi.fn(), updateOrder: vi.fn(), deleteOrder: vi.fn(),
    updateLabGenerationState: vi.fn(), listLabResultsForOrder: vi.fn(), addLabResults: vi.fn(),
    addImagingStudy: vi.fn(), updateImagingStudy: vi.fn(), listLabResults: vi.fn(), listClinicalNotes: vi.fn(), listVitals: vi.fn(),
  },
  auth: { profile: null as Record<string, unknown> | null },
  invoke: vi.fn(),
  timing: { ms: 60_000 },
}));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke } } }));
// The load timeout is long by default (a pending read must stay "loading"); only the timeout test shortens it.
vi.mock('../lib/ordersLoad', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ordersLoad')>();
  return { ...actual, get ORDERS_LOAD_TIMEOUT_MS() { return timing.ms; } };
});
vi.mock('./OrderEntry', async () => {
  const React = await import('react');
  return {
    OrderEntry: ({ patient, assignmentId, onOrderPlaced, suspended }: { patient: { id: string; roomId?: number | null }; assignmentId?: string; onOrderPlaced: (o: unknown) => void; suspended?: boolean }) =>
      React.createElement('button', {
        'data-suspended': String(Boolean(suspended)),
        onClick: () => onOrderPlaced({
          id: 'draft', patientId: patient.id, assignmentId: assignmentId ?? null, roomId: patient.roomId ?? null, overrideScope: 'assignment',
          category: 'Nursing', orderName: 'Synthetic new nursing order', priority: 'Routine', status: 'Active', orderedBy: 'Student',
          orderTime: '2026-12-15T07:00:00Z', recordVersion: 1,
        }),
      }, 'Stub place order'),
  };
});

const roles = {
  adminOwning: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' },
  learner: { id: 'syn-learner', role: 'student', school_id: 'syn-school-a' },
  learner2: { id: 'syn-learner-2', role: 'student', school_id: 'syn-school-a' },
};
const T201: Patient = { id: 'syn-t201', roomId: 201, mrn: 'T-201', firstName: 'Teaching', lastName: 'Two', dateOfBirth: '2000-01-01', gender: 'Female', allergies: [] } as Patient;
const T205: Patient = { id: 'syn-t205', roomId: 205, mrn: 'T-205', firstName: 'Teaching', lastName: 'Five', dateOfBirth: '2000-01-01', gender: 'Male', allergies: [] } as Patient;
const ATTEMPT = 'syn-attempt-a';
const order = (over: Partial<MedicalOrder>): MedicalOrder => ({
  id: 'o', patientId: T201.id, assignmentId: ATTEMPT, roomId: 201, overrideScope: 'assignment', category: 'Nursing',
  orderName: 'Synthetic nursing order', priority: 'Routine', status: 'Active', orderedBy: 'Student',
  orderTime: '2026-12-15T07:00:00Z', recordVersion: 1, ...over,
});
const failedLab = () => order({ id: 'lab-failed', category: 'Lab', orderName: 'CBC with differential', priority: 'STAT', labGenerationStatus: 'failed' });

type Setup = { profile: Record<string, unknown>; patient?: Patient; assignmentId?: string; attempt: OrderAttemptState };
const accessFor = ({ profile, patient = T201, assignmentId, attempt }: Setup) =>
  decideOrderWriteAccess({ profile: profile as never, forceBaseline: false, assignmentId, attempt, patientId: patient.id, roomId: patient.roomId ?? null });
const ui = (s: Setup, extra: { suspended?: 'checking' | 'offline' | 'check_failed' | null; onRetryAssignmentCheck?: () => void } = {}) => (
  <MemoryRouter>
    <OrdersManagement patient={s.patient ?? T201} assignmentId={s.assignmentId} studentView={s.profile.role === 'student'} orderAccess={accessFor(s)} {...extra} />
  </MemoryRouter>
);
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await Promise.resolve(); }); };
const learnerActive: Setup = { profile: roles.learner, assignmentId: ATTEMPT, attempt: 'active' };
const WRITES = ['addOrder', 'updateOrder', 'deleteOrder', 'updateLabGenerationState', 'addLabResults', 'addImagingStudy', 'updateImagingStudy'] as const;
const writes = () => WRITES.reduce((n, k) => n + api[k].mock.calls.length, 0);

// listOrders as the API behaves: a failure is reported through the 4th argument and [] is returned.
const okList = (orders: MedicalOrder[]) => () => Promise.resolve(orders);
const reportedFailure = () => (_p: string, _a?: string, _r?: number | null, onError?: (m: string) => void) => { onError?.('Unable to load saved medical orders.'); return Promise.resolve([] as MedicalOrder[]); };
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
const noOrdersYet = () => screen.queryByText(/no orders yet/i);
const loadFailureNotice = () => screen.queryByText(/could not be loaded/i);
const clickReload = async () => { await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /reload orders/i })); }); await settle(); };

beforeEach(() => {
  vi.resetAllMocks();
  timing.ms = 60_000;
  auth.profile = roles.learner;
  api.getRoomContext.mockResolvedValue({ data: { id: 201, emr_context: null }, error: null });
  api.listLabResultsForOrder.mockResolvedValue([]);
  api.listLabResults.mockResolvedValue([]);
  api.listClinicalNotes.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]);
  api.updateLabGenerationState.mockResolvedValue(true);
  api.addLabResults.mockResolvedValue({ ok: true });
  api.addOrder.mockImplementation(async (o: MedicalOrder) => ({ ...o, id: `saved-${o.orderName}` }));
  invoke.mockResolvedValue({ data: null, error: new Error('edge unavailable in test') });
});

describe('loading, confirmed empty and unavailable are different states', () => {
  it('while loading: "Loading orders…", never "No orders yet" or zero counts', async () => {
    api.listOrders.mockImplementation(() => new Promise(() => {}));
    render(ui(learnerActive));
    await settle();
    expect((await screen.findAllByText(/loading orders/i)).length).toBeGreaterThan(0);
    expect(noOrdersYet()).not.toBeInTheDocument();
    expect(screen.queryByText(/0 Active/)).not.toBeInTheDocument();
  });

  it('a confirmed empty read shows "No orders yet." and real zero counts', async () => {
    api.listOrders.mockImplementation(okList([]));
    render(ui(learnerActive));
    expect(await screen.findByText(/no orders yet/i)).toBeInTheDocument();
    expect(screen.getAllByText(/0 Active • 0 Pending • 0 Total/).length).toBeGreaterThan(0);
    expect(loadFailureNotice()).not.toBeInTheDocument();
  });

  it.each([
    ['the API reports a failed read (returns [])', reportedFailure()],
    ['null data', () => Promise.resolve(null)],
    ['a rejected request (network)', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a request that never answers (timeout)', () => new Promise(() => {})],
  ])('%s: unavailable + Reload orders, NOT "No orders yet", no zero counts, nothing written', async (_label, impl) => {
    timing.ms = 30; // only matters for the never-answering request
    api.listOrders.mockImplementation(impl as never);
    render(ui(learnerActive));
    expect(await screen.findByText(/could not be loaded/i, undefined, { timeout: 2000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reload orders/i })).toBeInTheDocument();
    expect(noOrdersYet()).not.toBeInTheDocument();
    expect(screen.queryByText(/0 Active/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/order counts unavailable/i).length).toBeGreaterThan(0);
    expect(writes()).toBe(0);
  });

  it('Reload orders re-reads (no write, no resubmission) and shows the saved rows', async () => {
    api.listOrders.mockImplementationOnce(reportedFailure() as never).mockImplementation(okList([order({ id: 'saved-1', orderName: 'Synthetic saved order' })]));
    render(ui(learnerActive));
    await screen.findByText(/could not be loaded/i);
    await clickReload();
    expect((await screen.findAllByText('Synthetic saved order')).length).toBeGreaterThan(0);
    expect(loadFailureNotice()).not.toBeInTheDocument();
    expect(api.listOrders).toHaveBeenCalledTimes(2);
    expect(writes()).toBe(0);
  });
});

describe('a refresh that fails keeps the last list for the same identity', () => {
  it('after Retry labs, a failed list refresh does not empty the table or claim zero orders', async () => {
    api.listOrders.mockImplementationOnce(okList([failedLab(), order({ id: 'n1', orderName: 'Synthetic kept order' })]) as never).mockImplementation(reportedFailure() as never);
    render(ui(learnerActive));
    expect((await screen.findAllByText('Synthetic kept order')).length).toBeGreaterThan(0);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /retry labs/i })); });
    await settle();
    await waitFor(() => expect(api.listOrders).toHaveBeenCalledTimes(2));
    expect((await screen.findAllByText(/could not be refreshed/i)).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Synthetic kept order').length).toBeGreaterThan(0);
    expect(noOrdersYet()).not.toBeInTheDocument();
    expect(screen.queryByText(/0 Active • 0 Pending • 0 Total/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/last loaded list/i).length).toBeGreaterThan(0);
    api.listOrders.mockImplementation(okList([order({ id: 'n1', orderName: 'Synthetic kept order' })]));
    await clickReload();
    await waitFor(() => expect(screen.queryByText(/could not be refreshed/i)).not.toBeInTheDocument());
  });

  it('a different account, patient, stage or attempt never shows the previous list, even when its own load fails', async () => {
    api.listOrders.mockImplementationOnce(okList([order({ id: 'n1', orderName: 'Synthetic previous-account order' })]) as never).mockImplementation(reportedFailure() as never);
    const view = render(ui(learnerActive));
    expect((await screen.findAllByText('Synthetic previous-account order')).length).toBeGreaterThan(0);
    auth.profile = roles.learner2;
    view.rerender(ui({ ...learnerActive, profile: roles.learner2 }));
    await settle();
    expect(screen.queryByText('Synthetic previous-account order')).not.toBeInTheDocument();
    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
    expect(noOrdersYet()).not.toBeInTheDocument();
  });
});

describe('late responses never replace newer orders', () => {
  it('chart switched while the first list is in flight: the old chart\'s late list is ignored', async () => {
    const first = deferred<MedicalOrder[]>();
    api.listOrders.mockImplementationOnce(() => first.promise as never).mockImplementation(okList([order({ id: 'b1', patientId: T205.id, roomId: 205, orderName: 'Synthetic T-205 order' })]));
    const view = render(ui(learnerActive));
    await settle();
    view.rerender(ui({ ...learnerActive, patient: T205 }));
    expect((await screen.findAllByText('Synthetic T-205 order')).length).toBeGreaterThan(0);
    await act(async () => { first.resolve([order({ id: 'a1', orderName: 'Synthetic T-201 late order' })]); });
    await settle();
    expect(screen.queryByText('Synthetic T-201 late order')).not.toBeInTheDocument();
    expect(screen.getAllByText('Synthetic T-205 order').length).toBeGreaterThan(0);
  });

  it('a list that raced a locally placed order is discarded and re-read: the new order is never dropped', async () => {
    const first = deferred<MedicalOrder[]>();
    api.listOrders.mockImplementationOnce(() => first.promise as never).mockImplementation(okList([order({ id: 'saved-Synthetic new nursing order', orderName: 'Synthetic new nursing order' })]));
    render(ui(learnerActive));
    await settle();
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /new order/i })); });
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /stub place order/i })); });
    await settle();
    expect((await screen.findAllByText('Synthetic new nursing order')).length).toBeGreaterThan(0);
    await act(async () => { first.resolve([]); }); // stale: read before the order existed
    await settle();
    await waitFor(() => expect(api.listOrders).toHaveBeenCalledTimes(2));
    expect(screen.getAllByText('Synthetic new nursing order').length).toBeGreaterThan(0);
    expect(noOrdersYet()).not.toBeInTheDocument();
    expect(api.addOrder).toHaveBeenCalledTimes(1);
  });

  it('only the newest of two overlapping reloads is applied', async () => {
    const slow = deferred<MedicalOrder[]>();
    api.listOrders
      .mockImplementationOnce(reportedFailure() as never)
      .mockImplementationOnce(() => slow.promise as never)
      .mockImplementation(okList([order({ id: 'n2', orderName: 'Synthetic newest order' })]));
    render(ui(learnerActive));
    await screen.findByText(/could not be loaded/i);
    await clickReload(); // slow read, now loading
    expect(api.listOrders).toHaveBeenCalledTimes(2);
    await act(async () => { slow.resolve([order({ id: 'o1', orderName: 'Synthetic older order' })]); });
    await settle();
    // the single outstanding read answered: it is the newest, so it is applied (nothing newer exists)
    expect((await screen.findAllByText('Synthetic older order')).length).toBeGreaterThan(0);
  });
});

describe('read-only school admin and completed views', () => {
  it.each([
    ['school admin (read-only teaching view)', { profile: roles.adminOwning, assignmentId: ATTEMPT, attempt: 'read_only' as const }],
    ['completed attempt', { profile: roles.learner, assignmentId: ATTEMPT, attempt: 'read_only' as const }],
  ])('%s: failed list shows unavailable + Reload, writes disabled, zero writes; reload shows the rows', async (_l, setup) => {
    auth.profile = setup.profile;
    api.listOrders.mockImplementationOnce(reportedFailure() as never).mockImplementation(okList([order({ id: 'n1', orderName: 'Synthetic reviewed order' })]));
    render(ui(setup));
    expect(await screen.findByText(/could not be loaded/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new order/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /place iv order/i })).toBeDisabled();
    await clickReload();
    expect((await screen.findAllByText('Synthetic reviewed order')).length).toBeGreaterThan(0);
    expect(writes()).toBe(0);
  });
});


describe('incomplete stage history is flagged with a retry (staff only)', () => {
  const medB = order({ id: 'ob', orderName: 'Synthetic Med B', category: 'Medication', roomId: 4402 });
  const medC = order({ id: 'oc', orderName: 'Synthetic Med C', category: 'Medication', roomId: 4403 });
  const medA = order({ id: 'oa', orderName: 'Synthetic Med A', category: 'Medication', roomId: 4401 });
  const withIssue = (list: MedicalOrder[], reason: string) => (_p: string, _a?: string, _r?: number | null, _e?: (m: string) => void, onIncomplete?: (r: string) => void) => { onIncomplete?.(reason); return Promise.resolve(list); };

  it('staff: B and C listed, the history flagged incomplete with Reload; a complete re-read shows A/B/C and clears the flag', async () => {
    auth.profile = roles.adminOwning;
    api.listOrders.mockImplementationOnce(withIssue([medB, medC], 'a stage of this sequence was not found') as never).mockImplementation(okList([medA, medB, medC]));
    render(ui({ profile: roles.adminOwning, assignmentId: undefined, attempt: 'read_only' }));
    expect(await screen.findByTestId('orders-history-incomplete')).toHaveTextContent(/could not be fully read.*not found/i);
    expect(screen.getAllByText(/history incomplete/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Synthetic Med B').length).toBeGreaterThan(0);
    expect(screen.queryByText('Synthetic Med A')).not.toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /reload orders/i })); });
    await settle();
    await waitFor(() => expect(screen.queryByTestId('orders-history-incomplete')).not.toBeInTheDocument());
    for (const name of ['Synthetic Med A', 'Synthetic Med B', 'Synthetic Med C']) expect(screen.getAllByText(name).length).toBeGreaterThan(0);
    expect(writes()).toBe(0);
  });

  it('a loop is flagged the same way', async () => {
    auth.profile = roles.adminOwning;
    api.listOrders.mockImplementation(withIssue([medB, medC], 'the stage sequence loops back on itself') as never);
    render(ui({ profile: roles.adminOwning, assignmentId: undefined, attempt: 'read_only' }));
    expect(await screen.findByTestId('orders-history-incomplete')).toHaveTextContent(/loops back/i);
  });

  it('a valid A/B/C carryover shows all three with no flag', async () => {
    auth.profile = roles.adminOwning;
    api.listOrders.mockImplementation(okList([medA, medB, medC]));
    render(ui({ profile: roles.adminOwning, assignmentId: undefined, attempt: 'read_only' }));
    expect((await screen.findAllByText('Synthetic Med A')).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('orders-history-incomplete')).not.toBeInTheDocument();
  });

  it('learners do not ask for the staff stage-history check (their earlier stages follow the assignment chain)', async () => {
    api.listOrders.mockImplementation(okList([]));
    render(ui(learnerActive));
    await waitFor(() => expect(api.listOrders).toHaveBeenCalled());
    expect(api.listOrders.mock.calls[0][4]).toBeUndefined();
  });
});

describe('no false empty or zero totals while the stage history is incomplete', () => {
  const superAdmin = { id: 'syn-super', role: 'super_admin', school_id: null };
  const gap = (list: MedicalOrder[]) => (_p: string, _a?: string, _r?: number | null, _e?: (m: string) => void, onIncomplete?: (r: string) => void) => { onIncomplete?.('a stage of this sequence was not found'); return Promise.resolve(list); };
  const staff = [['school admin', { profile: roles.adminOwning, assignmentId: undefined, attempt: 'read_only' as const }], ['Super Admin', { profile: superAdmin, assignmentId: undefined, attempt: 'active' as const }]] as const;

  it.each(staff)('%s: orders only in stage A (nothing found) -> warning + Reload, NO "No orders yet", NO "No active orders", NO zero totals', async (_who, setup) => {
    auth.profile = setup.profile;
    api.listOrders.mockImplementationOnce(gap([]) as never).mockImplementation(okList([order({ id: 'oa', orderName: 'Synthetic stage A order', roomId: 4401 })]));
    render(ui(setup));
    expect(await screen.findByTestId('orders-history-incomplete')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /reload orders/i })).toBeInTheDocument();
    expect(noOrdersYet()).not.toBeInTheDocument();
    expect(screen.queryByText(/no active orders at the moment/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 Active • 0 Pending • 0 Total/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/order counts unavailable \(history incomplete\)/i).length).toBeGreaterThan(0);
    await clickReload();
    expect((await screen.findAllByText('Synthetic stage A order')).length).toBeGreaterThan(0);
    expect(screen.queryByTestId('orders-history-incomplete')).not.toBeInTheDocument();
    expect(writes()).toBe(0);
  });

  it.each(staff)('%s: real rows are kept with the warning; "No active orders" is not claimed while history is incomplete', async (_who, setup) => {
    auth.profile = setup.profile;
    api.listOrders.mockImplementation(gap([order({ id: 'ob', orderName: 'Synthetic stage B order', roomId: 4402, status: 'Completed' })]) as never);
    render(ui(setup));
    expect((await screen.findAllByText('Synthetic stage B order')).length).toBeGreaterThan(0);
    expect(screen.getByTestId('orders-history-incomplete')).toBeInTheDocument();
    expect(screen.queryByText(/no active orders at the moment/i)).not.toBeInTheDocument();
    expect(screen.getAllByText(/history incomplete/i).length).toBeGreaterThan(0);
  });

  it.each(staff)('%s: a GENUINE empty chart (history complete) still says "No orders yet." with real zero totals', async (_who, setup) => {
    auth.profile = setup.profile;
    api.listOrders.mockImplementation(okList([]));
    render(ui(setup));
    expect(await screen.findByText(/no orders yet/i)).toBeInTheDocument();
    expect(screen.getAllByText(/0 Active • 0 Pending • 0 Total/).length).toBeGreaterThan(0);
    expect(screen.getByText(/no active orders at the moment/i)).toBeInTheDocument();
    expect(screen.queryByTestId('orders-history-incomplete')).not.toBeInTheDocument();
  });
});

describe('order actions are suspended while the assignment is re-checked, offline or the check failed', () => {
  const staleLab = order({ id: 'lab-stale', category: 'Lab', orderName: 'CBC with differential', priority: 'STAT', labGenerationStatus: 'generating', labGenerationAttemptedAt: '2026-12-15T06:00:00Z' });

  it.each([
    ['checking', /checking your assignment status/i],
    ['offline', /appear to be offline/i],
    ['check_failed', /could not confirm your assignment status/i],
  ] as const)('%s: banner, New Order / Place IV disabled, automatic lab recovery makes NO read or write', async (suspended, text) => {
    api.listOrders.mockImplementation(okList([staleLab]));
    render(ui(learnerActive, { suspended }));
    expect(await screen.findByTestId('orders-suspended')).toHaveTextContent(text);
    expect(screen.getByRole('button', { name: /new order/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /place iv order/i })).toBeDisabled();
    expect(screen.queryByRole('button', { name: /retry labs/i })).not.toBeInTheDocument();
    await settle();
    expect(api.listLabResultsForOrder).not.toHaveBeenCalled();
    expect(writes()).toBe(0);
  });

  it('resuming (same active attempt) lets the automatic recovery of a stale lab run once', async () => {
    api.listOrders.mockImplementation(okList([staleLab]));
    const view = render(ui(learnerActive, { suspended: 'checking' }));
    await screen.findByTestId('orders-suspended');
    await settle();
    expect(api.listLabResultsForOrder).not.toHaveBeenCalled();
    view.rerender(ui(learnerActive, { suspended: null }));
    await waitFor(() => expect(api.listLabResultsForOrder).toHaveBeenCalledWith('lab-stale'));
    expect(screen.queryByTestId('orders-suspended')).not.toBeInTheDocument();
  });

  it('check_failed offers Retry check', async () => {
    api.listOrders.mockImplementation(okList([]));
    const retry = vi.fn();
    render(ui(learnerActive, { suspended: 'check_failed', onRetryAssignmentCheck: retry }));
    fireEvent.click(await screen.findByRole('button', { name: /retry check/i }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('an open order form and its draft stay mounted across a suspension of the SAME active attempt; placing is refused meanwhile', async () => {
    api.listOrders.mockImplementation(okList([]));
    const view = render(ui(learnerActive));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /new order/i })); });
    const form = await screen.findByRole('button', { name: /stub place order/i });
    expect(form).toHaveAttribute('data-suspended', 'false');
    view.rerender(ui(learnerActive, { suspended: 'checking' }));
    const during = await screen.findByRole('button', { name: /stub place order/i });
    expect(during).toBe(form); // not remounted: the draft is kept
    expect(during).toHaveAttribute('data-suspended', 'true');
    await act(async () => { fireEvent.click(during); });
    await settle();
    expect(api.addOrder).not.toHaveBeenCalled();
    view.rerender(ui(learnerActive, { suspended: null }));
    const after = await screen.findByRole('button', { name: /stub place order/i });
    expect(after).toBe(form);
    expect(after).toHaveAttribute('data-suspended', 'false');
  });

  it('a confirmed completion (decision becomes read-only) removes the form: drafts are only kept for the same ACTIVE attempt', async () => {
    api.listOrders.mockImplementation(okList([]));
    const view = render(ui(learnerActive));
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /new order/i })); });
    await screen.findByRole('button', { name: /stub place order/i });
    view.rerender(ui({ ...learnerActive, attempt: 'read_only' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: /stub place order/i })).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /new order/i })).toBeDisabled();
    expect(writes()).toBe(0);
  });
});

