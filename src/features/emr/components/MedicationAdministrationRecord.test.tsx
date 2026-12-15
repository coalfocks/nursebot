import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MedicationAdministrationRecord } from './MedicationAdministrationRecord';
import type { MarAdministrationEvent, Patient } from '../lib/types';

const { api, auth } = vi.hoisted(() => ({
  api: {
    getMarReadiness: vi.fn(), getManualMarReadiness: vi.fn(), readManualMarPacket: vi.fn(),
    getMarAssignmentReader: vi.fn(), listMarEvents: vi.fn(), listOrders: vi.fn(),
    getMarHistoryRevision: vi.fn(), getMarBaselineVersion: vi.fn(),
    saveManualMarPacket: vi.fn(), saveMarHistory: vi.fn(),
  },
  auth: { profile: { id: 'educator', role: 'super_admin', full_name: 'Synthetic educator' } },
}));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));

const patient: Patient = {
  id: 'synthetic-patient', roomId: 24, mrn: 'TEST', firstName: 'Synthetic', lastName: 'Patient',
  dateOfBirth: '2000-01-01', gender: 'Other', allergies: [],
};
const event: MarAdministrationEvent = {
  id: 'dose-1', patientId: patient.id, roomId: 24, assignmentId: null, orderId: null,
  caseVersion: 'room-24-mar-v1', occurrenceKey: 'manual:dose-1', relativeOffsetHours: 18.5,
  administeredAt: null, medicationName: 'Synthetic medication', category: 'scheduled',
  status: 'Held', source: 'authored_scenario', recordVersion: 2,
};
const packet = () => ({
  status: 'ready', packet: {
    id: 'packet-1', patientId: patient.id, roomId: 24, caseVersion: 'room-24-mar-v1',
    revision: 2, events: [{ ...event }],
  },
});

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  auth.profile = { id: 'educator', role: 'super_admin', full_name: 'Synthetic educator' };
  api.getMarReadiness.mockResolvedValue(true);
  api.getManualMarReadiness.mockResolvedValue({ available: true, ready: true });
  api.readManualMarPacket.mockImplementation(async () => packet());
  api.listMarEvents.mockResolvedValue([]);
  api.listOrders.mockResolvedValue([]);
  api.getMarHistoryRevision.mockResolvedValue(0);
  api.getMarBaselineVersion.mockResolvedValue(null);
});

describe('admin MAR source selection and scoped editing', () => {
  // Item 16: school admins view the case packet read-only (edit disabled); Super Admin edits it.
  it.each([['super_admin', true, true], ['school_admin', false, false]] as const)('shows saved manual history to %s when both contracts are ready, without generating or saving', async (role, forceBaseline, editable) => {
    auth.profile.role = role;
    render(<MemoryRouter><MedicationAdministrationRecord patient={patient} forceBaseline={forceBaseline} /></MemoryRouter>);
    const edit = await screen.findByRole('button', { name: 'Edit Synthetic medication' });
    if (editable) expect(edit).toBeEnabled(); else expect(edit).toBeDisabled();
    expect(screen.getAllByText('18.5h prior').length).toBeGreaterThan(0);
    expect(api.readManualMarPacket).toHaveBeenCalledWith(patient.id, 24, null, 'room-24-mar-v1');
    expect(api.listMarEvents).not.toHaveBeenCalled();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
    expect(api.saveMarHistory).not.toHaveBeenCalled();
  });

  it('saves an exact fractional timing edit to the original packet revision and reads it after reopening', async () => {
    let saved = packet();
    api.readManualMarPacket.mockImplementation(async () => structuredClone(saved));
    api.saveManualMarPacket.mockImplementation(async (value) => {
      saved = { status: 'ready', packet: { ...saved.packet, revision: 3, events: structuredClone(value.events) } };
      return { ok: true, revision: 3 };
    });
    const view = render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Synthetic medication' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'relativeOffsetHours' }), { target: { value: '6.25' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save packet' }));
    await waitFor(() => expect(api.saveManualMarPacket).toHaveBeenCalledOnce());
    expect(api.saveManualMarPacket).toHaveBeenCalledWith(expect.objectContaining({
      patientId: patient.id, roomId: 24, caseVersion: 'room-24-mar-v1', revision: 2,
      events: [expect.objectContaining({ id: 'dose-1', occurrenceKey: 'manual:dose-1', relativeOffsetHours: 6.25, status: 'Held' })],
    }), expect.any(String));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save packet' })).toBeDisabled());
    view.unmount();
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    await screen.findByRole('button', { name: 'Edit Synthetic medication' });
    expect(screen.getAllByText('6.25h prior').length).toBeGreaterThan(0);
    expect(screen.queryByText('18.5h prior')).not.toBeInTheDocument();
    expect(api.saveMarHistory).not.toHaveBeenCalled();
  });

  it('rejects out-of-range administration timing before changing the saved event', async () => {
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Synthetic medication' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'relativeOffsetHours' }), { target: { value: '73' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save edit' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Administration timing must be between 0 and 72 prior hours.');
    expect(screen.getByRole('button', { name: 'Save packet' })).toBeDisabled();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
  });

  it('preserves the automatic baseline path when there is no manual packet', async () => {
    api.readManualMarPacket.mockResolvedValue({ status: 'empty', packet: null });
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    await waitFor(() => expect(api.listMarEvents).toHaveBeenCalledWith(patient.id, undefined, 24, 'room-24-mar-v1', expect.any(Function)));
    expect(await screen.findByText('No medications documented.')).toBeInTheDocument();
  });

  it('does not hide a failed packet read by falling back to the automatic table', async () => {
    api.readManualMarPacket.mockResolvedValue({ status: 'unavailable', packet: null, error: 'Packet read denied' });
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    await waitFor(() => expect(screen.queryByText('Loading medication history…')).not.toBeInTheDocument());
    expect(api.listMarEvents).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Packet read denied');
    expect(screen.queryByRole('button', { name: 'Save packet' })).not.toBeInTheDocument();
  });

  it('keeps assignment snapshots on their pinned reader and disables educator editing of them', async () => {
    api.getMarAssignmentReader.mockResolvedValue({ reader: 'manual', caseVersion: 'room-24-mar-v1' });
    render(<MedicationAdministrationRecord patient={patient} assignmentId="assignment-1" caseVersion="room-24-mar-v1" />);
    expect(await screen.findByRole('button', { name: 'Edit Synthetic medication' })).toBeDisabled();
    expect(api.readManualMarPacket).toHaveBeenCalledWith(patient.id, 24, 'assignment-1', 'room-24-mar-v1');
    expect(api.getMarReadiness).not.toHaveBeenCalled();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
  });

  it('does not allow an editor or unsaved timing change to cross rooms', async () => {
    api.readManualMarPacket.mockImplementation(async (_id, roomId) => roomId === 24 ? packet() : { status: 'empty', packet: null });
    const view = render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Synthetic medication' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'relativeOffsetHours' }), { target: { value: '4.75' } });
    view.rerender(<MedicationAdministrationRecord patient={{ ...patient, id: 'other-patient', roomId: 25 }} forceBaseline />);
    expect(await screen.findByText('No medications documented.')).toBeInTheDocument();
    expect(screen.queryByRole('spinbutton', { name: 'relativeOffsetHours' })).not.toBeInTheDocument();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
  });
});
