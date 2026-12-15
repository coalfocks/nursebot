// EMR per-chart UI state: unsaved drafts, added custom sections, edit controls and open dialogs belong to one chart
// identity (account, role, school scope, link, patient, room/stage, attempt). Any identity change clears them BEFORE
// the next chart is painted; returning to a chart never resurrects its old drafts; same-chart tab switches keep them.
// A late direct-link resolution never overrides the user's later sidebar choice. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useLayoutEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Patient } from '../features/emr/lib/types';

const { api, auth, commits } = vi.hoisted(() => ({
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
  // DOM snapshot taken in a layout effect at every commit of the chart (before paint).
  commits: [] as { header: string | null; inputs: string[]; text: string }[],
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
// Rendered inside the Overview header on every render of the chart: records the DOM at each commit (pre-paint).
vi.mock('../features/emr/monitoring/OpenMonitorAction', () => ({
  OpenMonitorAction: function CommitProbe() {
    useLayoutEffect(() => {
      commits.push({
        header: document.querySelector('[data-testid="emr-patient-header"]')?.textContent ?? null,
        inputs: Array.from(document.querySelectorAll('input, textarea')).map((el) => (el as HTMLInputElement).value),
        text: document.body.textContent ?? '',
      });
    });
    return null;
  },
}));
// Tab components stand in with a local draft + dialog, like the real ones (lab/notes/order/MAR forms).
vi.mock('../features/emr/components/ClinicalNotes', async () => ({ ClinicalNotes: (await import('./chartDraftProbe.testkit')).probe('notes') }));
vi.mock('../features/emr/components/LabResults', async () => ({ LabResults: (await import('./chartDraftProbe.testkit')).probe('labs') }));
vi.mock('../features/emr/components/VitalSigns', async () => ({ VitalSignsComponent: (await import('./chartDraftProbe.testkit')).probe('vitals') }));
vi.mock('../features/emr/components/OrdersManagement', async () => ({ OrdersManagement: (await import('./chartDraftProbe.testkit')).probe('orders') }));
vi.mock('../features/emr/components/MedicationAdministrationRecord', async () => ({
  MedicationAdministrationRecord: (await import('./chartDraftProbe.testkit')).probe('mar'),
}));
vi.mock('../features/emr/components/ImagingStudies', async () => ({ ImagingStudies: (await import('./chartDraftProbe.testkit')).probe('imaging') }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <div>{children}</div> }));

import EmrDashboard from './EmrDashboard';

const SA = 'school-a';
const SB = 'school-b';
const chart = (id: string, roomId: number, firstName: string, schoolId: string | null, extra: Partial<Patient> = {}): Patient =>
  ({
    id, roomId, room: String(roomId), mrn: `MRN-${id}`, firstName, lastName: `Last${id}`, schoolId,
    dateOfBirth: '2000-01-01', gender: 'Female', allergies: [], codeStatus: 'Full Code', attendingPhysician: 'Dr Synthetic',
    intakeOutput: { intake: { iv: '100', oral: '', other: '' }, output: { urine: '', stool: '', other: '' }, notes: '' },
    ...extra,
  }) as Patient;
// T-201 / T-205 (Connor's repro charts) are synthetic stand-ins.
const T201 = chart('t-201', 201, 'Alpha', SA, {
  customOverviewSections: [{ id: 'sec-201', title: 'Section201', type: 'text', content: 'Detail text for 201' }],
});
const T205 = chart('t-205', 205, 'Bravo', SA);
const T207 = chart('t-207', 207, 'Charlie', SB);
const ALL = [T201, T205, T207];
const DIRECTORY: Record<string, Patient[]> = { [SA]: [T201, T205], [SB]: [T207, T205] };
const MED = { id: 'med-1', category: 'Medication', status: 'Active', orderName: 'Synthmed', patientId: 't-201' };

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
const hold = <T,>(fn: ReturnType<typeof vi.fn>) => {
  const d = deferred<T>();
  fn.mockImplementationOnce(() => d.promise);
  return d;
};
/** Every call of `fn` (including effect re-runs) waits on one promise the test settles. */
const holdAll = <T,>(fn: ReturnType<typeof vi.fn>) => {
  const d = deferred<T>();
  fn.mockImplementation(() => d.promise);
  return d;
};
const flush = () => act(async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
});
const signIn = (role: string, schoolId: string | null, id = `${role}-${schoolId}`) => {
  auth.profile = { id, role, school_id: schoolId };
  auth.user = { id };
};
const ui = (url: string) => (
  <MemoryRouter initialEntries={[url]}>
    <EmrDashboard />
  </MemoryRouter>
);
const header = () => screen.queryByTestId('emr-patient-header')?.textContent ?? null;
const expectOpen = (id: string) => expect(header()).toContain(`MRN-${id}`);
const pick = (id: string) =>
  act(async () => {
    fireEvent.click(document.querySelector(`[data-testid="emr-patient-item"][data-patient-id="${id}"]`) as Element);
  });
const labInput = () => screen.queryByPlaceholderText('Lab name') as HTMLInputElement | null;
const typeLab = (value: string) => fireEvent.change(labInput() as HTMLInputElement, { target: { value } });
const clickText = (text: string) => act(async () => {
  fireEvent.click(screen.getByText(text));
});
const clickButton = (name: string) => act(async () => {
  fireEvent.click(screen.getByRole('button', { name }));
});
const tab = (name: string) => act(async () => {
  const trigger = screen.getByRole('tab', { name });
  fireEvent.mouseDown(trigger, { button: 0 });
  fireEvent.click(trigger);
});
const anyInputHas = (value: string) => Array.from(document.querySelectorAll('input, textarea')).some((el) => (el as HTMLInputElement).value === value);
const openSuper = async (url = '/emr') => {
  signIn('super_admin', null);
  const view = render(ui(url));
  await waitFor(() => expectOpen('t-201'));
  await flush();
  return view;
};
/** Type a lab name (unsubmitted) and add a custom section on the open chart: Connor's repro steps. */
const makeDrafts = async () => {
  await act(async () => typeLab('Troponin-201-draft'));
  await clickText('Add custom section');
  await clickText('Add section');
  const title = document.querySelector('input[placeholder="Fetal Tracing"]') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(title, { target: { value: 'Unsaved-201-section' } });
  });
  expect(screen.getByText('Save sections')).toBeTruthy();
  expect(anyInputHas('Troponin-201-draft')).toBe(true);
};
const expectNoDrafts = () => {
  expect(anyInputHas('Troponin-201-draft')).toBe(false);
  expect(anyInputHas('Unsaved-201-section')).toBe(false);
  expect(screen.queryByText('Save sections')).toBeNull();
  expect(screen.queryByText('Custom Overview Sections')).toBeNull();
  expect(screen.queryByText('Editing sections')).toBeNull();
  expect(labInput()?.value ?? '').toBe('');
};
const dialogsOpen = () => ({
  med: !!screen.queryByRole('heading', { name: 'Add medication' }),
  io: !!screen.queryByText('Edit intake & output'),
  detail: screen.queryAllByText('Detail text for 201').length > 1,
  vitals: !!screen.queryByTestId('overview-vitals-editor'),
});

beforeEach(() => {
  vi.resetAllMocks();
  commits.length = 0;
  auth.activeSchoolId = null;
  api.listPatients.mockResolvedValue(ALL);
  api.listPatientDirectory.mockImplementation(async (schoolId: string) => DIRECTORY[schoolId] ?? []);
  api.getPatient.mockImplementation(async (id: string) => ALL.find((p) => p.id === id) ?? null);
  api.getPatientByRoomId.mockImplementation(async (roomId: number) => ALL.find((p) => p.roomId === roomId) ?? null);
  api.getRoomScope.mockImplementation(async (roomId: number) => {
    const p = ALL.find((x) => x.roomId === roomId);
    return p ? { id: roomId, room_number: String(roomId), patient_id: p.id, school_id: p.schoolId, available_school_ids: null, is_active: true } : null;
  });
  api.getMarAssignmentContext.mockResolvedValue(null);
  api.listPatientsForStudent.mockResolvedValue([T201, T205]);
  api.listOrders.mockImplementation(async (patientId: string) => (patientId === 't-201' ? [MED] : [{ ...MED, patientId }]));
  api.listVitals.mockResolvedValue([]);
  api.listFlowsheetVitals.mockResolvedValue([]);
});

describe("Connor's repro: T-201 lab draft + Add custom section, then select T-205", () => {
  it('201 lab text and the added Save sections are gone; header is 205', async () => {
    await openSuper();
    await makeDrafts();
    commits.length = 0;
    await pick('t-205');
    expectOpen('t-205');
    expectNoDrafts();
  });

  it('no render of the 205 chart ever contains the 201 draft (checked at every commit, before paint)', async () => {
    await openSuper();
    await makeDrafts();
    commits.length = 0;
    await pick('t-205');
    await flush();
    const of205 = commits.filter((c) => c.header?.includes('MRN-t-205'));
    expect(of205.length).toBeGreaterThan(0);
    for (const c of of205) {
      expect(c.inputs).not.toContain('Troponin-201-draft');
      expect(c.inputs).not.toContain('Unsaved-201-section');
      expect(c.text).not.toContain('Save sections');
      expect(c.text).not.toContain('Custom Overview Sections');
    }
  });

  it('A -> B -> A does not resurrect the unsaved 201 drafts', async () => {
    await openSuper();
    await makeDrafts();
    await pick('t-205');
    await pick('t-201');
    expectOpen('t-201');
    expectNoDrafts();
  });

  it('drafts typed on 205 do not appear on 201 either (both directions)', async () => {
    await openSuper();
    await pick('t-205');
    await act(async () => typeLab('Lactate-205-draft'));
    await pick('t-201');
    expect(anyInputHas('Lactate-205-draft')).toBe(false);
  });
});

describe('dialogs and edit controls close on chart change', () => {
  it.each([
    ['medication', async () => clickButton('Add medication'), 'med'],
    ['intake/output', async () => clickText('Edit intake/output'), 'io'],
    ['detail', async () => clickText('Detail text for 201'), 'detail'],
    ['vitals editor', async () => clickText('Edit vitals'), 'vitals'],
  ] as const)('%s dialog closed after selecting another chart', async (_label, open, which) => {
    await openSuper();
    await open();
    expect(dialogsOpen()[which]).toBe(true);
    commits.length = 0;
    await pick('t-205');
    expectOpen('t-205');
    expect(dialogsOpen()[which]).toBe(false);
    await pick('t-201');
    expect(dialogsOpen()[which]).toBe(false); // A -> B -> A: not reopened
  });

  it('medication and I&O form drafts do not carry over', async () => {
    await openSuper();
    await clickButton('Add medication');
    const medName = document.querySelector('.fixed input') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(medName, { target: { value: 'Med-201-draft' } });
    });
    await pick('t-205');
    await clickButton('Add medication');
    expect(anyInputHas('Med-201-draft')).toBe(false);
  });

  it('custom-section edit mode, baseline edit form and baseline lab fields reset to the new chart', async () => {
    await openSuper();
    await clickText('Add custom section');
    expect(screen.getByText('Editing sections')).toBeTruthy();
    const first = document.querySelector('input[value="Alpha"]') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(first, { target: { value: 'Alpha-edited-unsaved' } });
    });
    const setId = screen.getByPlaceholderText('Baseline set ID (e.g. admission-day-1)') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(setId, { target: { value: 'set-201-draft' } });
    });
    await pick('t-205');
    expect(screen.queryByText('Editing sections')).toBeNull();
    expect(screen.getByText('Add custom section')).toBeTruthy();
    expect(anyInputHas('Alpha-edited-unsaved')).toBe(false);
    expect(anyInputHas('Bravo')).toBe(true);
    expect(anyInputHas('set-201-draft')).toBe(false);
  });

  it('tab component drafts (labs/notes/orders/MAR/imaging/vitals) are dropped on chart change', async () => {
    await openSuper();
    for (const [name, label] of [['labs', 'Labs'], ['notes', 'Notes'], ['orders', 'Orders'], ['mar', 'MAR'], ['imaging', 'Imaging'], ['vitals', 'Vitals']]) {
      await tab(label);
      const input = screen.getByTestId(`${name}-draft`) as HTMLInputElement;
      await act(async () => {
        fireEvent.change(input, { target: { value: `${name}-201-draft` } });
      });
      await clickText(`open ${name} dialog`);
      expect(screen.getByTestId(`${name}-dialog`)).toBeTruthy();
      await pick('t-205');
      expectOpen('t-205');
      expect((screen.getByTestId(`${name}-draft`) as HTMLInputElement).value).toBe('');
      expect(screen.queryByTestId(`${name}-dialog`)).toBeNull();
      await pick('t-201');
      expect((screen.getByTestId(`${name}-draft`) as HTMLInputElement).value).toBe('');
    }
  });
});

describe('same chart: tab switches keep drafts and dialogs', () => {
  it('Overview lab draft and custom sections survive Overview -> Labs -> Overview', async () => {
    await openSuper();
    await makeDrafts();
    await tab('Labs');
    await tab('Overview');
    expect(anyInputHas('Troponin-201-draft')).toBe(true);
    expect(anyInputHas('Unsaved-201-section')).toBe(true);
    expect(screen.getByText('Save sections')).toBeTruthy();
  });

  it('an open medication dialog stays open across a tab switch; re-clicking the same chart keeps drafts', async () => {
    await openSuper();
    await act(async () => typeLab('Troponin-201-draft'));
    await clickButton('Add medication');
    await tab('MAR');
    expect(dialogsOpen().med).toBe(true);
    await tab('Overview');
    await pick('t-201'); // same chart again: not an identity change
    expect(dialogsOpen().med).toBe(true);
    expect(anyInputHas('Troponin-201-draft')).toBe(true);
  });
});

describe('account / role / school changes clear drafts', () => {
  it('Super Admin school picker change', async () => {
    const view = await openSuper();
    await makeDrafts();
    await clickButton('Add medication');
    auth.activeSchoolId = SA;
    view.rerender(ui('/emr'));
    await waitFor(() => expectOpen('t-201'));
    await flush();
    expectNoDrafts();
    expect(dialogsOpen().med).toBe(false);
  });

  it('account change (sign out, another Super Admin signs in) on the same chart', async () => {
    const view = await openSuper();
    await makeDrafts();
    auth.profile = null;
    auth.user = null;
    view.rerender(ui('/emr'));
    await flush();
    signIn('super_admin', null, 'super-2');
    view.rerender(ui('/emr'));
    await waitFor(() => expectOpen('t-201'));
    await flush();
    expectNoDrafts();
  });

  it('role change on the same account (school admin -> super admin)', async () => {
    signIn('school_admin', SA, 'acct-1');
    const view = render(ui('/emr'));
    await waitFor(() => expectOpen('t-201'));
    await clickText('Detail text for 201');
    expect(dialogsOpen().detail).toBe(true);
    signIn('super_admin', null, 'acct-1');
    view.rerender(ui('/emr'));
    await waitFor(() => expectOpen('t-201'));
    await flush();
    expect(dialogsOpen().detail).toBe(false);
  });
});

describe('late direct-link response vs a later sidebar choice', () => {
  it('Super Admin room link resolving after the user picked T-205 does not override it', async () => {
    signIn('super_admin', null);
    const link = holdAll<Patient | null>(api.getPatientByRoomId);
    render(ui('/emr?roomId=201'));
    await waitFor(() => expect(document.querySelector('[data-patient-id="t-205"]')).toBeTruthy());
    await pick('t-205');
    expectOpen('t-205');
    await act(async () => link.resolve(T201));
    await flush();
    expectOpen('t-205');
  });

  it('Super Admin patient link (not in list) resolving late after a pick; list re-render does not re-select the link', async () => {
    signIn('super_admin', null);
    const extra = chart('t-299', 299, 'Zulu', SA);
    const link = holdAll<Patient | null>(api.getPatient);
    render(ui('/emr?patientId=t-299'));
    await waitFor(() => expect(document.querySelector('[data-patient-id="t-205"]')).toBeTruthy());
    await pick('t-205');
    await act(async () => link.resolve(extra));
    await flush();
    expectOpen('t-205');
  });

  it('a late link denial after the pick does not close the picked chart', async () => {
    signIn('super_admin', null);
    const link = holdAll<Patient | null>(api.getPatientByRoomId);
    render(ui('/emr?roomId=201'));
    await waitFor(() => expect(document.querySelector('[data-patient-id="t-205"]')).toBeTruthy());
    await pick('t-205');
    await act(async () => link.resolve(null));
    await flush();
    expectOpen('t-205');
    expect(screen.queryByTestId('emr-open-message')).toBeNull();
  });

  it('school admin room link (scope read late) after a sidebar pick', async () => {
    signIn('school_admin', SA);
    const scope = holdAll<unknown>(api.getRoomScope);
    render(ui('/emr?roomId=201'));
    await waitFor(() => expect(document.querySelector('[data-patient-id="t-205"]')).toBeTruthy());
    await pick('t-205');
    await act(async () => scope.resolve({ id: 201, room_number: '201', patient_id: 't-201', school_id: SA, available_school_ids: null, is_active: true }));
    await flush();
    expectOpen('t-205');
  });

  it('valid direct links still open when the user has not picked anything', async () => {
    signIn('super_admin', null);
    const link = hold<Patient | null>(api.getPatientByRoomId);
    render(ui('/emr?roomId=205'));
    await act(async () => link.resolve(T205));
    await waitFor(() => expectOpen('t-205'));
  });
});
