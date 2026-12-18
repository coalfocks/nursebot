import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Link } from 'react-router-dom';
import type { Patient, VitalSigns } from '../features/emr/lib/types';

// Overview > Edit vitals chart isolation: a late save or reload for patient A must never land on patient B's chart.
const { api, auth } = vi.hoisted(() => ({
  api: {
    listPatients: vi.fn(),
    listPatientsForStudent: vi.fn(),
    listOrders: vi.fn(),
    listVitals: vi.fn(),
    listFlowsheetVitals: vi.fn(),
    addVitals: vi.fn(),
    correctFlowsheetVital: vi.fn(),
    addFlowsheetObservation: vi.fn(),
    getMarAssignmentContext: vi.fn(),
    getPatientByRoomId: vi.fn(),
    getPatient: vi.fn(),
  },
  auth: { profile: { id: 'sa-1', role: 'super_admin' } as Record<string, unknown>, user: { id: 'sa-1' } as { id: string } | null },
}));

vi.mock('../features/emr/lib/api', () => ({ emrApi: api }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../lib/supabase', () => {
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'order', 'limit', 'in']) chain[m] = () => chain;
  chain.maybeSingle = async () => ({ data: null, error: null });
  return {
    supabase: {
      from: () => chain,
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
vi.mock('../features/emr/components/OrdersManagement', () => ({ OrdersManagement: () => null }));
vi.mock('../features/emr/components/MedicationAdministrationRecord', () => ({ MedicationAdministrationRecord: () => null }));
vi.mock('../features/emr/components/ImagingStudies', () => ({ ImagingStudies: () => null }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

import EmrDashboard from './EmrDashboard';

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const patient = (key: string, roomId: number): Patient => ({
  id: `p${key}`, roomId, room: String(roomId), mrn: `MRN-${key}`, firstName: 'Syn', lastName: `Patient${key}`,
  dateOfBirth: '2000-01-01', gender: 'Other', allergies: [], codeStatus: 'Full Code',
} as Patient);
const PA = patient('A', 3102);
const PB = patient('B', 3201);
const vital = (id: string, p: Patient, spo2: number, heartRate: number, version = 1): VitalSigns => ({
  id, patientId: p.id, roomId: p.roomId, assignmentId: null, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z',
  oxygenSaturation: spo2, heartRate, version,
} as VitalSigns);

let serverRows: Record<string, VitalSigns[]>;

const spo2 = () => screen.getByTestId('overview-vitals-spo2').textContent;
const editor = () => screen.queryByRole('heading', { name: 'Edit vitals' })?.parentElement ?? null;
const openEditor = () => fireEvent.click(screen.getByRole('button', { name: 'Edit vitals' }));
const field = (label: string) => within(editor()!).getByLabelText(label) as HTMLInputElement;
const selectPatient = (p: Patient) => fireEvent.click(screen.getByText(`${p.lastName}, ${p.firstName}`));

const renderDashboard = async () => {
  render(
    <MemoryRouter>
      <EmrDashboard />
    </MemoryRouter>,
  );
  await waitFor(() => expect(spo2()).toBe('94%'));
};

// Request key of the most recent write (the server stores it on the row it creates).
const lastRequestId = (): string | undefined =>
  (api.correctFlowsheetVital.mock.calls.at(-1)?.[0] ?? api.addFlowsheetObservation.mock.calls.at(-1)?.[0])?.clientRequestId;
const savedA = (): VitalSigns => ({ ...vital('a2', PA, 96, 80, 2), correctsVitalId: 'a1', clientRequestId: lastRequestId() });
// A's save succeeds server-side: A's latest becomes 96%.
const applyServerSaveForA = () => {
  serverRows.pA = [savedA()];
};
const savedResult = () => ({ ok: true as const, vital: savedA(), rowId: 'a2', rowVersion: 2 });

beforeEach(() => {
  vi.resetAllMocks();
  auth.profile = { id: 'sa-1', role: 'super_admin' };
  auth.user = { id: 'sa-1' };
  serverRows = { pA: [vital('a1', PA, 94, 80)], pB: [vital('b1', PB, 98, 70)] };
  api.listPatients.mockResolvedValue([PA, PB]);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockImplementation(async (patientId: string) => serverRows[patientId] ?? []);
  // The confirming fresh read goes through the same (possibly held) server read.
  api.listFlowsheetVitals.mockImplementation(async (patientId: string, assignmentId?: string, roomId?: number) =>
    ((await api.listVitals(patientId, assignmentId, roomId)) as VitalSigns[]).map((v) => ({ ...v, previous: [], corrected: Boolean(v.correctsVitalId) })),
  );
});

describe('Overview > Edit vitals chart isolation', () => {
  it('delayed SAVE on A, Cancel, select B, open B editor, A resolves: B keeps 98% and its draft', async () => {
    await renderDashboard();
    const save = deferred<unknown>();
    // Whichever write path the Overview editor uses, it is held open.
    api.addVitals.mockImplementation(() => save.promise.then(() => undefined));
    api.correctFlowsheetVital.mockImplementation(() => save.promise);
    api.addFlowsheetObservation.mockImplementation(() => save.promise);

    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.addVitals.mock.calls.length + api.correctFlowsheetVital.mock.calls.length).toBe(1));
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Cancel' }));
    expect(editor()).toBeNull();

    selectPatient(PB);
    // A's in-flight request is aborted when the chart changes (whichever write path was used).
    const sentSignal = (api.correctFlowsheetVital.mock.calls[0]?.[1] ?? api.addFlowsheetObservation.mock.calls[0]?.[1]) as
      | { signal?: AbortSignal }
      | undefined;
    if (!api.addVitals.mock.calls.length) expect(sentSignal?.signal?.aborted).toBe(true);
    await waitFor(() => expect(spo2()).toBe('98%'));
    openEditor();
    expect(field('O2 Sat').value).toBe('98');
    fireEvent.change(field('Heart Rate'), { target: { value: '77' } });

    const listCallsBefore = api.listVitals.mock.calls.length;
    await act(async () => {
      applyServerSaveForA();
      save.resolve(savedResult());
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(spo2()).toBe('98%');
    expect(editor()).not.toBeNull();
    expect(field('O2 Sat').value).toBe('98');
    expect(field('Heart Rate').value).toBe('77');
    expect(screen.queryByTestId('overview-vitals-notice')).toBeNull();
    // A's late response did not trigger a reload of A onto B's chart.
    expect(api.listVitals.mock.calls.slice(listCallsBefore).filter(([id]) => id === 'pA')).toHaveLength(0);

    // A's save did complete server-side: reopening A shows it from a fresh read, with no editor carried over.
    selectPatient(PA);
    await waitFor(() => expect(spo2()).toBe('96%'));
    expect(editor()).toBeNull();
  });

  it('delayed RELOAD on A, Cancel, select B, open B editor, A reload resolves: B keeps 98% and its draft', async () => {
    await renderDashboard();
    let reloadDelivered = false;
    api.correctFlowsheetVital.mockImplementation(async () => {
      applyServerSaveForA();
      return savedResult();
    });
    api.addFlowsheetObservation.mockImplementation(async () => savedResult());
    api.addVitals.mockImplementation(async () => {
      applyServerSaveForA();
    });
    const reload = deferred<VitalSigns[]>();
    api.listVitals.mockImplementation(async (patientId: string) =>
      patientId === 'pA' && serverRows.pA[0].id === 'a2' && !reloadDelivered ? reload.promise : serverRows[patientId] ?? [],
    );

    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.listVitals.mock.calls.filter(([id]) => id === 'pA').length).toBeGreaterThanOrEqual(2));
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Cancel' }));

    reloadDelivered = true; // later reads of A (after switching back) are served normally
    selectPatient(PB);
    await waitFor(() => expect(spo2()).toBe('98%'));
    openEditor();
    fireEvent.change(field('Heart Rate'), { target: { value: '77' } });

    await act(async () => {
      reload.resolve([savedA()]);
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(spo2()).toBe('98%');
    expect(editor()).not.toBeNull();
    expect(field('O2 Sat').value).toBe('98');
    expect(field('Heart Rate').value).toBe('77');
    expect(screen.queryByTestId('overview-vitals-notice')).toBeNull();
  });

  it('same chart: a save that resolves while A is still open updates A and closes the editor', async () => {
    await renderDashboard();
    const save = deferred<unknown>();
    api.addVitals.mockImplementation(() => save.promise.then(() => undefined));
    api.correctFlowsheetVital.mockImplementation(() => save.promise);
    api.addFlowsheetObservation.mockImplementation(() => save.promise);

    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await act(async () => {
      applyServerSaveForA();
      save.resolve(savedResult());
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() => expect(spo2()).toBe('96%'));
    expect(editor()).toBeNull();
  });

  it('selecting another patient while the editor is open closes it and drops the draft', async () => {
    await renderDashboard();
    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '91' } });
    selectPatient(PB);
    expect(editor()).toBeNull();
    await waitFor(() => expect(spo2()).toBe('98%'));
    expect(editor()).toBeNull();
    selectPatient(PA);
    await waitFor(() => expect(spo2()).toBe('94%'));
    expect(editor()).toBeNull(); // A's editor is not restored on return
    openEditor();
    expect(field('O2 Sat').value).toBe('94'); // A's draft (91) was not kept
  });

  it('A reload lands after B was saved: B keeps its own saved reading and notice', async () => {
    await renderDashboard();
    let holdA = true;
    const reload = deferred<VitalSigns[]>();
    api.correctFlowsheetVital.mockImplementation(async (input: { patientId: string }) => {
      if (input.patientId === 'pA') {
        applyServerSaveForA();
        return savedResult();
      }
      const b2 = { ...vital('b2', PB, 99, 70, 6), correctsVitalId: 'b1', clientRequestId: lastRequestId() };
      serverRows.pB = [b2];
      return { ok: true as const, vital: b2, rowId: 'b2', rowVersion: 6 };
    });
    serverRows.pB = [vital('b1', PB, 98, 70, 5)];
    api.listVitals.mockImplementation(async (patientId: string) =>
      patientId === 'pA' && holdA && serverRows.pA[0].id === 'a2' ? reload.promise : serverRows[patientId] ?? [],
    );

    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.correctFlowsheetVital).toHaveBeenCalledTimes(1));
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Cancel' }));
    selectPatient(PB);
    await waitFor(() => expect(spo2()).toBe('98%'));
    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '99' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(spo2()).toBe('99%'));
    expect(editor()).toBeNull();
    expect(screen.getByTestId('overview-vitals-notice').textContent).toMatch(/version 6/);

    holdA = false;
    await act(async () => {
      reload.resolve([savedA()]);
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(spo2()).toBe('99%');
    expect(screen.getByTestId('overview-vitals-notice').textContent).toMatch(/version 6/);
  });

  it('writes through the audited exact-room correction, never the baseline in-place update', async () => {
    await renderDashboard();
    api.correctFlowsheetVital.mockImplementation(async () => {
      applyServerSaveForA();
      return savedResult();
    });
    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(spo2()).toBe('96%'));
    expect(api.addVitals).not.toHaveBeenCalled();
    expect(api.correctFlowsheetVital).toHaveBeenCalledWith(
      { vitalId: 'a1', patientId: 'pA', roomId: 3102, baseVersion: 1, values: { oxygen_saturation: 96 }, clientRequestId: expect.any(String) },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(screen.getByTestId('overview-vitals-notice').textContent).toMatch(/version 2/);
  });

  it('no reading yet: saves a new observation in the exact room (not an in-place update)', async () => {
    serverRows.pA = [];
    render(
      <MemoryRouter>
        <EmrDashboard />
      </MemoryRouter>,
    );
    await waitFor(() => expect(api.listVitals).toHaveBeenCalledWith('pA', undefined, 3102));
    api.addFlowsheetObservation.mockImplementation(async (input: { collectedAt: string; clientRequestId: string }) => {
      const added = { ...vital('a9', PA, 96, 80, 1), timestamp: input.collectedAt, clientRequestId: input.clientRequestId };
      serverRows.pA = [added];
      return { ok: true as const, vital: added, rowId: 'a9', rowVersion: 1 };
    });
    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(spo2()).toBe('96%'));
    expect(api.addVitals).not.toHaveBeenCalled();
    expect(api.correctFlowsheetVital).not.toHaveBeenCalled();
    expect(api.addFlowsheetObservation).toHaveBeenCalledWith(
      expect.objectContaining({ roomId: 3102, patientId: 'pA', values: { oxygen_saturation: 96 } }),
      expect.anything(),
    );
  });

  it('a conflict keeps the draft on the same chart', async () => {
    await renderDashboard();
    api.correctFlowsheetVital.mockResolvedValue({ ok: false, kind: 'conflict', message: 'Someone else changed this reading.' });
    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await screen.findByText('Someone else changed this reading.');
    expect(field('O2 Sat').value).toBe('96');
    expect(spo2()).toBe('94%');
  });

  it('a patient without a room cannot be edited from Overview', async () => {
    const noRoom = { ...PA, roomId: undefined } as Patient;
    api.listPatients.mockResolvedValue([noRoom]);
    render(
      <MemoryRouter>
        <EmrDashboard />
      </MemoryRouter>,
    );
    await waitFor(() => expect(spo2()).toBe('94%'));
    expect(screen.getByRole('button', { name: 'Edit vitals' })).toBeDisabled();
  });

  it('account change (sign-in as another user) closes the editor and drops a late save for the previous account', async () => {
    const view = render(
      <MemoryRouter>
        <EmrDashboard />
      </MemoryRouter>,
    );
    await waitFor(() => expect(spo2()).toBe('94%'));
    const save = deferred<unknown>();
    api.correctFlowsheetVital.mockImplementation(() => save.promise);
    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.correctFlowsheetVital).toHaveBeenCalledTimes(1));

    auth.user = { id: 'sa-2' };
    auth.profile = { id: 'sa-2', role: 'super_admin' };
    view.rerender(
      <MemoryRouter>
        <EmrDashboard />
      </MemoryRouter>,
    );
    expect(editor()).toBeNull();
    await waitFor(() => expect(spo2()).toBe('94%'));
    const listCallsBefore = api.listVitals.mock.calls.length;
    await act(async () => {
      applyServerSaveForA();
      save.resolve(savedResult());
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.queryByTestId('overview-vitals-notice')).toBeNull();
    expect(editor()).toBeNull();
    expect(api.listVitals.mock.calls.length).toBe(listCallsBefore);
  });

  it('Cancel during a save on the same chart: the editor cannot reopen until the save settles, then shows the saved reading', async () => {
    await renderDashboard();
    const save = deferred<unknown>();
    api.correctFlowsheetVital.mockImplementation(() => save.promise);
    openEditor();
    fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.correctFlowsheetVital).toHaveBeenCalledTimes(1));
    fireEvent.click(within(editor()!).getByRole('button', { name: 'Cancel' }));
    openEditor();
    expect(editor()).toBeNull(); // single-flight: no second editor/save while A's save is in flight
    await act(async () => {
      applyServerSaveForA();
      save.resolve(savedResult());
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() => expect(spo2()).toBe('96%'));
    openEditor();
    expect(field('O2 Sat').value).toBe('96');
    expect(api.correctFlowsheetVital).toHaveBeenCalledTimes(1);
  });
});

it('ignores a late A response after navigating to B for the same patient', async () => {
  const waiting = deferred<Patient>();
  api.listPatients.mockResolvedValue([PA]);
  api.getPatientByRoomId.mockImplementation((roomId: number) =>
    roomId === PA.roomId ? waiting.promise : Promise.resolve({ ...PA, roomId, room: String(roomId) }));
  api.listVitals.mockImplementation(async (_id, _assignment, roomId) =>
    [vital('stage', PA, roomId === PB.roomId ? 98 : 94, 80)]);
  render(<MemoryRouter initialEntries={['/?roomId=3102']}>
    <Link to="/?roomId=3201">Next stage</Link>
    <EmrDashboard />
  </MemoryRouter>);
  await waitFor(() => expect(api.getPatientByRoomId).toHaveBeenCalledWith(3102));
  fireEvent.click(screen.getByRole('link', { name: 'Next stage' }));
  await waitFor(() => expect(spo2()).toBe('98%'));
  await act(async () => waiting.resolve(PA));
  expect(spo2()).toBe('98%');
});

it('rejects a malformed room link without opening a different stage', async () => {
  render(<MemoryRouter initialEntries={['/?roomId=3102B']}><EmrDashboard /></MemoryRouter>);
  await screen.findByText('Unable to open this EHR');
  expect(api.getPatientByRoomId).not.toHaveBeenCalled();
});

it('keeps the selected shared patient stage bound to its own attempt across sidebar changes', async () => {
  auth.profile = { id:'student',role:'student',school_id:'school' };
  auth.user = { id:'student' };
  const a = {...PA,room:'04A',roomId:31,assignmentId:'old'};
  const b = {...PA,room:'04B',roomId:32,assignmentId:'current'};
  api.listPatientsForStudent.mockResolvedValue([a,b]);
  api.getMarAssignmentContext.mockImplementation(async (assignmentId) => ({
    assignmentId,patientId:PA.id,schoolId:'school',roomId:assignmentId === 'old' ? 31 : 32,status:'completed',
  }));
  render(<MemoryRouter initialEntries={['/?roomId=32&patientId=pA']}><EmrDashboard /></MemoryRouter>);
  await waitFor(() => expect(api.listVitals).toHaveBeenCalledWith('pA','current',32));
  const sidebar = within(document.querySelector('.patient-sidebar') as HTMLElement);
  expect(document.querySelectorAll('.patient-sidebar .border-primary')).toHaveLength(1);
  fireEvent.click(sidebar.getByText('Room 04A'));
  await waitFor(() => expect(api.listVitals).toHaveBeenCalledWith('pA','old',31));
  expect(document.querySelectorAll('.patient-sidebar .border-primary')).toHaveLength(1);
  expect(api.listVitals.mock.calls.every(([,id,room]) => (room === 31 && id === 'old') || (room === 32 && id === 'current'))).toBe(true);
});
