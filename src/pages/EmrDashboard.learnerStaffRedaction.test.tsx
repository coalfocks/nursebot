import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Patient, VitalSigns } from '../features/emr/lib/types';

// Learner/sandbox chart: the Overview delivery note hides staff identity and Recent Vitals omits the Collected row.
// Admin views are unchanged. Synthetic names only.
const { api, auth, DELIVERY_NOTE } = vi.hoisted(() => ({
  DELIVERY_NOTE: [
    'Delivery Note: Maria Lopez delivered a viable female infant at 04:12, Apgars 8/9. EBL 300 mL.',
    'Delivering provider: Quill Ashgrove, CNM',
    'Nurse: Synthea Staffwell 04:20',
    'Pediatrics paged by Torvin Pelsing; questions to synthea.staffwell@example.test.',
    'Electronically signed by Morrow Vantly, MD on 12/14/2026 at 05:00',
  ].join('\n'),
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
vi.mock('../features/emr/components/ClinicalNotes', () => ({ ClinicalNotes: () => null }));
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
  await waitFor(() => expect(screen.getByTestId('overview-delivery-note')).toBeInTheDocument());
  await waitFor(() => expect(screen.getByTestId('overview-vitals-spo2').textContent).toBe('94%'));
  return screen.getByTestId('overview-delivery-note').textContent ?? '';
};

beforeEach(() => {
  vi.resetAllMocks();
  api.listPatients.mockResolvedValue([PA]);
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
    const text = await renderAs(role);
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

  it.each(['super_admin', 'school_admin'])('%s: delivery note and Collected row are unchanged', async (role) => {
    const text = await renderAs(role);
    expect(text).toBe(DELIVERY_NOTE);
    expect(screen.getByTestId('overview-vitals-collected')).toHaveTextContent('Collected');
    expect(screen.getByTestId('overview-vitals-collected')).toHaveTextContent(new Date(reading.timestamp).toLocaleString());
  });
});
