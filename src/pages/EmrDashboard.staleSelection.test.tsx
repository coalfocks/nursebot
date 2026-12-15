// EMR stale chart selection: every directory / chart / denial read is tied to the chart context (account, role,
// school scope, link params). Late reads from a superseded context are ignored; the old chart never stays visible
// while the next one loads; conflicting links are rejected. Controllable deferred promises, synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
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


type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
/** Next call of `fn` returns a promise the test settles. */
const hold = <T,>(fn: ReturnType<typeof vi.fn>) => {
  const d = deferred<T>();
  fn.mockImplementationOnce(() => d.promise);
  return d;
};
const flush = () => act(async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
});

const signIn = (role: string, schoolId: string | null, id = `${role}-${schoolId}`) => {
  auth.profile = { id, role, school_id: schoolId };
  auth.user = { id };
};
const signOut = () => {
  auth.profile = null;
  auth.user = null;
};
let nav: (to: string) => void = () => {};
function NavProbe() {
  const navigate = useNavigate();
  nav = (to) => navigate(to);
  return null;
}
const ui = (url: string) => (
  <MemoryRouter initialEntries={[url]}>
    <NavProbe />
    <EmrDashboard />
  </MemoryRouter>
);
const go = (to: string) => act(async () => nav(to));
const listed = () => screen.queryAllByTestId('emr-patient-item').map((el) => el.getAttribute('data-patient-id'));
const header = () => screen.queryByTestId('emr-patient-header')?.textContent ?? null;
const message = () => screen.queryByTestId('emr-open-message')?.textContent ?? null;
const expectOpen = (id: string) => {
  expect(header()).toContain(`MRN-${id}`);
  expect(message()).toBeNull();
};
const expectNothingOpen = () => expect(header()).toBeNull();

// Grading (assignment) links: A = admin A's learner on room 501 (a-own); B = shared teaching chart room 101.
const GRADE_A = '/emr?assignmentId=asg-a&roomId=501&patientId=a-own';
const GRADE_B = '/emr?assignmentId=asg-b&roomId=101&patientId=shared-1';
const SCOPES: Record<string, Record<string, unknown>> = {
  'learner-b': { assignmentId: 'learner-b', roomId: B_OWN.roomId, patientId: B_OWN.id, schoolId: SB, status: 'completed', caseVersion: null },
  'asg-a': { assignmentId: 'asg-a', roomId: 501, patientId: 'a-own', schoolId: SA, status: 'completed', caseVersion: null },
  'asg-b': { assignmentId: 'asg-b', roomId: 101, patientId: 'shared-1', schoolId: SA, status: 'completed', caseVersion: null },
};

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
  api.getMarAssignmentContext.mockImplementation(async (id: string) => SCOPES[id] ?? null);
  api.listPatientsForStudent.mockResolvedValue([{ ...A_OWN, assignmentId: 'asg-a' }]);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]);
  api.listFlowsheetVitals.mockResolvedValue([]);
});

describe('(a) open grading case B before case A returns', () => {
  it.each([
    ['A-late success', (d: Deferred<unknown>) => d.resolve(SCOPES['asg-a'])],
    ['A-late denial', (d: Deferred<unknown>) => d.resolve(null)],
    ['A-late error', (d: Deferred<unknown>) => d.reject(new Error('synthetic network error'))],
  ])('B stays selected when A settles after B (%s)', async (_label, settleA) => {
    signIn('school_admin', SA);
    const a = hold(api.getMarAssignmentContext);
    render(ui(GRADE_A));
    await go(GRADE_B);
    await waitFor(() => expectOpen('shared-1'));
    await act(async () => settleA(a));
    await flush();
    expectOpen('shared-1');
    expect(listed()).toEqual(['shared-1']);
  });

  it.each([
    ['A-late success', (d: Deferred<unknown>) => d.resolve(SCOPES['asg-a'])],
    ['A-late denial', (d: Deferred<unknown>) => d.resolve(null)],
    ['A-late error', (d: Deferred<unknown>) => d.reject(new Error('synthetic network error'))],
  ])('B wins when A settles first, while B is still loading (%s)', async (_label, settleA) => {
    signIn('school_admin', SA);
    const a = hold(api.getMarAssignmentContext);
    render(ui(GRADE_A));
    const b = hold(api.getMarAssignmentContext);
    await go(GRADE_B);
    await act(async () => settleA(a));
    await flush();
    expectNothingOpen();
    expect(listed()).toEqual([]);
    expect(message()).not.toContain('not authorized');
    await act(async () => b.resolve(SCOPES['asg-b']));
    await waitFor(() => expectOpen('shared-1'));
    expect(listed()).toEqual(['shared-1']);
  });

  it('the previous chart is not visible while the next grading case loads', async () => {
    signIn('school_admin', SA);
    render(ui(GRADE_A));
    await waitFor(() => expectOpen('a-own'));
    const b = hold(api.getMarAssignmentContext);
    await go(GRADE_B);
    expectNothingOpen();
    expect(listed()).toEqual([]);
    await act(async () => b.resolve(SCOPES['asg-b']));
    await waitFor(() => expectOpen('shared-1'));
  });
});

describe('(b) Super Admin -> school admin with an old in-flight read', () => {
  it('late Super Admin full list is ignored; sidebar shows only the school directory', async () => {
    signIn('super_admin', null, 'acct-1');
    const all = hold<Patient[]>(api.listPatients);
    const view = render(ui('/emr'));
    signIn('school_admin', SA, 'acct-1');
    view.rerender(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']));
    await act(async () => all.resolve(ALL));
    await flush();
    expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']);
  });

  it('late Super Admin direct-link chart read (B marker) never lands in the school admin view', async () => {
    signIn('super_admin', null, 'acct-1');
    const marker = hold<Patient | null>(api.getPatientByRoomId);
    const view = render(ui('/emr?roomId=602&patientId=b-marker'));
    signIn('school_admin', SA, 'acct-1');
    view.rerender(ui('/emr?roomId=602&patientId=b-marker'));
    await waitFor(() => expect(message()).toContain('This chart is not available for your school'));
    await act(async () => marker.resolve({ ...B_MARKER, roomId: 602 }));
    await flush();
    expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']);
    expectNothingOpen();
    expect(message()).toContain('This chart is not available for your school');
  });

  it('late learner list read is ignored after the account becomes a school admin', async () => {
    signIn('student', SB, 'acct-2');
    const own = hold<Patient[]>(api.listPatientsForStudent);
    const view = render(ui('/emr'));
    signIn('school_admin', SA, 'acct-2');
    view.rerender(ui('/emr'));
    await waitFor(() => expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']));
    await act(async () => own.resolve([B_OWN]));
    await flush();
    expect(listed()).toEqual(['a-own', 'shared-1', 'a-priv']);
  });
});

describe('(c) sign-out / sign-in as another account with a read in flight', () => {
  it('signing out clears the list and chart at once', async () => {
    signIn('school_admin', SA);
    const view = render(ui('/emr'));
    await waitFor(() => expectOpen('a-own'));
    signOut();
    view.rerender(ui('/emr'));
    expect(listed()).toEqual([]);
    expectNothingOpen();
  });

  it("learner 1's late list never shows for learner 2", async () => {
    signIn('student', SA, 'learner-1');
    const first = hold<Patient[]>(api.listPatientsForStudent);
    const view = render(ui('/emr'));
    signOut();
    view.rerender(ui('/emr'));
    signIn('student', SB, 'learner-2');
    api.listPatientsForStudent.mockResolvedValueOnce([{ ...B_OWN, assignmentId: 'learner-b' }]);
    view.rerender(ui('/emr'));
    await waitFor(() => expectOpen('b-own'));
    await act(async () => first.resolve([A_OWN, A_PRIV]));
    await flush();
    expect(listed()).toEqual(['b-own']);
    expectOpen('b-own');
  });

  it("admin A's late grading read never opens A's chart for admin B", async () => {
    signIn('school_admin', SA, 'admin-a');
    const a = hold(api.getMarAssignmentContext);
    const view = render(ui(GRADE_A));
    signOut();
    view.rerender(ui(GRADE_A));
    // admin B is not authorized for admin A's learner assignment
    api.getMarAssignmentContext.mockImplementation(async (id: string, userId: string) => (userId === 'admin-b' ? null : SCOPES[id]));
    signIn('school_admin', SB, 'admin-b');
    view.rerender(ui(GRADE_A));
    await waitFor(() => expect(message()).toContain('not authorized for the requested room and patient'));
    await act(async () => a.resolve(SCOPES['asg-a']));
    await flush();
    expectNothingOpen();
    expect(listed()).toEqual([]);
    expect(message()).toContain('not authorized for the requested room and patient');
  });

  it("admin A's late denial does not replace admin B's opened chart", async () => {
    signIn('school_admin', SA, 'admin-a');
    const a = hold(api.getMarAssignmentContext);
    const view = render(ui(GRADE_B));
    signOut();
    view.rerender(ui(GRADE_B));
    signIn('school_admin', SB, 'admin-b');
    view.rerender(ui(GRADE_B));
    await waitFor(() => expectOpen('shared-1'));
    await act(async () => a.resolve(null));
    await flush();
    expectOpen('shared-1');
  });
});

describe('(d) Super Admin school scope change', () => {
  it('late list for the previous scope is ignored and never shown while the new scope loads', async () => {
    signIn('super_admin', null);
    auth.activeSchoolId = SA;
    const aDir = hold<Patient[]>(api.listPatientDirectory);
    const view = render(ui('/emr'));
    auth.activeSchoolId = SB;
    const bDir = hold<Patient[]>(api.listPatientDirectory);
    view.rerender(ui('/emr'));
    await act(async () => aDir.resolve(DIRECTORY[SA]));
    await flush();
    expect(listed()).toEqual([]);
    expectNothingOpen();
    await act(async () => bDir.resolve(DIRECTORY[SB]));
    await waitFor(() => expect(listed()).toEqual(['b-own', 'b-marker', 'shared-1']));
    expectOpen('b-own');
  });

  it('switching scope with a chart open clears it at once', async () => {
    signIn('super_admin', null);
    auth.activeSchoolId = SA;
    const view = render(ui('/emr'));
    await waitFor(() => expectOpen('a-own'));
    auth.activeSchoolId = SB;
    hold<Patient[]>(api.listPatientDirectory);
    view.rerender(ui('/emr'));
    expect(listed()).toEqual([]);
    expectNothingOpen();
  });
});

describe('(e) empty list clears prior charts', () => {
  it('a reload that returns no charts drops the previously open chart', async () => {
    signIn('school_admin', SA);
    render(ui('/emr?patientId=a-priv'));
    await waitFor(() => expectOpen('a-priv'));
    api.listPatientDirectory.mockResolvedValue([]);
    await go('/emr');
    await flush();
    expect(listed()).toEqual([]);
    expectNothingOpen();
  });

  it('Super Admin scope with an empty directory shows no chart', async () => {
    signIn('super_admin', null);
    const view = render(ui('/emr'));
    await waitFor(() => expectOpen('a-own'));
    auth.activeSchoolId = 'school-empty';
    view.rerender(ui('/emr'));
    await flush();
    expect(listed()).toEqual([]);
    expectNothingOpen();
  });
});

describe('(f) ambiguous / conflicting links are rejected; agreeing links and tabs keep working', () => {
  it.each([
    ['school_admin', SA, '/emr?patientId=a-own&patientId=a-priv', 'This chart is not available for your school'],
    ['school_admin', SA, '/emr?roomId=501&roomId=101', 'This chart is not available for your school'],
    ['school_admin', SA, '/emr?roomId=501abc', 'This chart is not available for your school'],
    ['super_admin', null, '/emr?roomId=501abc', 'This chart link is invalid'],
    ['super_admin', null, '/emr?patientId=a-own&patientId=b-marker', 'This chart link is invalid'],
    ['super_admin', null, '/emr?roomId=602&patientId=a-own', 'This chart link is invalid'],
    ['super_admin', null, '/emr?assignmentId=asg-a&patientId=a-own', 'missing its authorized room scope'],
    ['school_admin', SA, '/emr?assignmentId=asg-a&roomId=501&roomId=503', 'not available'],
  ])('%s %s %s: rejected, no chart opened', async (role, school, url, text) => {
    signIn(role, school);
    render(ui(url));
    await waitFor(() => expect(message()).toContain(text));
    await flush();
    expectNothingOpen();
    expect(message()).toContain(text);
  });

  it('assignment whose server scope names another room than the link is rejected', async () => {
    signIn('school_admin', SA);
    api.getMarAssignmentContext.mockResolvedValue({ ...SCOPES['asg-a'], roomId: 503 });
    render(ui(GRADE_A));
    await waitFor(() => expect(message()).toContain('not authorized for the requested room and patient'));
    expectNothingOpen();
  });

  it('learner link by patient only that matches two assigned rooms is rejected', async () => {
    signIn('student', SA);
    api.listPatientsForStudent.mockResolvedValue([A_OWN, { ...A_OWN, roomId: 503, room: '503' }]);
    render(ui('/emr?patientId=a-own'));
    await waitFor(() => expect(message()).toContain('not authorized for your assignment'));
    expectNothingOpen();
  });

  it.each([
    ['school_admin', SA, '/emr?roomId=501&patientId=a-own', 'a-own'],
    ['super_admin', null, '/emr?roomId=602&patientId=b-marker', 'b-marker'],
    ['school_admin', SA, GRADE_A, 'a-own'],
    ['student', SA, '/emr?roomId=501&patientId=a-own', 'a-own'],
  ])('%s %s %s: agreeing link opens', async (role, school, url, id) => {
    signIn(role, school);
    render(ui(url));
    await waitFor(() => expectOpen(id));
  });

  it('tab changes inside an open chart do not reload, clear or re-check the link', async () => {
    signIn('school_admin', SA);
    render(ui('/emr?roomId=501&patientId=a-own'));
    await waitFor(() => expectOpen('a-own'));
    await flush();
    const reads = () => [api.listPatientDirectory, api.getRoomScope, api.getPatientByRoomId].map((f) => f.mock.calls.length);
    const before = reads();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Orders/ }));
    await go('/emr?roomId=501&patientId=a-own&tab=labs');
    await flush();
    expectOpen('a-own');
    expect(reads()).toEqual(before);
  });
});

describe('(g) rapid A -> B -> A', () => {
  it('only the latest A applies; late B success and late first-A denial are ignored', async () => {
    signIn('school_admin', SA);
    const a1 = hold(api.getMarAssignmentContext);
    render(ui(GRADE_A));
    const b = hold(api.getMarAssignmentContext);
    await go(GRADE_B);
    const a2 = hold(api.getMarAssignmentContext);
    await go(GRADE_A);
    await act(async () => a2.resolve(SCOPES['asg-a']));
    await waitFor(() => expectOpen('a-own'));
    await act(async () => b.resolve(SCOPES['asg-b']));
    await act(async () => a1.resolve(null));
    await flush();
    expectOpen('a-own');
    expect(listed()).toEqual(['a-own']);
  });

  it('first A resolving after the second A started does not apply twice or flash a denial', async () => {
    signIn('school_admin', SA);
    const a1 = hold(api.getMarAssignmentContext);
    render(ui(GRADE_A));
    await go(GRADE_B);
    await waitFor(() => expectOpen('shared-1'));
    const a2 = hold(api.getMarAssignmentContext);
    await go(GRADE_A);
    await act(async () => a1.reject(new Error('synthetic late error')));
    await flush();
    expectNothingOpen();
    expect(message() ?? '').not.toContain('not authorized');
    await act(async () => a2.resolve(SCOPES['asg-a']));
    await waitFor(() => expectOpen('a-own'));
  });
});
