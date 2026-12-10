import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MedicationAdministrationRecord } from './MedicationAdministrationRecord';
import type { MarAdministrationEvent, Patient } from '../lib/types';

const { api, auth } = vi.hoisted(() => ({
  api: {
    getMarReadiness: vi.fn(), getManualMarReadiness: vi.fn(), readManualMarPacket: vi.fn(),
    getMarAssignmentReader: vi.fn(), listMarEvents: vi.fn(), listOrders: vi.fn(),
    getMarHistoryRevision: vi.fn(), getMarBaselineVersion: vi.fn(),
    saveManualMarPacket: vi.fn(), saveMarHistory: vi.fn(), publishManualMarPacketFromHistory: vi.fn(),
  },
  auth: { profile: { id: 'educator', role: 'super_admin', full_name: 'Synthetic educator' } as { id: string; role: string; full_name: string } },
}));
vi.mock('../lib/api', () => ({ emrApi: api }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));

const patient: Patient = {
  id: 'synthetic-patient', roomId: 119, mrn: 'TEST', firstName: 'Synthetic', lastName: 'Patient',
  dateOfBirth: '2000-01-01', gender: 'Other', allergies: [],
};
const saved: MarAdministrationEvent = {
  id: 'dose-1', patientId: patient.id, roomId: 119, assignmentId: null, orderId: null,
  caseVersion: 'room-119-mar-v1', occurrenceKey: 'manual:dose-1', relativeOffsetHours: 4,
  administeredAt: null, medicationName: 'Synthetic antiemetic', category: 'one_time',
  status: 'Given', source: 'authored_scenario', recordVersion: 1,
};
const publishedPacket = () => ({
  status: 'ready', packet: { id: 'packet-1', patientId: patient.id, roomId: 119, caseVersion: 'room-119-mar-v1', revision: 1, events: [{ ...saved }] },
});
const PUBLISH = 'Publish packet from saved history';

let packetPublished = false;
beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  packetPublished = false;
  auth.profile = { id: 'educator', role: 'super_admin', full_name: 'Synthetic educator' };
  api.getMarReadiness.mockResolvedValue(true);
  api.getManualMarReadiness.mockResolvedValue({ available: true, ready: true });
  api.readManualMarPacket.mockImplementation(async () => packetPublished ? publishedPacket() : { status: 'empty', packet: null });
  api.listMarEvents.mockResolvedValue([{ ...saved }]);
  api.listOrders.mockResolvedValue([]);
  api.getMarHistoryRevision.mockResolvedValue(1);
  api.getMarBaselineVersion.mockResolvedValue(null);
});

describe('publishing the first manual MAR packet from saved history', () => {
  it('publishes the saved history at its revision and reopens the room on the packet', async () => {
    api.publishManualMarPacketFromHistory.mockImplementation(async () => {
      packetPublished = true;
      return { ok: true, revision: 1, caseVersion: 'room-119-mar-v1', reused: false };
    });
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    fireEvent.click(await screen.findByRole('button', { name: PUBLISH }));
    await waitFor(() => expect(api.publishManualMarPacketFromHistory).toHaveBeenCalledOnce());
    expect(api.publishManualMarPacketFromHistory).toHaveBeenCalledWith(119, 1, 'room-119-mar-v1', expect.any(String));
    expect(await screen.findByRole('button', { name: 'Save packet' })).toBeDisabled();
    expect(screen.getByText(/Published manual MAR packet revision 1 \(room-119-mar-v1\)/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    // Publishing never writes through the editor save paths.
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
    expect(api.saveMarHistory).not.toHaveBeenCalled();
  });

  it('is not offered once a packet exists, without saved history, or outside admin authoring', async () => {
    packetPublished = true;
    const view = render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    await screen.findByRole('button', { name: 'Save packet' });
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    view.unmount();

    packetPublished = false;
    api.listMarEvents.mockResolvedValue([]);
    api.getMarHistoryRevision.mockResolvedValue(0);
    const empty = render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    expect(await screen.findByText('No medications documented.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    empty.unmount();

    api.listMarEvents.mockResolvedValue([{ ...saved }]);
    api.getMarHistoryRevision.mockResolvedValue(1);
    const readOnly = render(<MedicationAdministrationRecord patient={patient} forceBaseline readOnly />);
    await waitFor(() => expect(api.listMarEvents).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('Loading medication history…')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    readOnly.unmount();

    auth.profile = { id: 'learner', role: 'student', full_name: 'Synthetic learner' };
    render(<MedicationAdministrationRecord patient={patient} />);
    await waitFor(() => expect(screen.queryByText('Loading medication history…')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    expect(api.publishManualMarPacketFromHistory).not.toHaveBeenCalled();
  });

  it('is not offered when the manual packet contract is not ready', async () => {
    api.getManualMarReadiness.mockResolvedValue({ available: false, ready: false });
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    expect(await screen.findByRole('button', { name: 'Edit Synthetic antiemetic' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
  });

  it('requires unsaved MAR edits to be saved first (only saved history is published)', async () => {
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit Synthetic antiemetic' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: 'relativeOffsetHours' }), { target: { value: '6' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save edit' }));
    expect(screen.getByRole('button', { name: PUBLISH })).toBeDisabled();
    expect(screen.getByText(/Save MAR history first/)).toBeInTheDocument();
    expect(api.publishManualMarPacketFromHistory).not.toHaveBeenCalled();
  });

  it('retries an unknown outcome with the SAME request ID and a confirmed refusal with a new one', async () => {
    api.publishManualMarPacketFromHistory
      .mockResolvedValueOnce({ ok: false, error: 'Failed to fetch' })
      .mockResolvedValueOnce({ ok: false, error: 'MANUAL_MAR_HISTORY_REVISION_CONFLICT' })
      .mockResolvedValueOnce({ ok: true, revision: 1, caseVersion: 'room-119-mar-v1', reused: true });
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    fireEvent.click(await screen.findByRole('button', { name: PUBLISH }));
    // Meanwhile the history moved to revision 2 (seen only after the confirmed refusal reloads).
    api.getMarHistoryRevision.mockResolvedValue(2);
    fireEvent.click(await screen.findByRole('button', { name: 'Retry publish' }));
    await waitFor(() => expect(api.publishManualMarPacketFromHistory).toHaveBeenCalledTimes(2));
    const [first, second] = api.publishManualMarPacketFromHistory.mock.calls.map((call) => call[3]);
    expect(second).toBe(first);
    expect(await screen.findByText(/No manual MAR packet was published/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: PUBLISH }));
    await waitFor(() => expect(api.publishManualMarPacketFromHistory).toHaveBeenCalledTimes(3));
    const third = api.publishManualMarPacketFromHistory.mock.calls[2];
    expect(third[3]).not.toBe(first);
    expect(third[1]).toBe(2);
    expect(await screen.findByText(/Already published manual MAR packet revision 1/)).toBeInTheDocument();
  });
});
