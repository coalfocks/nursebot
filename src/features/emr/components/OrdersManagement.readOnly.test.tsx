import '@testing-library/jest-dom/vitest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { OrdersManagement } from './OrdersManagement';
import { decideOrderWriteAccess } from '../lib/orderAccess';
import type { OrderAttemptState } from '../lib/orderAccess';
import type { MedicalOrder, Patient } from '../lib/types';

// PR 95 (Connor, T-201/T-205): the Orders tab never writes for school admins, read-only/unresolved/completed
// attempts, and every write (manual or automatic) is scoped to the order's own attempt and the current chart.
// Synthetic data only.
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

const expectNoOrderControls = () => {
  const newOrder = screen.queryByRole('button', { name: /new order/i });
  const placeIv = screen.queryByRole('button', { name: /place iv order/i });
  if (newOrder) expect(newOrder).toBeDisabled();
  if (placeIv) expect(placeIv).toBeDisabled();
  for (const name of [/^complete$/i, /^d\/c$/i, /retry labs/i]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
  expect(screen.getByTestId('orders-read-only-notice')).toBeInTheDocument();
};

describe('Orders tab: school admins never write (owning and other school)', () => {
  const admins = [['OWNING school admin', roles.adminOwning], ['other school admin', roles.adminOther]] as const;

  it.each(admins)('%s on teaching chart T-201: New Order / Place IV disabled, no Complete/D-C/Retry, stale lab view = zero writes', async (_l, profile) => {
    await renderOrders({ profile, attempt: 'none' }, [caseOrder, staleLab({ assignmentId: null, roomId: 201, overrideScope: 'room' }), failedLab({ assignmentId: null, roomId: 201, overrideScope: 'room' })]);
    expectNoOrderControls();
    fireEvent.click(screen.getByRole('button', { name: /new order/i }));
    fireEvent.click(screen.getByRole('button', { name: /place iv order/i }));
    await settle();
    expect(writeCount()).toBe(0);
  });

  it.each(admins)('%s grading a learner attempt on T-205 (stale + failed lab rows): read-only, zero writes', async (_l, profile) => {
    const p = { patientId: T205.id, roomId: 205 };
    await renderOrders({ profile, patient: T205, assignmentId: ATTEMPT, attempt: 'active' }, [order({ ...p, id: 'learner-order' }), staleLab(p), failedLab(p)]);
    expectNoOrderControls();
    await settle();
    expect(writeCount()).toBe(0);
  });
});

describe('Orders tab: learner/test user attempt states', () => {
  it.each([
    ['completed attempt', 'read_only'],
    ['unresolved attempt (assignment still loading / unverified / ambiguous)', 'unresolved'],
    ['no attempt (teaching chart)', 'none'],
  ] as const)('learner, %s: read-only and stale lab view = zero writes', async (_l, attempt) => {
    await renderOrders({ profile: roles.learner, assignmentId: attempt === 'none' ? undefined : ATTEMPT, attempt }, [order({ id: 'mine' }), staleLab(), failedLab()]);
    expectNoOrderControls();
    expect(writeCount()).toBe(0);
  });

  it.each([['learner', roles.learner], ['test_user', roles.testUser]] as const)('%s on own ACTIVE attempt: can place IV, complete, D/C and retry its own orders', async (_l, profile) => {
    await renderOrders({ profile, assignmentId: ATTEMPT, attempt: 'active' }, [order({ id: 'mine-1', orderName: 'Mine one' }), order({ id: 'mine-2', orderName: 'Mine two' }), failedLab()]);
    expect(screen.queryByTestId('orders-read-only-notice')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /new order/i })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: /place iv order/i }));
    await waitFor(() => expect(api.addOrder).toHaveBeenCalledTimes(1));
    expect(api.addOrder.mock.calls[0][0]).toMatchObject({ orderName: 'Place IV', assignmentId: ATTEMPT, patientId: T201.id, overrideScope: 'assignment' });
    fireEvent.click(screen.getAllByRole('button', { name: /^complete$/i })[0]);
    await waitFor(() => expect(api.updateOrder).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getAllByRole('button', { name: /^d\/c$/i })[0]);
    await waitFor(() => expect(api.updateOrder).toHaveBeenCalledTimes(2));
    const ids = api.updateOrder.mock.calls.map((c) => c[0]);
    expect(ids.every((id: string) => ['mine-1', 'mine-2', 'lab-failed', 'saved-Place IV'].includes(id))).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /retry labs/i }));
    await waitFor(() => expect(api.updateLabGenerationState).toHaveBeenCalledWith('lab-failed', expect.objectContaining({ labGenerationStatus: 'generating' })));
  });

  it('learner on own ACTIVE attempt: a stale lab of the SAME attempt still auto-recovers (unchanged)', async () => {
    await renderOrders({ profile: roles.learner, assignmentId: ATTEMPT, attempt: 'active' }, [staleLab()]);
    await waitFor(() => expect(api.updateLabGenerationState).toHaveBeenCalledWith('lab-stale', expect.objectContaining({ labGenerationStatus: 'generating' })));
  });
});

describe('Orders tab: writes are scoped to the order AND the active attempt', () => {
  it('rows from another attempt, another patient or the case level get no Complete/D-C/Retry and are never auto-recovered', async () => {
    await renderOrders({ profile: roles.learner, assignmentId: ATTEMPT, attempt: 'active' }, [
      order({ id: 'other-attempt', assignmentId: 'syn-attempt-other', orderName: 'Other attempt order' }),
      order({ id: 'other-patient', patientId: T205.id, orderName: 'Other patient order' }),
      { ...caseOrder },
      staleLab({ id: 'stale-other', assignmentId: 'syn-attempt-other' }),
      failedLab({ id: 'failed-case', assignmentId: null, roomId: null, overrideScope: 'baseline' }),
    ]);
    expect(screen.getByRole('button', { name: /new order/i })).toBeEnabled();
    for (const name of [/^complete$/i, /^d\/c$/i, /retry labs/i]) expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    await settle();
    expect(writeCount()).toBe(0);
  });

  it('in-flight Retry is dropped when the chart/attempt switches (deferred first write)', async () => {
    const first = deferred<boolean>();
    api.updateLabGenerationState.mockImplementationOnce(() => first.promise);
    const s: Setup = { profile: roles.learner, assignmentId: ATTEMPT, attempt: 'active' };
    const view = await renderOrders(s, [failedLab()]);
    fireEvent.click(screen.getByRole('button', { name: /retry labs/i }));
    await waitFor(() => expect(api.updateLabGenerationState).toHaveBeenCalledTimes(1));
    api.listOrders.mockResolvedValue([]);
    view.rerender(ui({ ...s, patient: T205, assignmentId: 'syn-attempt-b' }));
    const before = writeCount();
    await act(async () => { first.resolve(true); });
    await settle();
    expect(writeCount()).toBe(before);
  });

  it('in-flight Retry is dropped when the Orders tab unmounts (chart body remount on chart switch)', async () => {
    const first = deferred<boolean>();
    api.updateLabGenerationState.mockImplementationOnce(() => first.promise);
    const view = await renderOrders({ profile: roles.learner, assignmentId: ATTEMPT, attempt: 'active' }, [failedLab()]);
    fireEvent.click(screen.getByRole('button', { name: /retry labs/i }));
    await waitFor(() => expect(api.updateLabGenerationState).toHaveBeenCalledTimes(1));
    view.unmount();
    const before = writeCount();
    await act(async () => { first.resolve(true); });
    await settle();
    expect(writeCount()).toBe(before);
  });

  it('in-flight Retry is dropped when the attempt becomes read-only (completed) mid-flight', async () => {
    const first = deferred<boolean>();
    api.updateLabGenerationState.mockImplementationOnce(() => first.promise);
    const s: Setup = { profile: roles.learner, assignmentId: ATTEMPT, attempt: 'active' };
    const view = await renderOrders(s, [failedLab()]);
    fireEvent.click(screen.getByRole('button', { name: /retry labs/i }));
    await waitFor(() => expect(api.updateLabGenerationState).toHaveBeenCalledTimes(1));
    view.rerender(ui({ ...s, attempt: 'read_only' }));
    const before = writeCount();
    await act(async () => { first.resolve(true); });
    await settle();
    expect(writeCount()).toBe(before);
  });
});

describe('Orders tab: Super Admin authoring unchanged', () => {
  it('Super Admin (baseline) can place IV and complete a case-level order', async () => {
    await renderOrders({ profile: roles.superAdmin, attempt: 'none', forceBaseline: true }, [caseOrder]);
    expect(screen.queryByTestId('orders-read-only-notice')).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^complete$/i })[0]);
    await waitFor(() => expect(api.updateOrder).toHaveBeenCalledWith('case-order', { status: 'Completed' }, 1));
    fireEvent.click(screen.getByRole('button', { name: /place iv order/i }));
    await waitFor(() => expect(api.addOrder).toHaveBeenCalledTimes(1));
    expect(api.addOrder.mock.calls[0][0]).toMatchObject({ orderName: 'Place IV', assignmentId: null, overrideScope: 'baseline' });
  });
});

it('keeps lengthy instructions in labelled cells for current and completed orders', async () => {
  const instructions = 'Line one\n' + 'x'.repeat(220) + '\nLast line';
  const orders = [
    order({ id: 'now', orderName: 'Current example', instructions }),
    order({ id: 'old', orderName: 'Historical example', status: 'Completed', instructions }),
  ];
  await renderOrders({ profile: roles.adminOther, assignmentId: ATTEMPT, attempt: 'active' }, orders);
  for (const item of orders) {
    for (const title of screen.getAllByText(item.orderName)) {
      expect(title.closest('td')).toHaveAttribute('data-label', 'Order');
      const row = title.closest('tr')!;
      const details = row.querySelector('td[data-label="Details"] .whitespace-pre-wrap');
      expect(details?.textContent).toContain(instructions);
      expect(row.querySelector('td[data-label="Status"]')).toHaveTextContent(item.status);
    }
  }
  expectNoOrderControls();
  expect(writeCount()).toBe(0);
});

it('labels imaging orders as current, prior completed or pending without dates', async () => {
  const {container} = await renderOrders({profile:roles.adminOther,assignmentId:ATTEMPT,attempt:'active'},[
    order({id:'prior',category:'Imaging',orderName:'Prior CT',assignmentId:null,status:'Completed',orderTime:'invalid'}),
    order({id:'pending',category:'Imaging',orderName:'Pending CT',assignmentId:null,status:'Pending',orderTime:'invalid'}),
    order({id:'current',category:'Imaging',orderName:'Current CT',status:'Active',orderTime:'invalid'}),
  ]);
  expect(container.textContent).not.toMatch(/Time unavailable|Invalid Date/);
  expect(screen.getAllByText('Pending')[0]).toBeInTheDocument();
  expect(screen.getAllByText('Completed')[0]).toBeInTheDocument();
  expect(screen.getAllByText('Current')).toHaveLength(2);
  expect(writeCount()).toBe(0);
});

it('does not manufacture a clock for an undated order or an active imaging result',async()=>{
  const {container}=await renderOrders({profile:roles.adminOther,assignmentId:ATTEMPT,attempt:'active'},[
    order({id:'prior-med',orderName:'Earlier medication',assignmentId:null,orderTime:'invalid',scheduledTime:'invalid'}),
    order({id:'current-med',orderName:'Current medication',orderTime:'invalid'}),
    order({id:'prior-film',category:'Imaging',orderName:'Earlier film',assignmentId:null,status:'Active',orderTime:'invalid'}),
  ]);
  expect(container.textContent).not.toMatch(/Time unavailable|Invalid Date|Scheduled:/);
  expect(screen.queryByText("Pending")).toBeNull();
  expect(container.textContent).toContain('Ordered: Current');
  expect(writeCount()).toBe(0);
});
