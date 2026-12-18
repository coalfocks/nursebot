// Overview Active Medications: loading / error with retry / confirmed results; incomplete stage history flagged; refreshed on
// return from Orders; late responses from other charts ignored. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { MedicalOrder, Patient } from '../features/emr/lib/types';

const { api, auth, timing } = vi.hoisted(() => ({
  api: {
    listPatients: vi.fn(),
    listPatientDirectory: vi.fn(),
    getRoomScope: vi.fn(),
    listPatientsForStudent: vi.fn(),
    listOrders: vi.fn(),
    listVitals: vi.fn(),
    listFlowsheetVitals: vi.fn(),
    getMarAssignmentContext: vi.fn(),
    getPatientByRoomId: vi.fn(),
    getPatient: vi.fn(),
  },
  auth: {
    profile: null as Record<string, unknown> | null,
    user: null as { id: string } | null,
    activeSchoolId: null as string | null,
  },
  timing: { ms: 60_000 },
}));

vi.mock('../features/emr/lib/api', () => ({ emrApi: api }));
// The load timeout is long by default; only the stalled-read tests shorten it.
vi.mock('../features/emr/lib/ordersLoad', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/emr/lib/ordersLoad')>();
  return { ...actual, get ORDERS_LOAD_TIMEOUT_MS() { return timing.ms; } };
});
vi.mock('../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../lib/supabase', () => {
  const makeChain = () => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'is', 'order', 'limit', 'in']) chain[m] = () => chain;
    chain.maybeSingle = async () => ({ data: null, error: null });
    return chain;
  };
  return {
    supabase: {
      from: () => makeChain(),
      rpc: async () => ({ data: null, error: null }),
      storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  };
});
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [], hasObgynSpecialty: () => false }));
vi.mock('../features/emr/monitoring/useEmrMonitoring', () => ({ useEmrMonitoring: () => ({ status: 'disabled' }) }));
vi.mock('../features/emr/monitoring/EmrMonitoringTab', () => ({ default: () => null }));
vi.mock('../features/emr/monitoring/OpenMonitorAction', () => ({ OpenMonitorAction: () => null }));
vi.mock('../features/emr/components/ClinicalNotes', () => ({ ClinicalNotes: () => null }));
vi.mock('../features/emr/components/LabResults', () => ({ LabResults: () => null }));
vi.mock('../features/emr/components/VitalSigns', () => ({ VitalSignsComponent: () => null }));
// Exposes what the Orders tab would be given: the exact room, no attempt, and the read-only decision.
vi.mock('../features/emr/components/OrdersManagement', () => ({
  OrdersManagement: ({ patient, assignmentId, orderAccess }: { patient: { id: string; roomId?: number | null }; assignmentId?: string; orderAccess: { allowed: boolean } }) => (
    <div data-testid="orders-probe" data-patient={patient.id} data-room={String(patient.roomId ?? 'none')} data-assignment={assignmentId ?? 'none'} data-writable={String(orderAccess.allowed)} />
  ),
}));
vi.mock('../features/emr/components/MedicationAdministrationRecord', () => ({ MedicationAdministrationRecord: () => null }));
vi.mock('../features/emr/components/ImagingStudies', () => ({ ImagingStudies: () => null }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

import EmrDashboard from './EmrDashboard';

const SA = 'school-a';
const chart = (id: string, lastName: string, roomId: number): Patient => ({
  id, roomId, room: String(roomId), mrn: `MRN-${id}`, firstName: 'Synth', lastName, schoolId: null,
  dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], codeStatus: 'Full Code', attendingPhysician: 'Dr Synthetic',
}) as Patient;
const P201 = chart('p201', 'Alpha', 201);
const P205 = chart('p205', 'Bravo', 205);
const med = (id: string, name: string, roomId = 201): MedicalOrder => ({
  id, patientId: 'p201', roomId, overrideScope: 'room', category: 'Medication', orderName: name, dose: '5 mg', route: 'PO', frequency: 'daily',
  priority: 'Routine', status: 'Active', orderedBy: 'Dr', orderTime: '2026-12-15T00:00:00Z', recordVersion: 1,
});
const signIn = (role: string, schoolId: string | null, id = `${role}-${schoolId}`) => { auth.profile = { id, role, school_id: schoolId }; auth.user = { id }; };
const ui = (url: string) => (<MemoryRouter initialEntries={[url]}><EmrDashboard /></MemoryRouter>);
const listed = () => screen.queryAllByTestId('emr-patient-item').map((el) => el.getAttribute('data-patient-id'));
const tab = (name: RegExp) => { const t = screen.getByRole('tab', { name }); fireEvent.mouseDown(t, { button: 0 }); fireEvent.click(t); };
const NO_MEDS = /no active orders in the medication category/i;

type Args = [string, string | undefined, number | null | undefined, ((m: string) => void) | undefined, ((r: string) => void) | undefined];
const ok = (list: MedicalOrder[]) => () => Promise.resolve(list);
const failed = () => (...a: Args) => { a[3]?.('Unable to load saved medical orders.'); return Promise.resolve([] as MedicalOrder[]); };
const withIssue = (list: MedicalOrder[], reason: string) => (...a: Args) => { a[4]?.(reason); return Promise.resolve(list); };

beforeEach(() => {
  vi.resetAllMocks();
  timing.ms = 60_000;
  auth.activeSchoolId = null;
  api.listPatients.mockResolvedValue([P201, P205]);
  api.listPatientDirectory.mockResolvedValue([P201, P205]);
  api.getRoomScope.mockResolvedValue(null);
  api.getPatient.mockImplementation(async (id: string) => [P201, P205].find((p) => p.id === id) ?? null);
  api.getPatientByRoomId.mockImplementation(async (roomId: number) => [P201, P205].find((p) => p.roomId === roomId) ?? null);
  api.listPatientsForStudent.mockResolvedValue([P201]);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]);
  api.listFlowsheetVitals.mockResolvedValue([]);
});

describe('Active Medications: loading, error with retry, confirmed results', () => {
  it('while the read is pending: "Loading medications…", never "No active orders in the Medication category"', async () => {
    signIn('school_admin', SA);
    api.listOrders.mockImplementation(() => new Promise(() => {}));
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByTestId('meds-loading')).toBeInTheDocument();
    expect(screen.queryByText(NO_MEDS)).not.toBeInTheDocument();
  });

  it.each([
    ['the API reports a failed read', failed()],
    ['a rejected request', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['null data', () => Promise.resolve(null)],
  ])('%s: error with Retry, not "No active orders in the Medication category"; Retry shows the medication', async (_l, impl) => {
    signIn('school_admin', SA);
    api.listOrders.mockImplementationOnce(impl as never).mockImplementation(ok([med('m1', 'Synthetic Heparin')]) as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByTestId('meds-error')).toHaveTextContent(/could not be loaded/i);
    expect(screen.queryByText(NO_MEDS)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^retry$/i }));
    expect(await screen.findByText('Synthetic Heparin')).toBeInTheDocument();
    expect(screen.queryByTestId('meds-error')).not.toBeInTheDocument();
  });

  it.each([['All orders', 'Orders'], ['MAR history', 'MAR']])('links to %s when narrative orders and dose history are separate', async (label, target) => {
    signIn('student', SA, 'learner-1');
    api.listPatientsForStudent.mockResolvedValue([{ ...P201, assignmentId: 'med-attempt' }]);
    api.getMarAssignmentContext.mockResolvedValue({ assignmentId: 'med-attempt', patientId: P201.id, roomId: P201.roomId, schoolId: SA, status: 'in_progress', caseVersion: null });
    api.listOrders.mockResolvedValue([
      { ...med('n', 'Hydration instructions'), category: 'Nursing' },
      { ...med('g', 'Fever instructions'), category: 'General' },
      { ...med('d', 'Old medication'), status: 'Discontinued' },
    ]);
    render(ui('/emr'));
    expect(await screen.findByText('No active orders in the Medication category.')).toBeInTheDocument();
    expect(screen.queryByText(/no active medications recorded/i)).not.toBeInTheDocument();
    expect(screen.queryByText('Old medication')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(screen.getByRole('tab', { name: target })).toHaveAttribute('aria-selected', 'true');
    if (target === 'Orders') expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment', 'med-attempt');
  });

  it('a confirmed empty list says "No active orders in the Medication category."', async () => {
    signIn('school_admin', SA);
    api.listOrders.mockImplementation(ok([]) as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByText(NO_MEDS)).toBeInTheDocument();
  });
});

describe('incomplete multi-stage history', () => {
  it('flags the history with Retry when an earlier stage cannot be read; a complete re-read shows A, B and C', async () => {
    signIn('school_admin', SA);
    api.listOrders
      .mockImplementationOnce(withIssue([med('mb', 'Synthetic Med B', 4402), med('mc', 'Synthetic Med C', 4403)], 'a stage of this sequence was not found') as never)
      .mockImplementation(ok([med('ma', 'Synthetic Med A', 4401), med('mb', 'Synthetic Med B', 4402), med('mc', 'Synthetic Med C', 4403)]) as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByTestId('meds-history-incomplete')).toHaveTextContent(/not found/i);
    expect(screen.getByText('Synthetic Med B')).toBeInTheDocument();
    expect(screen.queryByText('Synthetic Med A')).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('meds-history-incomplete')).getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Synthetic Med A')).toBeInTheDocument();
    expect(screen.getByText('Synthetic Med C')).toBeInTheDocument();
    expect(screen.queryByTestId('meds-history-incomplete')).not.toBeInTheDocument();
  });

  it('a valid A/B/C carryover is listed with no flag', async () => {
    signIn('school_admin', SA);
    api.listOrders.mockImplementation(ok([med('ma', 'Synthetic Med A', 4401), med('mb', 'Synthetic Med B', 4402), med('mc', 'Synthetic Med C', 4403)]) as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByText('Synthetic Med A')).toBeInTheDocument();
    expect(screen.queryByTestId('meds-history-incomplete')).not.toBeInTheDocument();
  });

  it('learners are not asked for the staff stage-history check', async () => {
    signIn('student', SA, 'learner-1');
    api.listPatientsForStudent.mockResolvedValue([{...P201,assignmentId:'med-attempt'}]);
    api.getMarAssignmentContext.mockResolvedValue({assignmentId:'med-attempt',patientId:P201.id,roomId:P201.roomId,schoolId:SA,status:'in_progress',caseVersion:null});
    api.listOrders.mockImplementation(ok([]) as never);
    render(ui('/emr'));
    await waitFor(() => expect(api.listOrders).toHaveBeenCalled());
    expect(api.listOrders.mock.calls[0][4]).toBeUndefined();
  });
});

describe('returning to Overview and other charts', () => {
  it('a medication discontinued in Orders is gone when Overview is shown again (re-read on return)', async () => {
    signIn('school_admin', SA);
    api.listOrders.mockImplementationOnce(ok([med('m1', 'Synthetic Warfarin')]) as never).mockImplementation(ok([]) as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByText('Synthetic Warfarin')).toBeInTheDocument();
    tab(/orders/i);
    await screen.findByTestId('orders-probe');
    tab(/overview/i);
    expect(await screen.findByText(NO_MEDS)).toBeInTheDocument();
    expect(screen.queryByText('Synthetic Warfarin')).not.toBeInTheDocument();
    expect(api.listOrders.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('while the refresh on return is pending the stale list is not shown as current', async () => {
    signIn('school_admin', SA);
    let release: (v: MedicalOrder[]) => void = () => undefined;
    api.listOrders.mockImplementationOnce(ok([med('m1', 'Synthetic Warfarin')]) as never).mockImplementation(() => new Promise((r) => { release = r as never; }));
    render(ui('/emr?patientId=p201'));
    await screen.findByText('Synthetic Warfarin');
    tab(/orders/i);
    await screen.findByTestId('orders-probe');
    tab(/overview/i);
    expect(await screen.findByTestId('meds-loading')).toBeInTheDocument();
    expect(screen.queryByText('Synthetic Warfarin')).not.toBeInTheDocument();
    await act(async () => { release([]); });
    expect(await screen.findByText(NO_MEDS)).toBeInTheDocument();
  });

  it('a late response for the previous chart never shows on the chart now open', async () => {
    signIn('school_admin', SA);
    let late: (v: MedicalOrder[]) => void = () => undefined;
    api.listOrders
      .mockImplementationOnce(() => new Promise((r) => { late = r as never; }))
      .mockImplementation(ok([med('m5', 'Synthetic Bravo Med', 205)]) as never);
    render(ui('/emr?patientId=p201'));
    await screen.findByTestId('meds-loading');
    fireEvent.click(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === 'p205')!);
    expect(await screen.findByText('Synthetic Bravo Med')).toBeInTheDocument();
    await act(async () => { late([med('m1', 'Synthetic Alpha Late Med')]); });
    expect(screen.queryByText('Synthetic Alpha Late Med')).not.toBeInTheDocument();
    expect(screen.getByText('Synthetic Bravo Med')).toBeInTheDocument();
    expect(listed()).toContain('p201');
  });

  it('read-only school admins get no medication editing controls', async () => {
    signIn('school_admin', SA);
    api.listOrders.mockImplementation(ok([med('m1', 'Synthetic Heparin')]) as never);
    render(ui('/emr?patientId=p201'));
    await screen.findByText('Synthetic Heparin');
    expect(screen.queryByRole('button', { name: /add medication/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /manage orders/i })).not.toBeInTheDocument();
  });
});

describe('no false "none" while the stage history is incomplete (both staff roles)', () => {
  const roles2 = [['school admin', () => signIn('school_admin', SA)], ['Super Admin', () => signIn('super_admin', null)]] as const;

  it.each(roles2)('%s: meds only in stage A -> warning + Retry, NO "No active orders in the Medication category"; Retry shows A', async (_who, login) => {
    login();
    api.listOrders
      .mockImplementationOnce(withIssue([], 'a stage of this sequence was not found') as never)
      .mockImplementation(ok([med('ma', 'Synthetic Med A', 4401)]) as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByTestId('meds-history-incomplete')).toBeInTheDocument();
    expect(screen.queryByText(NO_MEDS)).not.toBeInTheDocument();
    expect(screen.getByTestId('meds-unconfirmed')).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId('meds-history-incomplete')).getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('Synthetic Med A')).toBeInTheDocument();
    expect(screen.queryByTestId('meds-history-incomplete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('meds-unconfirmed')).not.toBeInTheDocument();
  });

  it.each(roles2)('%s: found rows are kept with the warning', async (_who, login) => {
    login();
    api.listOrders.mockImplementation(withIssue([med('mb', 'Synthetic Med B', 4402)], 'the stage sequence loops back on itself') as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByText('Synthetic Med B')).toBeInTheDocument();
    expect(screen.getByTestId('meds-history-incomplete')).toHaveTextContent(/loops back/i);
    expect(screen.queryByText(NO_MEDS)).not.toBeInTheDocument();
  });

  it.each(roles2)('%s: a GENUINE empty chart still says "No active orders in the Medication category."', async (_who, login) => {
    login();
    api.listOrders.mockImplementation(ok([]) as never);
    render(ui('/emr?patientId=p201'));
    expect(await screen.findByText(NO_MEDS)).toBeInTheDocument();
    expect(screen.queryByTestId('meds-history-incomplete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('meds-unconfirmed')).not.toBeInTheDocument();
  });
});

describe('a stalled Overview read times out like Orders', () => {
  it.each([['school admin', () => signIn('school_admin', SA)], ['Super Admin', () => signIn('super_admin', null)]] as const)(
    '%s: error with Retry after the timeout; a late reply is ignored; Retry loads the medication',
    async (_who, login) => {
      login();
      timing.ms = 30;
      let late: (v: MedicalOrder[]) => void = () => undefined;
      api.listOrders
        .mockImplementationOnce(() => new Promise((r) => { late = r as never; }))
        .mockImplementation(ok([med('m1', 'Synthetic Fresh Med')]) as never);
      render(ui('/emr?patientId=p201'));
      expect(await screen.findByTestId('meds-error', undefined, { timeout: 2000 })).toBeInTheDocument();
      expect(screen.queryByText(NO_MEDS)).not.toBeInTheDocument();
      await act(async () => { late([med('mX', 'Synthetic Late Med')]); });
      expect(screen.queryByText('Synthetic Late Med')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: /^retry$/i }));
      expect(await screen.findByText('Synthetic Fresh Med')).toBeInTheDocument();
      expect(screen.queryByTestId('meds-error')).not.toBeInTheDocument();
      expect(screen.queryByText('Synthetic Late Med')).not.toBeInTheDocument();
    },
  );
});

