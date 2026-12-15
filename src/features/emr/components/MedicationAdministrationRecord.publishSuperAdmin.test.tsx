import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { MedicationAdministrationRecord } from './MedicationAdministrationRecord';
import type { MarAdministrationEvent, Patient } from '../lib/types';

// PR 93 item 18: MAR publishing is Super Admin only. School admins see the MAR read-only with no publish control;
// a server refusal shows one clear, non-retryable message.
const MESSAGE = 'Only Super Admin can publish MAR versions.';
const { api, auth } = vi.hoisted(() => ({
  api: {
    getMarReadiness: vi.fn(), getManualMarReadiness: vi.fn(), readManualMarPacket: vi.fn(),
    getMarAssignmentReader: vi.fn(), listMarEvents: vi.fn(), listOrders: vi.fn(),
    getMarHistoryRevision: vi.fn(), getMarBaselineVersion: vi.fn(),
    saveManualMarPacket: vi.fn(), saveMarHistory: vi.fn(), publishManualMarPacketFromHistory: vi.fn(),
  },
  auth: { profile: { id: 'author', role: 'super_admin', full_name: 'Synthetic author' } as { id: string; role: string; full_name: string } },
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
const PUBLISH = 'Publish packet from saved history';
let packetPublished = false;

beforeEach(() => {
  vi.resetAllMocks();
  window.localStorage.clear();
  packetPublished = false;
  auth.profile = { id: 'author', role: 'super_admin', full_name: 'Synthetic author' };
  api.getMarReadiness.mockResolvedValue(true);
  api.getManualMarReadiness.mockResolvedValue({ available: true, ready: true });
  api.readManualMarPacket.mockImplementation(async () => packetPublished
    ? { status: 'ready', packet: { id: 'packet-1', patientId: patient.id, roomId: 119, caseVersion: 'room-119-mar-v1', revision: 1, events: [{ ...saved }] } }
    : { status: 'empty', packet: null });
  api.listMarEvents.mockResolvedValue([{ ...saved }]);
  api.listOrders.mockResolvedValue([]);
  api.getMarHistoryRevision.mockResolvedValue(1);
  api.getMarBaselineVersion.mockResolvedValue(null);
});

describe('MAR publishing is Super Admin only', () => {
  it('a server refusal of Publish shows the Super Admin message, not a retry prompt', async () => {
    api.publishManualMarPacketFromHistory.mockResolvedValue({ ok: false, error: MESSAGE });
    render(<MedicationAdministrationRecord patient={patient} forceBaseline />);
    fireEvent.click(await screen.findByRole('button', { name: PUBLISH }));
    expect(await screen.findByText(`${MESSAGE} Nothing was published.`)).toBeInTheDocument();
    expect(api.publishManualMarPacketFromHistory).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Retry publish' })).not.toBeInTheDocument();
    expect(screen.queryByText(/Retry Publish/)).not.toBeInTheDocument();
  });

  it.each(['school_admin', 'student', 'test_user'])('%s: no publish or packet save control, MAR still viewable, no publish call', async (role) => {
    auth.profile = { id: `synthetic-${role}`, role, full_name: `Synthetic ${role}` };
    const view = render(<MemoryRouter><MedicationAdministrationRecord patient={patient} forceBaseline={false} /></MemoryRouter>);
    expect((await screen.findAllByText('Synthetic antiemetic')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: PUBLISH })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save packet|Save MAR history|Resume frozen save/ })).not.toBeInTheDocument();
    view.unmount();

    packetPublished = true;
    render(<MemoryRouter><MedicationAdministrationRecord patient={patient} forceBaseline={false} /></MemoryRouter>);
    expect((await screen.findAllByText('Synthetic antiemetic')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Save packet|Add medication\/event/ })).not.toBeInTheDocument();
    expect(api.publishManualMarPacketFromHistory).not.toHaveBeenCalled();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
    expect(api.saveMarHistory).not.toHaveBeenCalled();
  });
});
