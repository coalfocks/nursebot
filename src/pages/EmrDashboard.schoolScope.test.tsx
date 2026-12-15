// Admin EMR school scope: list, search and chart opening (incl. direct links) for school admins use the SAME
// server-authorized directory as Admin > Patients (admin_list_school_patients). Synthetic data only.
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
vi.mock('../features/emr/components/OrdersManagement', () => ({ OrdersManagement: () => null }));
vi.mock('../features/emr/components/MedicationAdministrationRecord', () => ({ MedicationAdministrationRecord: () => null }));
vi.mock('../features/emr/components/ImagingStudies', () => ({ ImagingStudies: () => null }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

import EmrDashboard from './EmrDashboard';

const SA = 'school-a';
const SB = 'school-b';
const chart = (id: string, roomId: number, lastName: string, schoolId: string | null): Patient =>
  ({
    id, roomId, room: String(roomId), mrn: `MRN-${id}`, firstName: 'Synth', lastName, schoolId,
    dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], codeStatus: 'Full Code', attendingPhysician: 'Dr Synthetic',
  }) as Patient;
const A_OWN = chart('a-own', 501, 'Aown', SA);
const SHARED = chart('shared-1', 101, 'Shared', null);
const A_PRIV = chart('a-priv', 502, 'Aprivate', SA);
const B_OWN = chart('b-own', 601, 'Bown', SB);
const B_MARKER = chart('b-marker', 602, 'Bmarker', SB);
const ALL = [A_OWN, SHARED, A_PRIV, B_OWN, B_MARKER];
const DIRECTORY: Record<string, Patient[]> = { [SA]: [A_OWN, SHARED, A_PRIV], [SB]: [B_OWN, B_MARKER, SHARED] };
const ROOMS: Record<number, Record<string, unknown>> = {
  101: { id: 101, room_number: '101', patient_id: 'shared-1', school_id: SA, available_school_ids: [], is_active: true, school_name: 'School A' },
  501: { id: 501, room_number: '501', patient_id: 'a-own', school_id: SA, available_school_ids: null, is_active: true, school_name: 'School A' },
  602: { id: 602, room_number: '602', patient_id: 'b-marker', school_id: SB, available_school_ids: null, is_active: true, school_name: 'School B' },
  503: { id: 503, room_number: '503', patient_id: 'a-own', school_id: SA, available_school_ids: null, is_active: false, school_name: 'School A' },
};

const signIn = (role: string, schoolId: string | null, id = `${role}-${schoolId}`) => {
  auth.profile = { id, role, school_id: schoolId };
  auth.user = { id };
};
const ui = (url: string) => (
  <MemoryRouter initialEntries={[url]}>
    <EmrDashboard />
  </MemoryRouter>
);
const listed = () => screen.queryAllByTestId('emr-patient-item').map((el) => el.getAttribute('data-patient-id'));

beforeEach(() => {
  vi.resetAllMocks();
  auth.activeSchoolId = null;
  api.listPatients.mockResolvedValue(ALL);
  api.listPatientDirectory.mockImplementation(async (schoolId: string) => DIRECTORY[schoolId] ?? []);
  api.getRoomScope.mockImplementation(async (roomId: number) => ROOMS[roomId] ?? null);
  api.getPatient.mockImplementation(async (id: string) => ALL.find((p) => p.id === id) ?? null);
  api.getPatientByRoomId.mockImplementation(async (roomId: number) => {
    const pid = ROOMS[roomId]?.patient_id;
    const p = ALL.find((x) => x.id === pid);
    return p ? { ...p, roomId } : null;
  });
  api.listPatientsForStudent.mockResolvedValue([A_OWN]);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]);
  api.listFlowsheetVitals.mockResolvedValue([]);
});

describe('EMR school scope: school admin list and search = Admin > Patients directory', () => {
  it('school admin A lists only the server directory (own + shared), never school B charts', async () => {
    signIn('school_admin', SA);
    render(ui('/ehr'));
    await waitFor(() => expect(listed()).toHaveLength(3));
    expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']);
    expect(api.listPatientDirectory).toHaveBeenCalledWith(SA);
    expect(api.listPatients).not.toHaveBeenCalled();
  });

  it('school admin A search cannot find school B private marker chart', async () => {
    signIn('school_admin', SA);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toHaveLength(3));
    fireEvent.change(screen.getByPlaceholderText('Search patients...'), { target: { value: 'Bmarker' } });
    expect(listed()).toEqual([]);
    fireEvent.change(screen.getByPlaceholderText('Search patients...'), { target: { value: 'Shared' } });
    expect(listed()).toEqual(['shared-1']);
  });

  it('school admin B lists B own + shared, not A charts', async () => {
    signIn('school_admin', SB);
    render(ui('/rooms'));
    await waitFor(() => expect(listed()).toHaveLength(3));
    expect(listed()).toEqual(['b-own', 'b-marker', 'shared-1']);
  });

  it('fails closed when the directory cannot be loaded (no unscoped fallback)', async () => {
    signIn('school_admin', SA);
    api.listPatientDirectory.mockRejectedValue(new Error('PGRST202'));
    render(ui('/emr'));
    await waitFor(() => expect(screen.getByTestId('emr-open-message')).toHaveTextContent("Unable to load your school's patient directory"));
    expect(listed()).toEqual([]);
    expect(api.listPatients).not.toHaveBeenCalled();
  });
});

describe('EMR school scope: school admin direct links', () => {
  it.each([
    ['/emr?patientId=b-marker', 'other school private chart by patientId'],
    ['/emr?patientId=does-not-exist', 'unknown/deleted patient id'],
  ])('%s: not-available state, no chart body fetch (%s)', async (url) => {
    signIn('school_admin', SA);
    render(ui(url));
    await waitFor(() => expect(screen.getByTestId('emr-open-message')).toHaveTextContent('This chart is not available for your school'));
    expect(screen.queryByTestId('emr-patient-header')).not.toBeInTheDocument();
    expect(api.getPatient).not.toHaveBeenCalled();
    expect(api.getPatientByRoomId).not.toHaveBeenCalled();
    expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']);
  });

  it.each([
    ['/emr?roomId=602', 'other school private room'],
    ['/emr?roomId=602&patientId=b-marker', 'other school room + patient'],
    ['/emr?roomId=101&patientId=b-marker', 'visible room with a mismatched patient'],
    ['/emr?roomId=503', 'archived room'],
    ['/emr?roomId=999', 'room that does not exist'],
    ['/emr?roomId=abc', 'invalid room id'],
  ])('%s: not-available state, no chart body fetch (%s)', async (url) => {
    signIn('school_admin', SA);
    render(ui(url));
    await waitFor(() => expect(screen.getByTestId('emr-open-message')).toHaveTextContent('This chart is not available for your school'));
    expect(screen.queryByTestId('emr-patient-header')).not.toBeInTheDocument();
    expect(api.getPatientByRoomId).not.toHaveBeenCalled();
    expect(api.getPatient).not.toHaveBeenCalled();
  });

  it.each([
    ['/emr?patientId=shared-1', 'shared-1'],
    ['/emr?patientId=a-priv', 'a-priv'],
    ['/emr?roomId=101', 'shared-1'],
    ['/emr?roomId=501&patientId=a-own', 'a-own'],
  ])('%s opens the in-directory chart', async (url, id) => {
    signIn('school_admin', SA);
    render(ui(url));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent(`MRN-${id}`));
    expect(screen.queryByTestId('emr-open-message')).not.toBeInTheDocument();
    expect(api.getPatient).not.toHaveBeenCalled();
  });
});

describe('EMR school scope: school switch', () => {
  it('sign-out as admin A then in as admin B: no stale A list, even while B is loading', async () => {
    signIn('school_admin', SA);
    const view = render(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']));
    let release: () => void = () => {};
    api.listPatientDirectory.mockImplementationOnce(
      (schoolId: string) => new Promise<Patient[]>((resolve) => (release = () => resolve(DIRECTORY[schoolId]))),
    );
    signIn('school_admin', SB);
    view.rerender(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual([]));
    release();
    await waitFor(() => expect(listed()).toEqual(['b-own', 'b-marker', 'shared-1']));
  });

  it('a late response for the previous scope never replaces the current list', async () => {
    signIn('super_admin', null, 'sa-1');
    auth.activeSchoolId = SA;
    let releaseA: () => void = () => {};
    api.listPatientDirectory.mockImplementationOnce(
      (schoolId: string) => new Promise<Patient[]>((resolve) => (releaseA = () => resolve(DIRECTORY[schoolId]))),
    );
    const view = render(ui('/emr'));
    auth.activeSchoolId = SB;
    view.rerender(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual(['b-own', 'b-marker', 'shared-1']));
    releaseA();
    await new Promise((r) => setTimeout(r, 20));
    expect(listed()).toEqual(['b-own', 'b-marker', 'shared-1']);
  });
});

describe('EMR school scope: Super Admin, grading and learners unchanged', () => {
  it('Super Admin (all schools) keeps the full list and opens any chart by link', async () => {
    signIn('super_admin', null, 'sa-1');
    render(ui('/emr?patientId=b-marker'));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('MRN-b-marker'));
    expect(listed()).toHaveLength(5);
    expect(api.listPatientDirectory).not.toHaveBeenCalled();
  });

  it('Super Admin scoped to school A lists A directory but keeps direct-link access', async () => {
    signIn('super_admin', null, 'sa-1');
    auth.activeSchoolId = SA;
    render(ui('/emr?roomId=602'));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('MRN-b-marker'));
    expect(api.listPatientDirectory).toHaveBeenCalledWith(SA);
    expect(api.getRoomScope).not.toHaveBeenCalled();
  });

  it.each(['/emr?roomId=999', '/emr?patientId=does-not-exist'])(
    'Super Admin invalid link %s: clear message, list kept, no request loop',
    async (url) => {
      signIn('super_admin', null, 'sa-1');
      render(ui(url));
      await waitFor(() => expect(screen.getByTestId('emr-open-message')).toHaveTextContent('This chart link is invalid'));
      await new Promise((r) => setTimeout(r, 50));
      expect(listed()).toHaveLength(5);
      expect(api.getPatientByRoomId.mock.calls.length + api.getPatient.mock.calls.length).toBeLessThanOrEqual(3);
    },
  );

  it('school admin grading link (assignment scope) still opens a shared teaching chart', async () => {
    signIn('school_admin', SA);
    api.getMarAssignmentContext.mockResolvedValue({ assignmentId: 'asg-1', roomId: 101, patientId: 'shared-1', schoolId: SA });
    render(ui('/emr?assignmentId=asg-1&roomId=101&patientId=shared-1'));
    await waitFor(() => expect(screen.getByTestId('emr-patient-header')).toHaveTextContent('MRN-shared-1'));
    expect(api.getMarAssignmentContext).toHaveBeenCalledWith('asg-1', `school_admin-${SA}`, 'school_admin', SA, 101);
    expect(api.listPatientDirectory).not.toHaveBeenCalled();
  });

  it('learner list stays their assigned charts only', async () => {
    signIn('student', SA);
    render(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual(['a-own']));
    expect(api.listPatients).not.toHaveBeenCalled();
    expect(api.listPatientDirectory).not.toHaveBeenCalled();
  });
});
