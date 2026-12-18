import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Patient, VitalSigns } from '../features/emr/lib/types';

// EMR header weight against the shared, throwing vitals read: a failed read shows "Unavailable" + Retry, never the
// stale patient record weight; a confirmed empty read falls back to the record; a chart switch resets the state.
const { api, auth } = vi.hoisted(() => ({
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
  const chain: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'order', 'limit', 'in']) chain[m] = () => chain;
  chain.maybeSingle = async () => ({ data: null, error: null });
  return {
    supabase: {
      from: () => chain,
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
import { resetChartVitalsForTests } from '../features/emr/lib/chartVitalsRead';

const patient = (key: string, roomId: number, weightKg?: number): Patient => ({
  id: `p${key}`, roomId, room: String(roomId), mrn: `MRN-${key}`, firstName: 'Syn', lastName: `Patient${key}`,
  dateOfBirth: '2000-01-01', gender: 'Other', allergies: [], codeStatus: 'Full Code', weightKg,
} as Patient);
const PA = patient('A', 9402, 16.2); // record 16.2 kg, charted 12 kg
const PB = patient('B', 9101); // no record weight, charted 78 kg
const vital = (id: string, p: Patient, weight?: number): VitalSigns => ({
  id, patientId: p.id, roomId: p.roomId, assignmentId: null, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z',
  oxygenSaturation: 95, heartRate: 90, weight, version: 1,
} as VitalSigns);

let serverRows: Record<string, VitalSigns[]>;
let down: Record<string, boolean>;
const headerWeight = () => screen.getByTestId('emr-header-weight').textContent ?? '';
const selectPatient = (p: Patient) => fireEvent.click(screen.getByText(`${p.lastName}, ${p.firstName}`));
const renderDashboard = () =>
  render(
    <MemoryRouter>
      <EmrDashboard />
    </MemoryRouter>,
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetChartVitalsForTests();
  auth.profile = { id: 'sa-1', role: 'super_admin' };
  auth.user = { id: 'sa-1' };
  serverRows = { pA: [vital('a1', PA, 12)], pB: [vital('b1', PB, 78)] };
  down = {};
  api.listPatients.mockResolvedValue([PA, PB]);
  api.listOrders.mockResolvedValue([]);
  api.listVitals.mockResolvedValue([]); // legacy swallowing read: must not decide the header weight
  api.listFlowsheetVitals.mockImplementation(async (patientId: string) => {
    if (down[patientId]) throw new Error('Unable to load vitals');
    return (serverRows[patientId] ?? []).map((v) => ({ ...v, previous: [], corrected: false }));
  });
});
afterEach(() => resetChartVitalsForTests());

describe('EMR header weight: failed read vs confirmed empty', () => {
  it('shows the same calendar DOB as the patient directory', async () => {
    renderDashboard();
    await waitFor(() => expect(headerWeight()).toBe('Wt: 12 kg'));
    const expected = new Date(Date.UTC(2000, 0, 1)).toLocaleDateString(undefined, { timeZone: 'UTC' });
    expect(screen.getByText('DOB: ' + expected)).toBeInTheDocument();
  });

  it('does not infer height or BMI from gender when height was never charted', async () => {
    renderDashboard();
    await waitFor(() => expect(headerWeight()).toBe('Wt: 12 kg'));
    expect(screen.getByText('BMI: —')).toBeInTheDocument();
  });

  it('uses charted height in centimeters with the visible chart weight', async () => {
    serverRows.pA = [{ ...vital('m1', PA, 12), height: 100 }];
    renderDashboard();
    await waitFor(() => expect(headerWeight()).toBe('Wt: 12 kg'));
    expect(screen.getByText('BMI: 12')).toBeInTheDocument();
  });

  it('failed read: Unavailable (not the 16.2 kg record) with Retry; Retry recovers the charted 12 kg', async () => {
    down.pA = true;
    renderDashboard();
    await waitFor(() => expect(headerWeight()).toBe('Wt: Unavailable'));
    expect(headerWeight()).not.toContain('16.2');
    expect(screen.queryByTestId('emr-header-weight-discrepancy')).toBeNull();
    down.pA = false;
    fireEvent.click(screen.getByTestId('emr-header-weight-retry'));
    await waitFor(() => expect(headerWeight()).toBe('Wt: 12 kg'));
    expect(screen.queryByTestId('emr-header-weight-retry')).toBeNull();
  });

  it('successful read with no rows: the record fallback applies', async () => {
    serverRows.pA = [];
    renderDashboard();
    await waitFor(() => expect(headerWeight()).toBe('Weight on file: 16.2 kg'));
    expect(screen.queryByTestId('emr-header-weight-retry')).toBeNull();
  });

  it('rows present: the charted weight wins (educator sees the record discrepancy)', async () => {
    renderDashboard();
    await waitFor(() => expect(headerWeight()).toBe('Wt: 12 kg'));
    expect(screen.getByTestId('emr-header-weight-discrepancy')).toHaveTextContent('patient record 16.2 kg');
  });

  it('chart switch resets the failure state, and a late answer for the previous chart is ignored', async () => {
    down.pA = true;
    renderDashboard();
    await waitFor(() => expect(headerWeight()).toBe('Wt: Unavailable'));
    // Hold A's next read open, retry, then switch to B before it answers.
    let releaseA!: () => void;
    api.listFlowsheetVitals.mockImplementationOnce(
      () => new Promise((resolve) => (releaseA = () => resolve([{ ...vital('late', PA, 99), previous: [], corrected: false }]))),
    );
    fireEvent.click(screen.getByTestId('emr-header-weight-retry'));
    selectPatient(PB);
    await waitFor(() => expect(headerWeight()).toBe('Wt: 78 kg'));
    expect(screen.queryByTestId('emr-header-weight-retry')).toBeNull();
    await act(async () => releaseA());
    expect(headerWeight()).toBe('Wt: 78 kg');
    // Back to A (now healthy): a fresh read, not the old failure or the late 99 kg.
    down.pA = false;
    selectPatient(PA);
    await waitFor(() => expect(headerWeight()).toBe('Wt: 12 kg'));
  });
});
