// Admin EMR room links: a chart linked only by rooms.patient_id opens with its room label and standing orders; a chart
// shared by several stages (L&D 04/05 A-C) offers explicit stage choices. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { Patient } from '../features/emr/lib/types';

const { api, auth } = vi.hoisted(() => ({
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
}));

vi.mock('../features/emr/lib/api', () => ({ emrApi: api }));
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
const base = (id: string, lastName: string, over: Partial<Patient> = {}): Patient => ({
  id, roomId: null, room: 'Synthetic Service', mrn: `MRN-${id}`, firstName: 'Synth', lastName, schoolId: null,
  dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], codeStatus: 'Full Code', attendingPhysician: 'Dr Synthetic', ...over,
}) as Patient;
// As listPatientDirectory returns them after resolving rooms.patient_id links (patients.room_id was blank):
const P201 = base('p201', 'Alpha', { roomId: 201, room: '201' });
const P205 = base('p205', 'Bravo', { roomId: 205, room: '205' });
const stages = (prefix: string, first: number) => ['A', 'B', 'C'].map((st, k) => ({ id: first + k, label: `${prefix} ${st}` }));
const LD04 = base('pld04', 'Delta', { room: 'L&D 04 A / L&D 04 B / L&D 04 C', roomChoices: stages('L&D 04', 4401) });
const LD05 = base('pld05', 'Echo', { room: 'L&D 05 A / L&D 05 B / L&D 05 C', roomChoices: stages('L&D 05', 4501) });
const UNLINKED = base('punlinked', 'Foxtrot');
const LD06_UNVERIFIED = base('pld06', 'Golf', { room: 'L&D 06 A / L&D 06 B / L&D 06 C', roomStagesUnverified: 'stage L&D 06 B could not be found' });
const DIRECTORY = [P201, P205, LD04, LD05, UNLINKED, LD06_UNVERIFIED];
const ROOMS: Record<number, Record<string, unknown>> = Object.fromEntries([
  [201, 'p201', '201'], [205, 'p205', '205'], [4602, 'pld06', 'L&D 06 B'],
  ...stages('L&D 04', 4401).map((c) => [c.id, 'pld04', c.label]), ...stages('L&D 05', 4501).map((c) => [c.id, 'pld05', c.label]),
].map(([id, patient_id, room_number]) => [id, { id, room_number, patient_id, school_id: SA, available_school_ids: [], is_active: true, school_name: 'School A' }]));

const signIn = (role: string, schoolId: string | null, id = `${role}-${schoolId}`) => { auth.profile = { id, role, school_id: schoolId }; auth.user = { id }; };
const ui = (url: string) => (<MemoryRouter initialEntries={[url]}><EmrDashboard /></MemoryRouter>);
const listed = () => screen.queryAllByTestId('emr-patient-item').map((el) => el.getAttribute('data-patient-id'));
const probe = () => screen.getByTestId('orders-probe');
const openOrdersTab = async () => {
  const tab = await screen.findByRole('tab', { name: /orders/i });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.click(tab);
  await screen.findByTestId('orders-probe');
};
const search = (value: string) => fireEvent.change(screen.getByPlaceholderText('Search patients...'), { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
  auth.activeSchoolId = null;
  api.listPatients.mockResolvedValue(DIRECTORY);
  api.listPatientDirectory.mockResolvedValue(DIRECTORY);
  api.getRoomScope.mockImplementation(async (roomId: number) => ROOMS[roomId] ?? null);
  api.getPatient.mockImplementation(async (id: string) => DIRECTORY.find((p) => p.id === id) ?? null);
  api.getPatientByRoomId.mockImplementation(async (roomId: number) => {
    const p = DIRECTORY.find((x) => x.id === ROOMS[roomId]?.patient_id);
    return p ? { ...p, roomId, room: String(ROOMS[roomId]?.room_number), roomChoices: undefined } : null;
  });
  api.listPatientsForStudent.mockResolvedValue([P201]);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]);
  api.listFlowsheetVitals.mockResolvedValue([]);
});

describe('room label, search and exact room for a single link', () => {
  it('the sidebar shows each label and the directory is searchable by label (case-insensitive, incl. stage labels)', async () => {
    signIn('school_admin', SA);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(6));
    const text = (id: string) => screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === id)!.textContent;
    expect(text('p201')).toContain('Room 201');
    expect(text('pld04')).toContain('L&D 04 A / L&D 04 B / L&D 04 C');
    expect(text('punlinked')).toContain('Synthetic Service');
    search('205'); expect(listed()).toEqual(['p205']);
    search('l&d 05 b'); expect(listed()).toEqual(['pld05']);
    search('L&D 04'); expect(listed()).toEqual(['pld04']);
    search('l&d'); expect(listed()).toEqual(['pld04', 'pld05', 'pld06']);
  });

  it.each([['p201', '201', 201], ['p205', '205', 205]])('opening %s (room %s) opens exactly room %i with its standing orders, read-only, no attempt', async (id, label, roomId) => {
    signIn('school_admin', SA);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(6));
    fireEvent.click(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === id)!);
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent(`Room ${label}`));
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', String(roomId));
    expect(probe()).toHaveAttribute('data-assignment', 'none');
    expect(probe()).toHaveAttribute('data-writable', 'false');
    expect(screen.queryByTestId('emr-stage-choices')).not.toBeInTheDocument();
  });

  it('a direct patient link opens the resolved room too', async () => {
    signIn('school_admin', SA);
    render(ui('/emr?patientId=p201'));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Room 201'));
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', '201');
    expect(probe()).toHaveAttribute('data-writable', 'false');
  });
});

describe('shared L&D charts: explicit stage choices (04 and 05, A-C)', () => {
  it.each([['pld04', 'L&D 04', 4401], ['pld05', 'L&D 05', 4501]])('%s: no stage guessed; choosing A, B, C opens exactly that room; read-only; no attempt rows', async (id, ld, first) => {
    signIn('school_admin', SA);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(6));
    fireEvent.click(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === id)!);
    const group = await screen.findByTestId('emr-stage-choices');
    expect(group).toHaveTextContent(/choose a stage/i);
    expect(group).toHaveClass('chart-stages');
    const header = screen.getByTestId('emr-patient-header');
    expect(header).toHaveClass('chart-summary', 'bg-card', 'border-b', 'border-border', 'p-6');
    expect(header).not.toHaveClass('sticky');
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', 'none');
    for (const [k, st] of ['A', 'B', 'C'].entries()) {
      fireEvent.click(screen.getByRole('button', { name: `${ld} ${st}` }));
      await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent(`Room ${ld} ${st}`));
      await openOrdersTab();
      expect(probe()).toHaveAttribute('data-room', String(first + k));
      expect(probe()).toHaveAttribute('data-assignment', 'none');
      expect(probe()).toHaveAttribute('data-writable', 'false');
      expect(screen.getByRole('button', { name: `${ld} ${st}` })).toHaveAttribute('aria-pressed', 'true');
    }
    // the list entry still names every stage
    expect(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === id)!.textContent).toContain(`${ld} A / ${ld} B / ${ld} C`);
  });

  it('a direct room link into one stage opens that stage and keeps the choices', async () => {
    signIn('school_admin', SA);
    render(ui('/emr?roomId=4402'));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Room L&D 04 B'));
    expect(await screen.findByRole('button', { name: 'L&D 04 B' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'L&D 04 C' })).toHaveAttribute('aria-pressed', 'false');
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', '4402');
    fireEvent.click(screen.getByRole('button', { name: 'L&D 04 C' }));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Room L&D 04 C'));
  });

  it('an unlinked chart shows "No room link"-free service text and no stage choices; Super Admin permissions are unchanged', async () => {
    signIn('super_admin', null);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(6));
    fireEvent.click(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === 'punlinked')!);
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Room Synthetic Service'));
    expect(screen.queryByTestId('emr-stage-choices')).not.toBeInTheDocument();
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-writable', 'true');
  });

  it('a learner sees no stage choices (assigned chart only)', async () => {
    signIn('student', SA, 'learner-1');
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual(['p201']));
    expect(screen.queryByTestId('emr-stage-choices')).not.toBeInTheDocument();
  });
});


// ---------------------------------------------------------------------------------------------------------------------
// Address = selection: sidebar picks and stage choices update the address; refresh, Back and Forward reopen the same chart.
// ---------------------------------------------------------------------------------------------------------------------
function NavHarness() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div>
      <span data-testid="loc">{location.search}</span>
      <button onClick={() => navigate(-1)}>nav-back</button>
      <button onClick={() => navigate(1)}>nav-forward</button>
      <button onClick={() => navigate('/emr?patientId=forbidden-chart')}>nav-forbidden</button>
      <button onClick={() => navigate(`${location.pathname}?patientId=p201&roomId=201&tab=imaging`)}>nav-imaging</button>
    </div>
  );
}
const navUi = (url: string) => (<MemoryRouter initialEntries={[url]}><NavHarness /><EmrDashboard /></MemoryRouter>);
const loc = () => new URLSearchParams(screen.getByTestId('loc').textContent ?? '');
const pickListed = (id: string) => fireEvent.click(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === id)!);
const header = () => screen.getByTestId('emr-patient-header');
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const expectChart = async (headerText: string, room: string) => {
  await waitFor(() => expect(header()).toHaveTextContent(headerText));
  await openOrdersTab();
  expect(probe()).toHaveAttribute('data-room', room);
  expect(probe()).toHaveAttribute('data-assignment', 'none');
  expect(probe()).toHaveAttribute('data-writable', 'false');
};

describe('address, header and orders stay in sync (school admin)', () => {
  it('direct link to L&D 04 B, choose 201 in the sidebar: address, header and orders all say 201; refresh reopens 201 (not 04 B)', async () => {
    signIn('school_admin', SA);
    const view = render(navUi('/emr?roomId=4402'));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    pickListed('p201');
    await expectChart('Room 201', '201');
    expect(loc().get('patientId')).toBe('p201');
    expect(loc().get('roomId')).toBe('201');
    const address = screen.getByTestId('loc').textContent ?? '';
    view.unmount(); // refresh
    render(navUi(`/emr${address}`));
    await expectChart('Room 201', '201');
    expect(screen.queryByTestId('emr-stage-choices')).not.toBeInTheDocument();
  });

  it.each([['A', 4401], ['B', 4402], ['C', 4403]])('choosing stage %s of L&D 04 updates the address; refresh reopens that stage', async (st, roomId) => {
    signIn('school_admin', SA);
    const view = render(navUi('/emr?roomId=4402'));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    if (st !== 'B') {
      click(`L&D 04 ${st}`);
      await expectChart(`Room L&D 04 ${st}`, String(roomId));
    }
    await waitFor(() => expect(loc().get('roomId')).toBe(String(roomId)));
    if (st !== 'B') expect(loc().get('patientId')).toBe('pld04'); // B is the opening link itself: nothing to rewrite
    const address = screen.getByTestId('loc').textContent ?? '';
    view.unmount();
    render(navUi(`/emr${address}`));
    await expectChart(`Room L&D 04 ${st}`, String(roomId));
    expect(screen.getByRole('button', { name: `L&D 04 ${st}` })).toHaveAttribute('aria-pressed', 'true');
  });

  it('an unlinked chart: the address drops the old room and reopens the unlinked chart after refresh', async () => {
    signIn('school_admin', SA);
    const view = render(navUi('/emr?roomId=4402'));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    pickListed('punlinked');
    await expectChart('Room Synthetic Service', 'none');
    expect(loc().get('patientId')).toBe('punlinked');
    expect(loc().has('roomId')).toBe(false);
    const address = screen.getByTestId('loc').textContent ?? '';
    view.unmount();
    render(navUi(`/emr${address}`));
    await expectChart('Room Synthetic Service', 'none');
  });

  it('Back and Forward walk the picks: 04 B -> 201 -> unlinked -> back -> back -> forward', async () => {
    signIn('school_admin', SA);
    render(navUi('/emr?roomId=4402'));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    pickListed('p201');
    await expectChart('Room 201', '201');
    pickListed('punlinked');
    await expectChart('Room Synthetic Service', 'none');
    fireEvent.click(screen.getByRole('button', { name: 'nav-back' }));
    await expectChart('Room 201', '201');
    fireEvent.click(screen.getByRole('button', { name: 'nav-back' }));
    await expectChart('Room L&D 04 B', '4402');
    fireEvent.click(screen.getByRole('button', { name: 'nav-forward' }));
    await expectChart('Room 201', '201');
  });

  it('keeps the tab and drops a previous assignment; re-clicking the open chart does not navigate', async () => {
    signIn('school_admin', SA);
    render(navUi('/emr?roomId=4402&tab=orders'));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    pickListed('p201');
    await waitFor(() => expect(loc().get('patientId')).toBe('p201'));
    expect(loc().get('tab')).toBe('orders');
    expect(loc().has('assignmentId')).toBe(false);
    const before = screen.getByTestId('loc').textContent;
    pickListed('p201');
    expect(screen.getByTestId('loc').textContent).toBe(before);
  });

  it('every address change revalidates access: Back/Forward onto a chart outside the directory is refused, then Back reopens the last chart', async () => {
    signIn('school_admin', SA);
    render(navUi('/emr?roomId=4402'));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    pickListed('p201');
    await expectChart('Room 201', '201');
    fireEvent.click(screen.getByRole('button', { name: 'nav-forbidden' }));
    await waitFor(() => expect(screen.getByTestId('emr-open-message')).toHaveTextContent('This chart is not available for your school'));
    expect(screen.queryByTestId('emr-patient-header')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'nav-back' }));
    await expectChart('Room 201', '201');
    expect(api.listPatientDirectory.mock.calls.length).toBeGreaterThanOrEqual(3); // re-read on each change
  });

  it('the sidebar keeps its search text and list across picks', async () => {
    signIn('school_admin', SA);
    render(navUi('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(6));
    search('l&d');
    expect(listed()).toEqual(['pld04', 'pld05', 'pld06']);
    pickListed('pld05');
    await waitFor(() => expect(loc().get('patientId')).toBe('pld05'));
    await waitFor(() => expect(header()).toHaveTextContent('L&D 05 A / L&D 05 B / L&D 05 C'));
    expect(screen.getByPlaceholderText('Search patients...')).toHaveValue('l&d');
    expect(listed()).toEqual(['pld04', 'pld05', 'pld06']);
  });

  it('Super Admin picks update the address the same way', async () => {
    signIn('super_admin', null);
    render(navUi('/emr?roomId=4402'));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    pickListed('p205');
    await waitFor(() => expect(header()).toHaveTextContent('Room 205'));
    expect(loc().get('patientId')).toBe('p205');
    expect(loc().get('roomId')).toBe('205');
  });
});

describe('learners keep their own navigation', () => {
  it('a learner picking another assigned chart pins its exact attempt in the address', async () => {
    signIn('student', SA, 'learner-1');
    api.listPatientsForStudent.mockResolvedValue([{...P201,assignmentId:'learner-201'},{...P205,assignmentId:'learner-205'}]);
    api.getMarAssignmentContext.mockImplementation(async (id:string,_u:string,_r:string,_s:string,room:number)=>({assignmentId:id,roomId:room,patientId:room===201?P201.id:P205.id,schoolId:SA,status:'in_progress',caseVersion:null}));
    render(navUi('/emr'));
    await waitFor(() => expect(listed()).toEqual(['p201', 'p205']));
    const before = screen.getByTestId('loc').textContent;
    pickListed('p205');
    await waitFor(() => expect(header()).toHaveTextContent('Room 205'));
    expect(screen.getByTestId('loc').textContent).not.toBe(before);
    expect(screen.getByTestId('loc').textContent).toContain('assignmentId=learner-205');
  });
});


describe('shared stages that cannot be verified, and links into verified sets', () => {
  it('a patient link to a verified shared chart has NO default stage: choices offered, orders show the chart level only', async () => {
    signIn('school_admin', SA);
    render(ui('/emr?patientId=pld05'));
    expect(await screen.findByTestId('emr-stage-choices')).toHaveTextContent(/choose a stage/i);
    for (const st of ['A', 'B', 'C']) expect(screen.getByRole('button', { name: `L&D 05 ${st}` })).toHaveAttribute('aria-pressed', 'false');
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', 'none');
    expect(probe()).toHaveAttribute('data-writable', 'false');
  });

  it.each([['4501', 'A'], ['4502', 'B'], ['4503', 'C']])('an explicit valid stage link (roomId=%s) is honored: L&D 05 %s', async (roomId, st) => {
    signIn('school_admin', SA);
    render(ui(`/emr?patientId=pld05&roomId=${roomId}`));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent(`Room L&D 05 ${st}`));
    expect(screen.getByRole('button', { name: `L&D 05 ${st}` })).toHaveAttribute('aria-pressed', 'true');
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', roomId);
  });

  it('unverified stages: sidebar says so, the chart opens at chart level with a notice, no stage is offered or guessed; other charts work', async () => {
    signIn('school_admin', SA);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(6));
    const item = screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === 'pld06')!;
    expect(item.textContent).toContain('stages unverified');
    fireEvent.click(item);
    expect(await screen.findByTestId('emr-stages-unverified')).toHaveTextContent(/could not be verified.*L&D 06 B could not be found/i);
    expect(screen.queryByTestId('emr-stage-choices')).not.toBeInTheDocument();
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', 'none');
    expect(probe()).toHaveAttribute('data-writable', 'false');
    // an ordinary chart is still usable
    fireEvent.click(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === 'p201')!);
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Room 201'));
    expect(screen.queryByTestId('emr-stages-unverified')).not.toBeInTheDocument();
  });

  it('unverified stages + an explicit stage in the link (valid room of that chart): that stage opens, the notice stays', async () => {
    signIn('school_admin', SA);
    render(ui('/emr?roomId=4602'));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Room L&D 06 B'));
    expect(screen.getByTestId('emr-stages-unverified')).toBeInTheDocument();
    await openOrdersTab();
    expect(probe()).toHaveAttribute('data-room', '4602');
  });

  it('learner assignments are unchanged by stage resolution (no choices, no notice)', async () => {
    signIn('student', SA, 'learner-9');
    api.listPatientsForStudent.mockResolvedValue([P201]);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual(['p201']));
    expect(screen.queryByTestId('emr-stage-choices')).not.toBeInTheDocument();
    expect(screen.queryByTestId('emr-stages-unverified')).not.toBeInTheDocument();
  });
});

// A chart remount/focus restoration is not a fresh user tab activation.
describe('latest explicit chart tab survives loading and navigation', () => {
  const chooseTab = (name: string) => {
    const tab = screen.getByRole('tab', { name, exact: true });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
  };

  it.each(['/ehr', '/emr'])('%s keeps Notes after a patient switch, late vitals and stale tab focus', async path => {
    signIn('school_admin', SA);
    let finishVitals!: (rows: never[]) => void;
    const pendingVitals = new Promise<never[]>(resolve => { finishVitals = resolve; });
    api.listVitals.mockImplementation((id: string) => id === 'p205' ? pendingVitals : Promise.resolve([]));
    render(navUi(`${path}?patientId=p201&roomId=201&tab=vitals`));
    await waitFor(() => expect(header()).toHaveTextContent('MRN-p201'));
    expect(screen.getByRole('tab', { name: 'Vitals', exact: true })).toHaveAttribute('aria-selected', 'true');
    pickListed('p205');
    await waitFor(() => expect(header()).toHaveTextContent('MRN-p205'));
    chooseTab('Notes');
    // Mimic a late focus restoration from the old active tab, not a click/Enter.
    fireEvent.focus(screen.getByRole('tab', { name: 'Vitals', exact: true }));
    finishVitals([]);
    await waitFor(() => expect(screen.getByRole('tab', { name: 'Notes', exact: true })).toHaveAttribute('aria-selected', 'true'));
    expect(loc().get('tab')).toBe('notes');
    expect(loc().get('patientId')).toBe('p205');
    expect(header()).not.toHaveTextContent('MRN-p201');
  });

  it.each(['/ehr', '/emr'])('%s preserves explicit Notes through a delayed stage load and refresh', async path => {
    signIn('school_admin', SA);
    const view = render(navUi(`${path}?patientId=pld04&roomId=4401&tab=vitals`));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 A'));
    chooseTab('Notes');
    let finishDirectory!: (rows: Patient[]) => void;
    api.listPatientDirectory.mockImplementationOnce(() => new Promise<Patient[]>(resolve => { finishDirectory = resolve; }));
    click('L&D 04 B');
    expect(loc().get('tab')).toBe('notes');
    expect(screen.queryByTestId('emr-patient-header')).not.toBeInTheDocument();
    finishDirectory(DIRECTORY);
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    expect(screen.getByRole('tab', { name: 'Notes', exact: true })).toHaveAttribute('aria-selected', 'true');
    const address = screen.getByTestId('loc').textContent ?? '';
    view.unmount();
    render(navUi(`${path}${address}`));
    await waitFor(() => expect(header()).toHaveTextContent('Room L&D 04 B'));
    expect(screen.getByRole('tab', { name: 'Notes', exact: true })).toHaveAttribute('aria-selected', 'true');
    expect(loc().get('roomId')).toBe('4402');
  });

  it('Enter explicitly activates a focused tab but focus alone does not', async () => {
    signIn('school_admin', SA);
    render(navUi('/ehr?patientId=p201&roomId=201&tab=vitals'));
    await waitFor(() => expect(header()).toHaveTextContent('MRN-p201'));
    const notes = screen.getByRole('tab', { name: 'Notes', exact: true });
    fireEvent.focus(notes);
    expect(screen.getByRole('tab', { name: 'Vitals', exact: true })).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(notes, { key: 'Enter' });
    await waitFor(() => expect(notes).toHaveAttribute('aria-selected', 'true'));
    expect(loc().get('tab')).toBe('notes');
  });
});

it.each(['/ehr', '/emr'])('%s honors a new deep link after an explicit tab selection without reloading chart data', async path => {
  signIn('school_admin', SA);
  render(navUi(`${path}?patientId=p201&roomId=201&tab=vitals`));
  await waitFor(() => expect(header()).toHaveTextContent('MRN-p201'));
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Notes', exact: true }), { button: 0 });
  expect(loc().get('tab')).toBe('notes');
  const reads = api.listPatientDirectory.mock.calls.length;
  click('nav-imaging');
  await waitFor(() => expect(screen.getByRole('tab', { name: 'Imaging', exact: true })).toHaveAttribute('aria-selected', 'true'));
  expect(api.listPatientDirectory).toHaveBeenCalledTimes(reads);
  expect(header()).toHaveTextContent('MRN-p201');
});

it.each(['/ehr', '/emr'])('%s keeps the new chart target when Notes is activated in the same navigation batch', async path => {
  signIn('school_admin', SA);
  render(navUi(`${path}?patientId=p201&roomId=201&tab=vitals`));
  await waitFor(() => expect(header()).toHaveTextContent('MRN-p201'));
  const notes = screen.getByRole('tab', { name: 'Notes', exact: true });
  act(() => {
    pickListed('p205');
    fireEvent.mouseDown(notes, { button: 0 });
  });
  await waitFor(() => expect(header()).toHaveTextContent('MRN-p205'));
  expect(loc().get('patientId')).toBe('p205');
  expect(loc().get('tab')).toBe('notes');
  expect(screen.getByRole('tab', { name: 'Notes', exact: true })).toHaveAttribute('aria-selected', 'true');
});
