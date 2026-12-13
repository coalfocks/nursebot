import { beforeEach, describe, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VitalsFlowsheet } from './VitalsFlowsheet';
import type { Patient, VitalSigns } from '../lib/types';
import { createFakeVitalServer, defineSaveConfirmationSuite, type SaveConfirmationDriver } from '../lib/vitalSaveConfirmation.testkit';

// Reliable save confirmation (Flowsheet correct + add): "saved" only after a fresh read confirms the returned row.
const { api } = vi.hoisted(() => ({
  api: { listFlowsheetVitals: vi.fn(), correctFlowsheetVital: vi.fn(), addFlowsheetObservation: vi.fn() },
}));
vi.mock('../lib/api', () => ({ emrApi: api }));

const mk = (key: string, roomId: number): Patient => ({
  id: `p${key}`, roomId, mrn: key, firstName: 'Syn', lastName: key, dateOfBirth: '2000-01-01', gender: 'Other', allergies: [],
});
const PA = mk('A', 3102);
const PB = mk('B', 3201);
const seed = (): VitalSigns[] => [
  { id: 'a1', patientId: 'pA', roomId: 3102, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z', heartRate: 112, pain: 6, oxygenFlowLpm: 2, version: 1 },
  { id: 'b1', patientId: 'pB', roomId: 3201, overrideScope: 'room', timestamp: '2026-12-12T09:00:00Z', heartRate: 70, pain: 1, version: 1 },
];

beforeEach(() => {
  vi.resetAllMocks();
});

const base = (fill: (kind: 'normal' | 'zero') => void, extra: Pick<SaveConfirmationDriver, 'expected' | 'clickSave' | 'editorOpen' | 'draftKept'>) => {
  const server = createFakeVitalServer(seed());
  server.install(api);
  let rerender: (ui: React.ReactElement) => void = () => undefined;
  const driver: SaveConfirmationDriver = {
    server,
    async mount() {
      ({ rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />));
      await screen.findAllByTestId('flowsheet-time-column');
    },
    fill,
    successShown: () => screen.queryByTestId('flowsheet-readback') !== null,
    async switchToB() {
      rerender(<VitalsFlowsheet patient={PB} canEdit accountId="sa" />);
      await waitFor(() => expect(screen.getAllByTestId('flowsheet-time-column')[0].getAttribute('data-collected-at')).toBe('2026-12-12T09:00:00Z'));
    },
    ...extra,
  };
  return driver;
};

describe('Flowsheet correction: confirm after save', () => {
  const cellInput = () => screen.queryByRole('textbox', { name: /^Correct / }) as HTMLInputElement | null;
  defineSaveConfirmationSuite(() =>
    base(
      (kind) => {
        const row = screen.getByTestId(kind === 'zero' ? 'flowsheet-row-pain' : 'flowsheet-row-heartRate');
        fireEvent.click(within(row).getAllByRole('button')[0]);
        fireEvent.change(cellInput()!, { target: { value: kind === 'zero' ? '0' : '130' } });
      },
      {
        expected: { normal: { heart_rate: 130 }, zero: { pain: 0 } },
        clickSave: () => fireEvent.click(screen.getByRole('button', { name: /Save correction|Saving…/ })),
        editorOpen: () => cellInput() !== null,
        draftKept: (kind) => cellInput()?.value === (kind === 'zero' ? '0' : '130'),
      },
    ),
  );
});

describe('Flowsheet add observation: confirm after save', () => {
  const dialog = () => screen.queryByTestId('add-observation-dialog');
  defineSaveConfirmationSuite(() =>
    base(
      (kind) => {
        fireEvent.click(screen.getByTestId('flowsheet-add-observation'));
        fireEvent.change(screen.getByLabelText('Collection time'), { target: { value: '2026-12-12T11:00:00Z' } });
        if (kind === 'zero') fireEvent.change(screen.getByLabelText('New Pain score'), { target: { value: '0' } });
        else fireEvent.change(screen.getByLabelText('New Heart rate'), { target: { value: '120' } });
        fireEvent.change(screen.getByLabelText('New O₂ flow'), { target: { value: '0' } });
      },
      {
        expected: { normal: { heart_rate: 120, oxygen_flow_lpm: 0 }, zero: { oxygen_flow_lpm: 0, pain: 0 } },
        clickSave: () => fireEvent.click(screen.getByRole('button', { name: /Save new observation|Saving…/ })),
        editorOpen: () => dialog() !== null,
        draftKept: (kind) =>
          dialog() !== null &&
          (screen.getByLabelText('Collection time') as HTMLInputElement).value === '2026-12-12T11:00:00Z' &&
          (screen.getByLabelText(kind === 'zero' ? 'New Pain score' : 'New Heart rate') as HTMLInputElement).value === (kind === 'zero' ? '0' : '120'),
      },
    ),
  );
});
