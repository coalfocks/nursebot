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

const PLACEHOLDER = '2000-01-01T00:00:00.000Z';

const patient: Patient = {
  id: 'patient-1',
  mrn: 'MRN-1',
  firstName: 'Test',
  lastName: 'Patient',
  dateOfBirth: '1980-01-01',
  gender: 'Other',
  allergies: [],
};

/** A legacy historical set: no set id, no saved set offset, no legacy per-row offset. */
const untimed = (id: string, testName: string, value: number): LabResult => ({
  id,
  patientId: patient.id,
  overrideScope: 'baseline',
  testName,
  value,
  unit: 'u',
  referenceRange: 'ref',
  status: 'Normal',
  collectionTime: PLACEHOLDER,
  resultTime: PLACEHOLDER,
  orderedBy: 'Admin',
});

const runtime: LabResult = {
  ...untimed('runtime-k', 'Potassium', 5.9),
  overrideScope: 'assignment',
  assignmentId: 'assignment-1',
  collectionTime: '2026-12-08T12:00:00.000Z',
  resultTime: '2026-12-08T12:20:00.000Z',
};

const legacyChart = () => [untimed('l-wbc', 'WBC', 14.2), untimed('l-na', 'Sodium', 131)];

const headerTexts = () => screen.getAllByRole('columnheader').map((header) => header.textContent);
const PLACEHOLDER_DATE = /2000|1999|Time unavailable/;

describe('LabResults historical set with no saved timing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listLabResults.mockResolvedValue(legacyChart());
    api.assignLegacyBaselineSet.mockResolvedValue('assigned-set');
  });

  it('learner sees a plain Baseline label, never "Time unavailable"', async () => {
    auth.superAdmin = false;
    api.listLabResults.mockResolvedValue([...legacyChart(), runtime]);
    render(<LabResults patient={patient} assignmentId="assignment-1" studentView />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    expect(headerTexts()).toEqual(['Test', 'Baseline', 'Now']);
    expect(screen.queryByText(PLACEHOLDER_DATE)).toBeNull();
  });

  it('read-only admin header shows Baseline instead of the placeholder date', async () => {
    auth.superAdmin = false;
    render(<LabResults patient={patient} />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    expect(headerTexts()).toEqual(['Test', 'Baseline']);
    expect(screen.queryByText(PLACEHOLDER_DATE)).toBeNull();
  });

  it('read-only admin header stays Baseline when a simulation result exists', async () => {
    auth.superAdmin = false;
    api.listLabResults.mockResolvedValue([...legacyChart(), runtime]);
    render(<LabResults patient={patient} assignmentId="assignment-1" />);
    await waitFor(() => expect(screen.getByText('WBC')).toBeInTheDocument());

    expect(headerTexts()).toEqual(['Test', 'Baseline', 'Now']);
  });

  it('editing admin sees Baseline with an empty, editable timing field that still saves', async () => {
    auth.superAdmin = true;
    render(<LabResults patient={patient} />);

    const field = await screen.findByRole('textbox', { name: 'Lab set 1 time' });
    expect(field).toHaveValue('');
    expect(field).toBeEnabled();
    expect(field).not.toHaveAttribute('readonly');

    const header = screen.getAllByRole('columnheader')[1];
    expect(within(header).getByText('Baseline')).toBeInTheDocument();
    expect(header.textContent).not.toMatch(PLACEHOLDER_DATE);
    const target = screen.getByRole('combobox', { name: 'Add to lab set' });
    expect(within(target).getAllByRole('option').map((option) => option.textContent)).toEqual([
      'New lab set',
      'Lab set 1 · Baseline (2 results)',
    ]);

    fireEvent.change(field, { target: { value: '12 hours prior' } });
    fireEvent.click(within(header).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.assignLegacyBaselineSet).toHaveBeenCalledWith(patient.id, PLACEHOLDER, 12));
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Lab set 1 time' })).toHaveValue('12 hours prior'));
    expect(within(screen.getAllByRole('columnheader')[1]).queryByText('Baseline')).toBeNull();
    expect(api.addLabResults).not.toHaveBeenCalled();
  });
});
