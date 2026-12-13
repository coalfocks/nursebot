import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Patient, VitalSigns } from '../features/emr/lib/types';

const { api, auth } = vi.hoisted(() => ({
  api: {
    listPatients: vi.fn(),
    listPatientsForStudent: vi.fn(),
    listOrders: vi.fn(),
    listVitals: vi.fn(),
    listFlowsheetVitals: vi.fn(),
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
import EmrDashboard from './EmrDashboard';
import { createFakeVitalServer, defineSaveConfirmationSuite, type SaveConfirmationDriver } from '../features/emr/lib/vitalSaveConfirmation.testkit';

// Reliable save confirmation (Overview > Edit vitals): "saved" only after a fresh read confirms the returned row.
const patient = (key: string, roomId: number): Patient => ({
  id: `p${key}`, roomId, room: String(roomId), mrn: `MRN-${key}`, firstName: 'Syn', lastName: `Patient${key}`,
  dateOfBirth: '2000-01-01', gender: 'Other', allergies: [], codeStatus: 'Full Code',
} as Patient);
const PA = patient('A', 3102);
const PB = patient('B', 3201);
const seed = (): VitalSigns[] => [
  { id: 'a1', patientId: 'pA', roomId: 3102, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z', oxygenSaturation: 94, heartRate: 80, pain: 3, version: 1 },
  { id: 'b1', patientId: 'pB', roomId: 3201, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z', oxygenSaturation: 98, heartRate: 70, pain: 1, version: 1 },
];

const spo2 = () => screen.getByTestId('overview-vitals-spo2').textContent;
const editor = () => screen.queryByTestId('overview-vitals-editor');
const field = (label: string) => within(editor()!).getByLabelText(label) as HTMLInputElement;

beforeEach(() => {
  vi.resetAllMocks();
  auth.profile = { id: 'sa-1', role: 'super_admin' };
  auth.user = { id: 'sa-1' };
  api.listPatients.mockResolvedValue([PA, PB]);
  api.listOrders.mockResolvedValue([]);
});

describe('Overview > Edit vitals: confirm after save', () => {
  defineSaveConfirmationSuite(() => {
    const server = createFakeVitalServer(seed());
    server.install(api);
    const driver: SaveConfirmationDriver = {
      server,
      async mount() {
        render(
          <MemoryRouter>
            <EmrDashboard />
          </MemoryRouter>,
        );
        await waitFor(() => expect(spo2()).toBe('94%'));
      },
      fill(kind) {
        fireEvent.click(screen.getByRole('button', { name: 'Edit vitals' }));
        if (kind === 'zero') fireEvent.change(field('Pain'), { target: { value: '0' } });
        else fireEvent.change(field('O2 Sat'), { target: { value: '96' } });
      },
      expected: { normal: { oxygen_saturation: 96 }, zero: { pain: 0 } },
      clickSave: () => fireEvent.click(within(editor()!).getByRole('button', { name: /^(Save|Saving…)$/ })),
      editorOpen: () => editor() !== null,
      successShown: () => screen.queryByTestId('overview-vitals-notice') !== null,
      draftKept: (kind) => editor() !== null && (kind === 'zero' ? field('Pain').value === '0' : field('O2 Sat').value === '96'),
      async switchToB() {
        fireEvent.click(screen.getByText(`${PB.lastName}, ${PB.firstName}`));
        await waitFor(() => expect(spo2()).toBe('98%'));
      },
    };
    return driver;
  });
});
