import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VitalSignsComponent } from './VitalSigns';
import type { Patient, VitalSigns } from '../lib/types';

const { api, auth } = vi.hoisted(() => ({
  api: { listVitals: vi.fn(), getRoomContext: vi.fn(), updateVitalRow: vi.fn(), addVitals: vi.fn(), correctFlowsheetVital: vi.fn(), listFlowsheetVitals: vi.fn() },
  auth: { profile: { id: 'educator', role: 'super_admin', full_name: 'Synthetic educator' } },
}));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../../../lib/supabase', () => ({ supabase: { functions: { invoke: vi.fn() } } }));

const patient: Patient = {
  id: 'synthetic-patient', roomId: 57, mrn: 'TEST', firstName: 'Synthetic', lastName: 'Patient',
  dateOfBirth: '2000-01-01', gender: 'Other', allergies: [],
};
const row = (extra: Partial<VitalSigns> = {}): VitalSigns => ({
  id: 'vital-1', patientId: patient.id, assignmentId: null, roomId: null, overrideScope: 'baseline',
  timestamp: '2026-12-01T10:00:00Z', temperature: 98.6, heartRate: 110,
  bloodPressureSystolic: 122, bloodPressureDiastolic: 76, respiratoryRate: 118,
  oxygenSaturation: 99, pain: 2, ...extra,
});

const openTable = () => fireEvent.mouseDown(screen.getByRole('tab', { name: 'Data Table' }));

beforeEach(() => {
  vi.resetAllMocks();
  auth.profile = { id: 'educator', role: 'super_admin', full_name: 'Synthetic educator' };
  api.getRoomContext.mockResolvedValue({ data: null, error: null });
  api.listVitals.mockResolvedValue([row()]);
  api.updateVitalRow.mockResolvedValue(row({ respiratoryRate: 18 }));
  // Server stand-in: the correction is recorded with the request key; the confirming fresh read goes through listVitals.
  api.correctFlowsheetVital.mockImplementation(async (input: { clientRequestId: string }) => {
    const v2 = row({ id: 'vital-2', roomId: 57, respiratoryRate: 18, version: 2, correctsVitalId: 'vital-1', clientRequestId: input.clientRequestId });
    api.listVitals.mockResolvedValue([v2]);
    return { ok: true, vital: v2, rowId: 'vital-2', rowVersion: 2 };
  });
  api.listFlowsheetVitals.mockImplementation(async (pid: string, aid?: string, roomId?: number) =>
    (((await api.listVitals(pid, aid, roomId)) as VitalSigns[] | undefined) ?? []).map((v) => ({ ...v, previous: [], corrected: Boolean(v.correctsVitalId) })),
  );
});

describe('admin vital row editor', () => {
  it('saves only the edited field against the existing row id and shows the reopened value', async () => {
    render(<VitalSignsComponent patient={patient} />);
    await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
    openTable();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByText('Edit vital sign');
    const rr = within(dialog.closest('div')!.parentElement as HTMLElement).getByLabelText('Respiratory rate (/min)');
    fireEvent.change(rr, { target: { value: '18' } });
    api.listVitals.mockResolvedValue([row({ respiratoryRate: 18 })]);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    // Super Admin + room context: audited, prospective correction (new version), never an in-place UPDATE.
    await waitFor(() =>
      expect(api.correctFlowsheetVital).toHaveBeenCalledWith(
        { vitalId: 'vital-1', patientId: 'synthetic-patient', roomId: 57, baseVersion: 1, values: { respiratory_rate: 18 }, clientRequestId: expect.any(String) },
        expect.anything(),
      ),
    );
    expect(api.updateVitalRow).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Edit vital sign')).not.toBeInTheDocument());
    expect(screen.getByText(/Correction saved \(version 2\)/)).toBeInTheDocument();
    openTable();
    expect(await screen.findAllByText('18')).not.toHaveLength(0);
  });

  it('keeps the draft and shows the conflict when another editor saved first', async () => {
    api.correctFlowsheetVital.mockResolvedValue({ ok: false, kind: 'conflict', message: 'Someone else changed this reading. Reload to see the saved value; your draft is kept.' });
    render(<VitalSignsComponent patient={patient} />);
    await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
    openTable();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByText('Edit vital sign');
    const rr = within(dialog.closest('div')!.parentElement as HTMLElement).getByLabelText('Respiratory rate (/min)');
    fireEvent.change(rr, { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Someone else changed this reading/)).toBeInTheDocument();
    expect(api.correctFlowsheetVital).toHaveBeenCalledWith(expect.objectContaining({ values: { respiratory_rate: 20 } }), expect.anything());
    expect((within(dialog.closest('div')!.parentElement as HTMLElement).getByLabelText('Respiratory rate (/min)') as HTMLInputElement).value).toBe('20');
  });

  it('without a room context falls back to the legacy row update', async () => {
    render(<VitalSignsComponent patient={{ ...patient, roomId: null }} />);
    await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
    openTable();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByText('Edit vital sign');
    const rr = within(dialog.closest('div')!.parentElement as HTMLElement).getByLabelText('Respiratory rate (/min)');
    fireEvent.change(rr, { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.updateVitalRow).toHaveBeenCalledWith('vital-1', { respiratoryRate: 18 }));
    expect(api.correctFlowsheetVital).not.toHaveBeenCalled();
  });

  const editLegacyRr = async (value: string) => {
    render(<VitalSignsComponent patient={{ ...patient, roomId: null }} />);
    await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
    openTable();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByText('Edit vital sign');
    fireEvent.change(within(dialog.closest('div')!.parentElement as HTMLElement).getByLabelText('Respiratory rate (/min)'), { target: { value } });
  };

  it('legacy row update reports "updated" only after a fresh read shows the submitted value', async () => {
    await editLegacyRr('18');
    api.updateVitalRow.mockImplementation(async () => {
      api.listVitals.mockResolvedValue([row({ respiratoryRate: 18 })]);
      return row({ respiratoryRate: 18 });
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Vital sign updated.')).toBeInTheDocument();
    expect(screen.queryByText('Edit vital sign')).not.toBeInTheDocument();
  });

  it('legacy row update false success (fresh read still has the old value) keeps the editor and warns', async () => {
    await editLegacyRr('18');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Couldn’t confirm this was saved/)).toBeInTheDocument();
    expect(screen.getByText('Edit vital sign')).toBeInTheDocument();
    expect(screen.queryByText('Vital sign updated.')).not.toBeInTheDocument();
    expect(api.updateVitalRow).toHaveBeenCalledTimes(1);
  });

  it('blocks save and shows the validation error for an impossible value', async () => {
    render(<VitalSignsComponent patient={patient} />);
    await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
    openTable();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByText('Edit vital sign');
    const hr = within(dialog.closest('div')!.parentElement as HTMLElement).getByLabelText('Heart rate (bpm)');
    fireEvent.change(hr, { target: { value: '900' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Heart rate must be 20–250 bpm.')).toBeInTheDocument();
    expect(api.updateVitalRow).not.toHaveBeenCalled();
  });

  it('does not render the editor controls for non-admin profiles', async () => {
    auth.profile = { id: 'learner', role: 'student', full_name: 'Synthetic learner' };
    render(<VitalSignsComponent patient={patient} />);
    await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
    openTable();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });
});

describe('VitalSigns chart isolation (Data Table editor)', () => {
  const PB: Patient = { ...patient, id: 'other-patient', roomId: 58 };
  it('switching patient closes the editor and a late save from the previous patient cannot touch the new chart', async () => {
    let resolveSave!: (v: unknown) => void;
    api.correctFlowsheetVital.mockReturnValue(new Promise((r) => { resolveSave = r; }));
    api.listVitals.mockImplementation(async (pid: string) => (pid === PB.id ? [row({ id: 'vb', patientId: PB.id, heartRate: 66 })] : [row()]));
    const { rerender } = render(<VitalSignsComponent patient={patient} />);
    await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
    openTable();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByText('Edit vital sign');
    fireEvent.change(within(dialog.closest('div')!.parentElement as HTMLElement).getByLabelText('Respiratory rate (/min)'), { target: { value: '18' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    rerender(<VitalSignsComponent patient={PB} />);
    expect(screen.queryByText('Edit vital sign')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('66').length).toBeGreaterThan(0));
    const before = api.listVitals.mock.calls.length;
    resolveSave({ ok: true, vital: row({ id: 'vital-2', respiratoryRate: 18, version: 2 }) });
    await new Promise((r) => setTimeout(r, 0));
    expect(api.listVitals.mock.calls.slice(before).some(([pid]) => pid === patient.id)).toBe(false);
    expect(screen.queryByText(/Correction saved/)).not.toBeInTheDocument();
    expect(screen.queryByText('Edit vital sign')).not.toBeInTheDocument();
    expect(screen.getAllByText('66').length).toBeGreaterThan(0);
  });

  it('a late conflict or error for the previous patient never lands on the next patient\'s open editor', async () => {
    for (const late of [
      { ok: false, kind: 'conflict', message: 'Someone else changed this reading. Reload to see the saved value; your draft is kept.' },
      { ok: false, kind: 'error', message: 'A-only failure' },
    ]) {
      let resolveSave!: (v: unknown) => void;
      api.correctFlowsheetVital.mockReset();
      api.correctFlowsheetVital.mockReturnValue(new Promise((r) => { resolveSave = r; }));
      api.listVitals.mockImplementation(async (pid: string) => (pid === PB.id ? [row({ id: 'vb', patientId: PB.id, heartRate: 66 })] : [row()]));
      const { rerender, unmount } = render(<VitalSignsComponent patient={patient} />);
      await waitFor(() => expect(screen.getAllByText('110').length).toBeGreaterThan(0));
      openTable();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      const dialogA = await screen.findByText('Edit vital sign');
      fireEvent.change(within(dialogA.closest('div')!.parentElement as HTMLElement).getByLabelText('Respiratory rate (/min)'), { target: { value: '18' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      rerender(<VitalSignsComponent patient={PB} />);
      await waitFor(() => expect(screen.getAllByText('66').length).toBeGreaterThan(0));
      openTable();
      fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
      const dialogB = (await screen.findByText('Edit vital sign')).closest('div')!.parentElement as HTMLElement;
      fireEvent.change(within(dialogB).getByLabelText('Heart rate (bpm)'), { target: { value: '77' } });
      const before = api.listVitals.mock.calls.length;
      resolveSave(late);
      await new Promise((r) => setTimeout(r, 0));
      expect(screen.queryByText(late.message)).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect((within(dialogB).getByLabelText('Heart rate (bpm)') as HTMLInputElement).value).toBe('77');
      expect(api.listVitals.mock.calls.slice(before).some(([pid]) => pid === patient.id)).toBe(false);
      unmount();
    }
  });
});

describe('weight card without charted vitals', () => {
  it('still shows the resolved weight (patient record, else Not recorded) when no vitals are charted', async () => {
    api.listVitals.mockResolvedValue([]);
    const { unmount } = render(<VitalSignsComponent patient={{ ...patient, weightKg: 58 }} />);
    expect(await screen.findByTestId('vitals-weight')).toHaveTextContent('58 kg');
    expect(screen.getByTestId('vitals-weight-source')).toHaveTextContent(/patient record/i);
    unmount();
    render(<VitalSignsComponent patient={{ ...patient, weightKg: undefined }} />);
    expect(await screen.findByTestId('vitals-weight')).toHaveTextContent('Not recorded');
  });
});
