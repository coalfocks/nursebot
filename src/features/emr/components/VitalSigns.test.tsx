import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VitalSignsComponent } from './VitalSigns';
import type { Patient, VitalSigns } from '../lib/types';

const { api, auth } = vi.hoisted(() => ({
  api: { listVitals: vi.fn(), getRoomContext: vi.fn(), updateVitalRow: vi.fn(), addVitals: vi.fn() },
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
    await waitFor(() => expect(api.updateVitalRow).toHaveBeenCalledWith('vital-1', { respiratoryRate: 18 }));
    await waitFor(() => expect(screen.queryByText('Edit vital sign')).not.toBeInTheDocument());
    openTable();
    expect(await screen.findAllByText('18')).not.toHaveLength(0);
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
