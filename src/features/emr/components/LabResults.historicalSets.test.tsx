import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabResult, Patient } from '../lib/types';

const { api, auth } = vi.hoisted(() => ({
  api: {
    listLabResults: vi.fn(),
    listOrders: vi.fn().mockResolvedValue([]),
    listClinicalNotes: vi.fn().mockResolvedValue([]),
    listVitals: vi.fn().mockResolvedValue([]),
    getRoomContext: vi.fn().mockResolvedValue({ data: null, error: null }),
    updateBaselineSetRelativeOffset: vi.fn(),
    assignLegacyBaselineSet: vi.fn(),
    addLabResults: vi.fn(),
  },
  auth: { superAdmin: false },
}));

vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke: vi.fn() }, from: vi.fn() } }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => ({ profile: auth.superAdmin ? { role: 'super_admin' } : null }) }));
vi.mock('../../../lib/roles', () => ({ isSuperAdmin: () => auth.superAdmin }));
vi.mock('../lib/aiLabGenerator', () => ({
  generateLabResults: vi.fn(),
  resolveLabTemplates: vi.fn().mockReturnValue([]),
}));
vi.mock('../lib/labCatalog', () => ({ instantLabs: [], pendingLabs: [] }));

import { LabResults } from './LabResults';

const patient: Patient = {
  id: 'patient-1',
  mrn: 'MRN-1',
  firstName: 'Test',
  lastName: 'Patient',
  dateOfBirth: '1980-01-01',
  gender: 'Other',
  allergies: [],
};

const lab = (id: string, testName: string, value: number, overrides: Partial<LabResult>): LabResult => ({
  id,
  patientId: patient.id,
  overrideScope: 'baseline',
  testName,
  value,
  unit: 'u',
  referenceRange: 'ref',
  status: 'Normal',
  collectionTime: '2026-12-08T09:00:00.000Z',
  resultTime: '2026-12-08T09:00:00.000Z',
  orderedBy: 'Admin',
  ...overrides,
});

const chart = (): LabResult[] => [
  lab('a-wbc', 'WBC', 14.2, { baselineSetId: 'set-12', baselineRelativeOffsetHours: 12 }),
  lab('a-lac', 'Lactate', 4.1, { baselineSetId: 'set-12', baselineRelativeOffsetHours: 12 }),
  lab('b-na', 'Sodium', 131, { baselineSetId: 'set-18', baselineRelativeOffsetHours: 18 }),
  lab('runtime-k', 'Potassium', 5.9, {
    overrideScope: 'assignment',
    assignmentId: 'assignment-1',
    collectionTime: '2026-12-08T12:00:00.000Z',
    resultTime: '2026-12-08T12:20:00.000Z',
  }),
];

const cellFor = (value: string) => screen.getByText(new RegExp(`^${value}`)).closest('td') as HTMLElement;

describe('LabResults historical lab sets', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listLabResults.mockResolvedValue(chart());
    api.updateBaselineSetRelativeOffset.mockResolvedValue(true);
  });


   it.each([false, true])('counts critical results in the abnormal total for both chart views (admin %s)', async (admin) => {
     auth.superAdmin = admin;
     api.listLabResults.mockResolvedValue([
       lab('hb', 'Hemoglobin', 6.5, { status: 'Critical' }),
       lab('hct', 'Hematocrit', 19, { status: 'Critical' }),
       ...Array.from({ length: 12 }, (_, index) => lab(String(index), 'Test ' + index, 1, {})),
     ]);
     render(<LabResults patient={patient} studentView={!admin} />);
     expect(await screen.findByText('Hemoglobin')).toBeInTheDocument();
     expect(screen.getByRole('heading', { name: 'Laboratory Results' }).parentElement)
       .toHaveTextContent('2 Abnormal (2 Critical) • 14 Total');
     expect(screen.getAllByText('Critical')).toHaveLength(2);
   });
 
   it('counts each flagged result once and excludes pending and unknown statuses from abnormal totals', async () => {
     auth.superAdmin = false;
     api.listLabResults.mockResolvedValue([
       lab('c', 'Test C', 4, { status: 'Critical' }),
       lab('a', 'Test A', 2, { status: 'Abnormal' }),
       lab('p', 'Test P', 0, { status: 'Pending' }),
       lab('u', 'Test U', 0, { status: 'Unknown' }),
     ]);
     render(<LabResults patient={patient} studentView />);
     expect(await screen.findByText('Test C')).toBeInTheDocument();
     expect(screen.getByRole('heading', { name: 'Laboratory Results' }).parentElement)
       .toHaveTextContent('2 Abnormal (1 Critical) • 4 Total');
   });
   it('learner sees each historical set timing once and per-result times only on simulation-ordered labs', async () => {
    auth.superAdmin = false;
    render(<LabResults patient={patient} assignmentId="assignment-1" studentView />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    const headers = screen.getAllByRole('columnheader').map((header) => header.textContent);
    expect(headers).toEqual(['Test', '18 hours prior', '12 hours prior', 'Now']);

    for (const value of ['14.2', '4.1', '131']) {
      expect(within(cellFor(value)).queryByText(/Collected|Resulted|Unknown|Time unavailable/)).toBeNull();
    }
    expect(within(cellFor('5.9')).getByText(/Collected Now/)).toBeInTheDocument();
    expect(within(cellFor('5.9')).getByText(/Resulted/)).toBeInTheDocument();
  });

  it('non-editing admin view also hides per-result times for historical labs', async () => {
    auth.superAdmin = false;
    render(<LabResults patient={patient} assignmentId="assignment-1" />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());
    expect(within(cellFor('14.2')).queryByText(/Collected/)).toBeNull();
    expect(within(cellFor('5.9')).getByText(/Collected/)).toBeInTheDocument();
  });

  it('admin edits a set header label without touching values or timestamps', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue(chart().filter((entry) => entry.overrideScope === 'baseline'));
    render(<LabResults patient={patient} />);

    const set18 = await screen.findByRole('textbox', { name: 'Lab set 1 time' });
    const set12 = screen.getByRole('textbox', { name: 'Lab set 2 time' });
    expect(set18).toHaveValue('18 hours prior');
    expect(set12).toHaveValue('12 hours prior');
    expect(within(cellFor('14.2')).queryByText(/Collected/)).toBeNull();

    const saveButtons = () => screen.getAllByRole('button', { name: 'Save' });
    fireEvent.change(set18, { target: { value: '12 minutes' } });
    fireEvent.click(saveButtons()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/hours or days/);
    expect(api.updateBaselineSetRelativeOffset).not.toHaveBeenCalled();

    fireEvent.change(set18, { target: { value: '1 day prior' } });
    fireEvent.click(saveButtons()[0]);
    await waitFor(() => expect(api.updateBaselineSetRelativeOffset).toHaveBeenCalledWith(patient.id, 'set-18', 24));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Lab set 1 time' })).toHaveValue('1 day prior'));
    expect(screen.getByRole('textbox', { name: 'Lab set 2 time' })).toHaveValue('12 hours prior');
    expect(api.addLabResults).not.toHaveBeenCalled();
  });

  it('admin can target an existing set when adding labs', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue(chart().filter((entry) => entry.overrideScope === 'baseline'));
    render(<LabResults patient={patient} />);
    await screen.findByRole('textbox', { name: 'Lab set 1 time' });

    const target = screen.getByRole('combobox', { name: 'Add to lab set' });
    expect(within(target).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'New lab set',
      'Lab set 1 · 18 hours prior (1 result)',
      'Lab set 2 · 12 hours prior (2 results)',
    ]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add labs to this set' })[1]);
    expect(target).toHaveValue('set-12');
    expect(screen.queryByRole('textbox', { name: 'New lab set time' })).toBeNull();
    expect(screen.getByRole('button', { name: /Add to lab set/ })).toBeInTheDocument();
  });

  it('adds a manual lab into an existing set with that set id, stored time and timing', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue(chart().filter((entry) => entry.overrideScope === 'baseline'));
    api.addLabResults.mockResolvedValue({ ok: true });
    render(<LabResults patient={patient} />);
    await screen.findByRole('textbox', { name: 'Lab set 1 time' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Add to lab set' }), { target: { value: 'set-12' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Manual Lab/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g., Hemoglobin'), { target: { value: 'Hemoglobin' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., 12.5'), { target: { value: '9.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Lab' }));

    await waitFor(() => expect(api.addLabResults).toHaveBeenCalledTimes(1));
    expect(api.addLabResults.mock.calls[0][0]).toEqual([expect.objectContaining({
      testName: 'Hemoglobin',
      value: '9.1',
      overrideScope: 'baseline',
      baselineSetId: 'set-12',
      baselineRelativeOffsetHours: 12,
      collectionTime: '2026-12-08T09:00:00.000Z',
      resultTime: '2026-12-08T09:00:00.000Z',
    })]);
  });

  it('rejects an invalid time for a new set before saving anything', async () => {
    auth.superAdmin = true;
    api.listLabResults.mockResolvedValue([]);
    render(<LabResults patient={patient} />);
    await screen.findByText(/No labs yet/);

    fireEvent.change(screen.getByRole('textbox', { name: 'New lab set time' }), { target: { value: '900 hours prior' } });
    fireEvent.click(screen.getByRole('button', { name: /Add Manual Lab/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g., Hemoglobin'), { target: { value: 'Hemoglobin' } });
    fireEvent.change(screen.getByPlaceholderText('e.g., 12.5'), { target: { value: '9.1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Lab' }));

    expect((await screen.findAllByRole('alert'))[0]).toHaveTextContent(/between 0 and 720/);
    expect(api.addLabResults).not.toHaveBeenCalled();
  });
});
