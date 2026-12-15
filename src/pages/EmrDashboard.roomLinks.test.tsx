// Admin EMR room links: a chart linked only by rooms.patient_id opens with its room label and standing orders; a chart
// shared by several stages (L&D 04/05 A-C) offers explicit stage choices. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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
const DIRECTORY = [P201, P205, LD04, LD05, UNLINKED];
const ROOMS: Record<number, Record<string, unknown>> = Object.fromEntries([
  [201, 'p201', '201'], [205, 'p205', '205'],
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
    await waitFor(() => expect(listed()).toHaveLength(5));
    const text = (id: string) => screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === id)!.textContent;
    expect(text('p201')).toContain('Room 201');
    expect(text('pld04')).toContain('L&D 04 A / L&D 04 B / L&D 04 C');
    expect(text('punlinked')).toContain('Synthetic Service');
    search('205'); expect(listed()).toEqual(['p205']);
    search('l&d 05 b'); expect(listed()).toEqual(['pld05']);
    search('L&D 04'); expect(listed()).toEqual(['pld04']);
    search('l&d'); expect(listed()).toEqual(['pld04', 'pld05']);
  });

  it.each([['p201', '201', 201], ['p205', '205', 205]])('opening %s (room %s) opens exactly room %i with its standing orders, read-only, no attempt', async (id, label, roomId) => {
    signIn('school_admin', SA);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(5));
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
    await waitFor(() => expect(listed()).toHaveLength(5));
    fireEvent.click(screen.getAllByTestId('emr-patient-item').find((el) => el.getAttribute('data-patient-id') === id)!);
    const group = await screen.findByTestId('emr-stage-choices');
    expect(group).toHaveTextContent(/choose a stage/i);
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
    await waitFor(() => expect(listed()).toHaveLength(5));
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
