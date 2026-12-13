import { beforeEach, describe, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VitalSignsComponent } from './VitalSigns';
import type { Patient, VitalSigns } from '../lib/types';
import { createFakeVitalServer, defineSaveConfirmationSuite, type SaveConfirmationDriver } from '../lib/vitalSaveConfirmation.testkit';

// Reliable save confirmation (Data Table edit, Super Admin correction path).
const { api, auth } = vi.hoisted(() => ({
  api: {
    listVitals: vi.fn(), listFlowsheetVitals: vi.fn(), getRoomContext: vi.fn(), updateVitalRow: vi.fn(), addVitals: vi.fn(),
    correctFlowsheetVital: vi.fn(), addFlowsheetObservation: vi.fn(),
  },
  auth: { profile: { id: 'sa', role: 'super_admin', full_name: 'Synthetic SA' }, user: { id: 'sa' } },
}));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke: vi.fn() } } }));

const PA: Patient = { id: 'pA', roomId: 57, mrn: 'A', firstName: 'Syn', lastName: 'A', dateOfBirth: '2000-01-01', gender: 'Other', allergies: [] };
const PB: Patient = { ...PA, id: 'pB', roomId: 58, mrn: 'B', lastName: 'B' };
const seed = (): VitalSigns[] => [
  { id: 'a1', patientId: 'pA', roomId: 57, overrideScope: 'room', timestamp: '2026-12-01T10:00:00Z', heartRate: 110, respiratoryRate: 22, pain: 4, version: 1 },
  { id: 'b1', patientId: 'pB', roomId: 58, overrideScope: 'room', timestamp: '2026-12-01T11:00:00Z', heartRate: 66, respiratoryRate: 14, pain: 1, version: 1 },
];

beforeEach(() => {
  vi.resetAllMocks();
  api.getRoomContext.mockResolvedValue({ data: null, error: null });
});

const dialog = () => screen.queryByText('Edit vital sign')?.closest('div')?.parentElement ?? null;
const input = (label: string) => within(dialog()!).getByLabelText(label) as HTMLInputElement;

describe('Data Table edit: confirm after save', () => {
  defineSaveConfirmationSuite(() => {
    const server = createFakeVitalServer(seed());
    server.install(api);
    let rerender: (ui: React.ReactElement) => void = () => undefined;
    const driver: SaveConfirmationDriver = {
      server,
      async mount() {
        ({ rerender } = render(<VitalSignsComponent patient={PA} />));
        await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
      },
      fill(kind) {
        fireEvent.mouseDown(screen.getByRole('tab', { name: 'Data Table' }));
        fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
        if (kind === 'zero') fireEvent.change(input('Pain (/10)'), { target: { value: '0' } });
        else fireEvent.change(input('Respiratory rate (/min)'), { target: { value: '18' } });
      },
      expected: { normal: { respiratory_rate: 18 }, zero: { pain: 0 } },
      clickSave: () => fireEvent.click(within(dialog()!).getByRole('button', { name: /^(Save|Saving\.\.\.)$/ })),
      editorOpen: () => dialog() !== null,
      successShown: () => screen.queryByText(/Correction saved/) !== null,
      draftKept: (kind) => dialog() !== null && (kind === 'zero' ? input('Pain (/10)').value === '0' : input('Respiratory rate (/min)').value === '18'),
      async switchToB() {
        rerender(<VitalSignsComponent patient={PB} />);
        await waitFor(() => expect(screen.getAllByText('66').length).toBeGreaterThan(0));
      },
    };
    return driver;
  });
});
