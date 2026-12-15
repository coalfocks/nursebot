// PR 95 (Connor): the Orders tab gets ONE order write decision from the dashboard: school admins never, learners/test users
// only on their own verified ACTIVE attempt, Super Admin authoring as before. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Patient, VitalSigns } from '../features/emr/lib/types';

const { api, auth, DELIVERY_NOTE, seen } = vi.hoisted(() => ({
  seen: [] as unknown[],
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
vi.mock('../features/emr/components/OrdersManagement', () => ({ OrdersManagement: (props: Record<string, unknown>) => { seen.push(props.orderAccess); return null; } }));

import EmrDashboard from './EmrDashboard';

const PA = {
  id: 'pA', roomId: 3102, room: '3102', mrn: 'MRN-A', firstName: 'Maria', lastName: 'Lopez',
  dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], codeStatus: 'Full Code', attendingPhysician: 'Synthetic Attending',
} as Patient;
const reading = {
  id: 'v1', patientId: 'pA', roomId: 3102, assignmentId: null, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z',
  oxygenSaturation: 94, heartRate: 80, version: 1,
} as VitalSigns;

const last = () => seen[seen.length - 1] as Record<string, unknown> | undefined;
const renderAs = async (role: string, link = '/emr?assignmentId=asg-1&roomId=3102&tab=orders') => {
  auth.profile = { id: 'u-1', role, school_id: 'school-1' };
  auth.user = { id: 'u-1' };
  render(
    <MemoryRouter initialEntries={[link]}>
      <EmrDashboard />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('Lopez, Maria'));
  await waitFor(() => expect(seen.length).toBeGreaterThan(0));
};

beforeEach(() => {
  vi.resetAllMocks();
  seen.length = 0;
  api.listPatients.mockResolvedValue([PA]);
  api.listPatientsForStudent.mockResolvedValue([PA]);
  api.getMarAssignmentContext.mockResolvedValue({ assignmentId: 'asg-1', patientId: 'pA', roomId: 3102, status: 'in_progress', schoolId: 'school-1', caseVersion: null });
  api.getPatientByRoomId.mockResolvedValue(PA);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([reading]);
  api.listFlowsheetVitals.mockResolvedValue([{ ...reading, previous: [], corrected: false }]);
});

describe('EMR Orders tab: one order write decision from the dashboard', () => {
  it('school admin grading link: refused (school_admin) even though the attempt is active', async () => {
    await renderAs('school_admin');
    await waitFor(() => expect(last()).toMatchObject({ allowed: false, reason: 'school_admin' }));
    expect(seen.every((a) => (a as { allowed?: boolean } | undefined)?.allowed === false)).toBe(true);
  });

  it.each(['student', 'test_user'])('%s own ACTIVE attempt: allowed, scoped to the attempt; never allowed before it is verified', async (role) => {
    await renderAs(role);
    await waitFor(() => expect(last()).toMatchObject({ allowed: true, mode: 'attempt', assignmentId: 'asg-1', patientId: 'pA', roomId: 3102 }));
    expect(seen[0]).toMatchObject({ allowed: false, reason: 'attempt_unresolved' });
  });

  it('learner completed attempt: refused (attempt_read_only)', async () => {
    api.getMarAssignmentContext.mockResolvedValue({ assignmentId: 'asg-1', patientId: 'pA', roomId: 3102, status: 'completed', schoolId: 'school-1', caseVersion: null });
    await renderAs('student');
    await waitFor(() => expect(last()).toMatchObject({ allowed: false, reason: 'attempt_read_only' }));
    expect(seen.some((a) => (a as { allowed?: boolean }).allowed)).toBe(false);
  });

  // An unverified attempt (read returns nothing = not this learner's, or still pending) never opens an order writer:
  // either the chart does not open at all (no Orders tab) or the Orders tab gets a refusal.
  it.each([
    ['not verified as theirs (read returns nothing)', () => api.getMarAssignmentContext.mockResolvedValue(null)],
    ['still loading (read pending)', () => api.getMarAssignmentContext.mockReturnValue(new Promise(() => {}))],
  ] as const)('learner attempt %s: never allowed', async (_l, arrange) => {
    arrange();
    auth.profile = { id: 'u-1', role: 'student', school_id: 'school-1' };
    auth.user = { id: 'u-1' };
    render(
      <MemoryRouter initialEntries={['/emr?assignmentId=asg-1&roomId=3102&tab=orders']}>
        <EmrDashboard />
      </MemoryRouter>,
    );
    await waitFor(() => expect(api.getMarAssignmentContext).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.some((a) => (a as { allowed?: boolean }).allowed)).toBe(false);
    for (const a of seen) expect(a).toMatchObject({ allowed: false, reason: 'attempt_unresolved' });
  });

  it('Super Admin: authoring allowed (baseline, no attempt)', async () => {
    await renderAs('super_admin', '/emr?roomId=3102&tab=orders');
    await waitFor(() => expect(last()).toMatchObject({ allowed: true, mode: 'author', assignmentId: null }));
  });
});
