// Admin EMR room links: a chart linked only by rooms.patient_id opens with its room label and standing orders; a chart
// shared by several stages (L&D 04/05 A-C) offers explicit stage choices. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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
vi.mock('../features/emr/monitoring/useEmrMonitoring', () => ({ useEmrMonitoring: (id?: string) => ({ status: id ? 'enabled' : 'off', attemptId: id, source: {}, clock: {} }) }));
vi.mock('../features/emr/monitoring/EmrMonitoringTab', () => ({ default: (p: {attemptId:string}) => <div data-testid="monitor-attempt">{p.attemptId}</div> }));
vi.mock('../features/emr/monitoring/OpenMonitorAction', () => ({ OpenMonitorAction: () => null }));
vi.mock('../features/emr/components/ClinicalNotes', () => ({ ClinicalNotes: () => null }));
vi.mock('../features/emr/components/LabResults', () => ({ LabResults: () => null }));
vi.mock('../features/emr/components/VitalSigns', () => ({ VitalSignsComponent: (p: { assignmentId?: string }) => <div data-testid="vitals-attempt">{p.assignmentId}</div> }));
// Exposes what the Orders tab would be given: the exact room, no attempt, and the read-only decision.
vi.mock('../features/emr/components/OrdersManagement', () => ({
  OrdersManagement: ({ patient, assignmentId, orderAccess }: { patient: { id: string; roomId?: number | null }; assignmentId?: string; orderAccess: { allowed: boolean } }) => (
    <div data-testid="orders-probe" data-patient={patient.id} data-room={String(patient.roomId ?? 'none')} data-assignment={assignmentId ?? 'none'} data-writable={String(orderAccess.allowed)} />
  ),
}));
vi.mock('../features/emr/components/MedicationAdministrationRecord', () => ({ MedicationAdministrationRecord: (p: { assignmentId?: string }) => <div data-testid="mar-attempt">{p.assignmentId}</div> }));
vi.mock('../features/emr/components/ImagingStudies', () => ({ ImagingStudies: () => null }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

import EmrDashboard from './EmrDashboard';
import { LEARNER_PATIENT_BANNER_CLASS } from '../features/emr/learnerPatientBanner';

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

function StageHistoryControls() { const location=useLocation(); const navigate=useNavigate(); return <><div data-testid="url">{location.search}</div><button onClick={()=>navigate(-1)}>history back</button><button onClick={()=>navigate(1)}>history forward</button></>; }
const ui = (url: string) => (<MemoryRouter initialEntries={[url]}><StageHistoryControls /><EmrDashboard /></MemoryRouter>);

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


const STAGES: Patient[] = ['A','B','C'].map((st,i)=>base('same-chart','Synthetic05',{roomId:59+i,room:`L&D 05 ${st}`,assignmentId:`attempt-${st}`}));
beforeEach(()=>{
 auth.user={id:'learner'};auth.profile={id:'learner',role:'student',school_id:SA};
 api.listPatientsForStudent.mockImplementation(async (_id: string, options?: { pinnedAssignmentId?: string }) =>
  STAGES.slice(0,2).map(p=>p.roomId===60 && options?.pinnedAssignmentId==='completed-retry' ? {...p,assignmentId:'completed-retry'} : p));
 api.getMarAssignmentContext.mockImplementation(async (id:string,_u:string,_r:string,_s:string,room:number)=>({assignmentId:id,patientId:'same-chart',roomId:room,schoolId:SA,status:id==='completed-retry'?'completed':'in_progress',caseVersion:'version'}));
});
describe('learner exact stage/attempt navigation',()=>{
  it('preserves the short-height rule while compacting the patient header only on the monitor', async () => {
    render(ui('/emr?roomId=60&assignmentId=attempt-B&tab=orders'));
    await screen.findByTestId('orders-probe');
    const banner = () => screen.getByTestId('emr-patient-header');
    const openTab = (name: RegExp) => {
      const tab = screen.getByRole('tab', { name });
      fireEvent.mouseDown(tab, { button: 0 });
      fireEvent.click(tab);
    };
    expect(banner().className).toBe(LEARNER_PATIENT_BANNER_CLASS);
    openTab(/monitoring/i);
    await screen.findByTestId('monitor-attempt');
    expect(banner()).toHaveClass(...LEARNER_PATIENT_BANNER_CLASS.split(' '), 'lg:py-1.5');
    expect(banner()).not.toHaveClass('chart-summary');
    openTab(/vitals/i);
    await screen.findByTestId('vitals-attempt');
    expect(banner().className).toBe(LEARNER_PATIENT_BANNER_CLASS);
  });

 it.each(['student','test_user'])('%s lists released A/B separately and pins selection in address, Orders and monitor',async role=>{
  auth.profile={...auth.profile,role};render(ui('/emr?tab=orders'));
  await screen.findByTestId('orders-probe');expect(screen.getAllByTestId('emr-patient-item')).toHaveLength(2);
  fireEvent.click(screen.getAllByTestId('emr-patient-item')[1]);
  await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','attempt-B'));
  expect(screen.getByTestId('url').textContent).toContain('assignmentId=attempt-B');
  expect(screen.getByTestId('url').textContent).toContain('roomId=60');
  expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-room','60');
  expect(screen.queryByText('Room L&D 05 C')).not.toBeInTheDocument();
 });
 it('refresh-equivalent direct link and Back/Forward preserve exact attempt',async()=>{
  render(ui('/emr?patientId=same-chart&roomId=60&assignmentId=attempt-B&tab=orders'));
  await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','attempt-B'));
  fireEvent.click(screen.getAllByTestId('emr-patient-item')[0]);
  await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','attempt-A'));
  fireEvent.click(screen.getByText('history back'));
  await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','attempt-B'));
  fireEvent.click(screen.getByText('history forward'));
  await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','attempt-A'));
 });
 it('completed retry link remains pinned and read-only with sibling stages available',async()=>{
  render(ui('/emr?roomId=60&assignmentId=completed-retry&tab=orders'));
  await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','completed-retry'));
  await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-writable','false'));
  expect(screen.getAllByTestId('emr-patient-item')).toHaveLength(2);
 });
 it('future/unowned assignment link never opens a chart',async()=>{
  render(ui('/emr?roomId=61&assignmentId=future-C&tab=orders'));
  await waitFor(()=>expect(api.listPatientsForStudent).toHaveBeenCalled());
  expect(screen.queryByTestId('orders-probe')).not.toBeInTheDocument();
  expect(api.getMarAssignmentContext).not.toHaveBeenCalled();
 });
});

it('monitor, MAR, vitals and Orders all receive the selected exact stage attempt',async()=>{
 render(ui('/emr?roomId=60&assignmentId=attempt-B&tab=orders'));
 await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','attempt-B'));
 for(const [name,id] of [[/MAR/i,'mar-attempt'],[/Vitals/i,'vitals-attempt'],[/Monitoring/i,'monitor-attempt']] as const){
  const tab=screen.getByRole('tab',{name});fireEvent.mouseDown(tab,{button:0});fireEvent.click(tab);
  await waitFor(()=>expect(screen.getByTestId(id)).toHaveTextContent('attempt-B'));
 }
});

it('pins the initial stage in the address, without adding an extra Back entry',async()=>{
 render(ui('/emr?tab=orders'));
 await waitFor(()=>expect(screen.getByTestId('orders-probe')).toHaveAttribute('data-assignment','attempt-A'));
 expect(screen.getByTestId('url')).toHaveTextContent('assignmentId=attempt-A');
});
