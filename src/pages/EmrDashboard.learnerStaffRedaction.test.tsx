import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Patient, VitalSigns } from '../features/emr/lib/types';

// Learner/sandbox chart: the Notes delivery report hides staff identity and Recent Vitals omits the Collected row.
// Admin readers mask staff but keep the collection date. Synthetic names only.
const { api, auth, DELIVERY_NOTE } = vi.hoisted(() => ({
  DELIVERY_NOTE: [
    'Delivery Note: Maria Lopez delivered a viable female infant at 04:12, Apgars 8/9. EBL 300 mL.',
    'Delivering provider: Quill Ashgrove, CNM',
    'Nurse: Synthea Staffwell 04:20',
    'Pediatrics paged by Torvin Pelsing; questions to synthea.staffwell@example.test.',
    'Electronically signed by Morrow Vantly, MD on 12/14/2026 at 05:00',
  ].join('\n'),
  api: {
    listPatients: vi.fn(), listChartNotes: vi.fn(), listPatientDirectory: vi.fn(), getRoomScope: vi.fn(),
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
  const makeChain = (table: string) => {
    const chain: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'is', 'order', 'limit', 'in']) chain[m] = () => chain;
    chain.maybeSingle = async () =>
      table === 'rooms'
        ? { data: { id: 3102, room_number: '3102', emr_context: JSON.stringify({ delivery_note: DELIVERY_NOTE }), specialty_id: null, specialty_ids: null }, error: null }
        : { data: null, error: null };
    return chain;
  };
  return {
    supabase: {
      from: (table: string) => makeChain(table),
      rpc: async () => ({ data: null, error: null }),
      storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
      functions: { invoke: async () => ({ data: null, error: null }) },
    },
  };
});
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [], hasObgynSpecialty: () => true }));
vi.mock('../features/emr/monitoring/useEmrMonitoring', () => ({ useEmrMonitoring: () => ({ status: 'disabled' }) }));
vi.mock('../features/emr/monitoring/EmrMonitoringTab', () => ({ default: () => null }));
vi.mock('../features/emr/monitoring/OpenMonitorAction', () => ({ OpenMonitorAction: () => null }));
vi.mock('../lib/feedbackService', () => ({ generateFeedback: vi.fn() }));
vi.mock('../features/emr/components/LabResults', () => ({ LabResults: () => null }));
vi.mock('../features/emr/components/VitalSigns', () => ({ VitalSignsComponent: () => null }));
vi.mock('../features/emr/components/OrdersManagement', () => ({ OrdersManagement: () => null }));
vi.mock('../features/emr/components/MedicationAdministrationRecord', () => ({ MedicationAdministrationRecord: () => null }));
vi.mock('../features/emr/components/ImagingStudies', () => ({ ImagingStudies: () => null }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

import EmrDashboard from './EmrDashboard';

const PA = {
  id: 'pA', roomId: 3102, room: '3102', mrn: 'MRN-A', firstName: 'Maria', lastName: 'Lopez',
  dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], codeStatus: 'Full Code', attendingPhysician: 'Torvin Pelsing',
} as Patient;
const reading = {
  id: 'v1', patientId: 'pA', roomId: 3102, assignmentId: null, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z',
  oxygenSaturation: 94, heartRate: 80, version: 1,
} as VitalSigns;
const STAFF = ['Quill Ashgrove', 'Synthea Staffwell', 'Torvin Pelsing', 'synthea.staffwell@example.test', 'Morrow Vantly'];

const renderAs = async (role: string) => {
  auth.profile = { id: 'u-1', role, school_id: 'school-1' };
  auth.user = { id: 'u-1' };
  render(
    <MemoryRouter initialEntries={['/emr?assignmentId=asg-1&roomId=3102']}>
      <EmrDashboard />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByTestId('overview-vitals-spo2').textContent).toBe('94%'));
  expect(screen.queryByTestId('overview-delivery-note')).toBeNull();
  expect(screen.queryByText(/Maria Lopez delivered/)).toBeNull();
};
const readDelivery = async () => {
  fireEvent.mouseDown(screen.getByRole('tab', { name: 'Notes' }), { button: 0 });
  return (await screen.findByRole('region', {name:'Note text'})).textContent ?? '';
};

beforeEach(() => {
  vi.resetAllMocks();
  api.listChartNotes.mockResolvedValue([]);
  api.listPatients.mockResolvedValue([PA]);
  api.listPatientDirectory.mockImplementation(async (schoolId: string) => schoolId === 'school-1' ? [PA] : []);
  api.getRoomScope.mockResolvedValue({id:3102,patient_id:'pA',room_number:'3102',is_active:true,school_id:'school-1',available_school_ids:[]});
  api.listPatientsForStudent.mockResolvedValue([{ ...PA, assignmentId: 'asg-1' }]);
  // Learners and test users open the chart from an assignment link (the production route).
  api.getMarAssignmentContext.mockResolvedValue({ assignmentId: 'asg-1', patientId: 'pA', roomId: 3102, schoolId: 'school-1', status: 'in_progress', caseVersion: null });
  api.getPatientByRoomId.mockResolvedValue(PA);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([reading]);
  api.listFlowsheetVitals.mockResolvedValue([{ ...reading, previous: [], corrected: false }]);
});

describe('Learner/sandbox Overview: staff identity and Recent Vitals', () => {
  it.each(['student', 'test_user'])('%s: delivery note hides staff names/emails, keeps prose, patient name and times', async (role) => {
    await renderAs(role);
    const text = await readDelivery();
    for (const name of STAFF) expect(text).not.toContain(name);
    expect(text).toContain('Maria Lopez delivered a viable female infant at 04:12, Apgars 8/9. EBL 300 mL.');
    expect(text).toContain('Delivering provider: [staff]');
    expect(text).toContain('Nurse: [staff] 04:20');
    expect(text).toContain('Electronically signed by [staff] on 12/14/2026 at 05:00');
  });

  it.each(['student', 'test_user'])('%s: Recent Vitals omits the Collected row and keeps the readings', async (role) => {
    await renderAs(role);
    expect(screen.queryByTestId('overview-vitals-collected')).not.toBeInTheDocument();
    expect(screen.queryByText('Collected')).not.toBeInTheDocument();
    expect(screen.getByTestId('overview-vitals-hr').textContent).toBe('80 bpm');
  });

  it.each(['super_admin', 'school_admin'])('%s: delivery in Notes is masked and the Collected row is intact', async (role) => {
    await renderAs(role);
    expect(screen.getByTestId('overview-vitals-collected')).toHaveTextContent('Collected');
    expect(screen.getByTestId('overview-vitals-collected')).toHaveTextContent(new Date(reading.timestamp).toLocaleString());
    const delivered = await readDelivery();
    expect(delivered).toContain(DELIVERY_NOTE.split('\n')[0]);
    for (const name of STAFF) expect(delivered).not.toContain(name);
  });
});

describe('Notes deep links and teaching scope', () => {
  it.each(['super_admin','school_admin','test_user','student'])('opens the correct note reader for %s', async role => {
    auth.profile = { id: 'u-1', role, school_id:'school-1' };
    auth.user = { id: 'u-1' };
    const learner = role==='student'||role==='test_user';
    const attempt = learner?'asg-1':undefined;
    api.listChartNotes.mockResolvedValue([{
      id:'report', patientId:'pA',roomId:3102,assignmentId:attempt,type:'Progress',title:'Initial assessment',
      overrideScope: learner ? 'assignment' : 'room',
      content:'Patient reports new discomfort.',author:'Quill Ashgrove, CNM',signed:false,recordVersion:2,
    }]);
    render(<MemoryRouter initialEntries={['/emr?roomId=3102&tab=notes'+(learner?'&assignmentId=asg-1':'')]}><EmrDashboard /></MemoryRouter>);
    await screen.findByRole('tab',{name:'Progress (1)'});
    expect(screen.getByRole('tab',{name:'Notes'})).toHaveAttribute('aria-selected','true');
    expect(api.listChartNotes.mock.calls.every(([patient,id,room])=>patient==='pA'&&id===attempt&&room===3102)).toBe(true);
    if(role==='super_admin'){
      const control=screen.getByRole('button',{name:'Opening H&P'});
      expect(control).toBeEnabled();
      fireEvent.click(control);
      expect(screen.getByRole('option',{name:'Initial assessment · 3102 · v2'})).toHaveValue('report');
      expect(screen.getByRole('button',{name:'Publish opening H&P'})).toBeDisabled();
    }else{
      for(const name of ['Opening H&P','Opening nurse note','Generate AI Note','Edit','Sign'])
        expect(screen.queryByRole('button',{name})).toBeNull();
    }
  });
});
