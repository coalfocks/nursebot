import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('reading an attempt without changing the chart', () => {
  const view = (id = 'attempt') => (
    <MedicationAdministrationRecord patient={patient} assignmentId={id} caseVersion={event.caseVersion} readOnly />
  );
  beforeEach(() => {
    auth.profile = { id: 'student', role: 'student', full_name: 'Test learner' };
    api.getMarAssignmentReader.mockResolvedValue({ reader: 'manual', caseVersion: event.caseVersion });
  });

  it.each([401, 24])('recognizes a saved packet with no administrations in room %i', async roomId => {
    const caseVersion = 'room-' + roomId + '-mar-v1';
    api.getMarAssignmentReader.mockResolvedValue({ reader: 'manual', caseVersion });
    api.readManualMarPacket.mockResolvedValue({
      status: 'ready', packet: { ...packet().packet, roomId, caseVersion, events: [] },
    });
    render(<MedicationAdministrationRecord patient={{ ...patient, roomId }} assignmentId="attempt" caseVersion={caseVersion} readOnly />);
    expect(await screen.findByText(/No medication administrations were recorded for this attempt/i)).toBeInTheDocument();
    expect(screen.queryByText(/no manual MAR snapshot/i)).not.toBeInTheDocument();
    expect(api.listMarEvents).not.toHaveBeenCalled();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
  });

  it('distinguishes an absent packet from an empty snapshot and retries the exact assignment', async () => {
    api.readManualMarPacket.mockResolvedValueOnce({ status: 'empty', packet: null });
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'Retry medication history' }));
    expect(await screen.findAllByText('Synthetic medication')).toHaveLength(2);
    expect(api.readManualMarPacket.mock.calls).toEqual(Array(2).fill([patient.id, 24, 'attempt', event.caseVersion]));
    expect(api.listMarEvents).not.toHaveBeenCalled();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
  });

  it.each([{ patientId: 'other' }, { roomId: 25 }, { caseVersion: 'changed' }])('rejects a packet from another scope (%j)', async mismatch => {
    api.readManualMarPacket.mockResolvedValue({ status: 'ready', packet: { ...packet().packet, ...mismatch } });
    render(view());
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be verified/i);
    expect(screen.queryByText('Synthetic medication')).not.toBeInTheDocument();
  });

  it('does not switch to a different version supplied by the reader', async () => {
    api.getMarAssignmentReader.mockResolvedValue({ reader: 'manual', caseVersion: 'unrelated' });
    render(view());
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not be verified/i);
    expect(api.readManualMarPacket).not.toHaveBeenCalled();
  });

  it.each(['listMarEvents', 'listOrders'] as const)('does not present a failed %s as an empty MAR', async key => {
    api.getMarAssignmentReader.mockResolvedValue({ reader: 'automatic', caseVersion: event.caseVersion });
    api.getMarBaselineVersion.mockResolvedValue({ caseVersion: event.caseVersion, contentHash: 'same' });
    api[key].mockImplementationOnce(async (_p, _a, _r, ...args) => {
      const onError = args.find(arg => typeof arg === 'function');
      onError?.('Temporarily unavailable');
      return [];
    });
    render(view());
    expect(await screen.findByRole('button', { name: 'Retry medication history' })).toBeInTheDocument();
    expect(screen.queryByText('No medications documented.')).not.toBeInTheDocument();
    expect(api.saveMarHistory).not.toHaveBeenCalled();
  });

  it('explains an empty search result and restores the complete history without a new read', async () => {
    render(view());
    await screen.findByRole('button', { name: 'View history' });
    fireEvent.change(screen.getByPlaceholderText('Search medication'), { target: { value: 'absent' } });
    expect(screen.getByText('No medications match these filters.')).toBeInTheDocument();
    expect(screen.queryByText('Synthetic medication')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('button', { name: 'View history' })).toBeInTheDocument();
    expect(api.readManualMarPacket).toHaveBeenCalledTimes(1);
  });
  it('offers retry after a rejected read without exposing internal errors', async () => {
    api.getMarAssignmentReader.mockRejectedValueOnce(new Error('private failure details'));
    render(view());
    expect(await screen.findByRole('alert')).not.toHaveTextContent('private failure details');
    fireEvent.click(screen.getByRole('button', { name: 'Retry medication history' }));
    await screen.findByRole('button', { name: 'View history' });
  });

  it('ignores a delayed reply after the same attempt is retried', async () => {
    vi.useFakeTimers();
    try {
      let finish!: (data: ReturnType<typeof packet>) => void;
      api.readManualMarPacket.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
      render(view());
      await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
      fireEvent.click(screen.getByRole('button', { name: 'Retry medication history' }));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      const late = packet();
      late.packet.events[0].medicationName = 'Outdated medication';
      await act(async () => finish(late));
      expect(screen.queryByText('Outdated medication')).not.toBeInTheDocument();
      expect(screen.getAllByText('Synthetic medication')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps medication orders separate from recorded doses for the selected attempt', async () => {
    const order = { id: 'prn', patientId: patient.id, assignmentId: 'attempt', category: 'Medication',
      orderName: 'Synthetic PRN', status: 'Active', dose: '5 mg', route: 'PO', frequency: 'PRN' };
    api.listOrders.mockResolvedValue([
      order,
      { ...order, id: 'lab', category: 'Lab', orderName: 'Synthetic lab' },
      { ...order, id: 'wrong', assignmentId: 'elsewhere', orderName: 'Wrong attempt' },
      { ...order, id: 'other', patientId: 'other', orderName: 'Other patient' },
      { ...order, id: 'old', dose: '2 mg', status: 'Discontinued', orderName: 'Previous order' },
    ]);
    const chart = render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'View medication orders' }));
    expect(await screen.findByText('Synthetic PRN')).toBeInTheDocument();
    expect(screen.getByText('5 mg · PO · PRN')).toBeInTheDocument();
    expect(screen.getByText('Discontinued')).toBeInTheDocument();
    expect(screen.queryByText('Synthetic lab')).not.toBeInTheDocument();
    expect(screen.queryByText('Wrong attempt')).not.toBeInTheDocument();
    expect(screen.queryByText('Other patient')).not.toBeInTheDocument();
    expect(screen.queryByText('Given')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'View history' })).toHaveLength(1);
    expect(api.listOrders).toHaveBeenCalledWith(patient.id, 'attempt', 24, expect.any(Function), expect.any(Function));
    chart.rerender(view('next'));
    await screen.findByRole('button', { name: 'View medication orders' });
    expect(screen.queryByText('Synthetic PRN')).not.toBeInTheDocument();
    expect(api.saveManualMarPacket).not.toHaveBeenCalled();
  });

  it('keeps the MAR available when the order read fails and can retry just orders', async () => {
    api.listOrders.mockImplementationOnce(async (_p, _a, _r, fail) => { fail(); return []; });
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'View medication orders' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry medication orders' }));
    expect(await screen.findByText('No medication orders in this chart.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'View history' })).toBeInTheDocument();
    expect(api.readManualMarPacket).toHaveBeenCalledTimes(1);
  });

  it('shows older doses by default and still supports narrowing and restoring the window', async () => {
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'View history' }));
    expect(screen.getByText('18.5 hours prior')).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Medication history window' }), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('option', { name: '12 hours' }), { key: 'Enter' });
    expect(screen.queryByText('18.5 hours prior')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Show 72 hours' }));
    expect(screen.getByText('18.5 hours prior')).toBeInTheDocument();
  });

  it('does not claim an empty MAR when the automatic baseline cannot be confirmed', async () => {
    api.getMarAssignmentReader.mockResolvedValue({ reader: 'automatic', caseVersion: event.caseVersion });
    render(view());
    expect(await screen.findByRole('button', { name: 'Retry medication history' })).toBeInTheDocument();
    expect(screen.queryByText('No medications documented.')).not.toBeInTheDocument();
  });

  it('retains all four timed entries, groups duplicate details, and labels one hour correctly', async () => {
    const history = packet();
    history.packet.events = [1, 8, 18.5, 36].map((hours, i) => ({
      ...event, id: 'entry-' + i, occurrenceKey: 'entry-' + i, relativeOffsetHours: hours,
      administeredDose: 'Test dose', route: 'Test route', status: 'Given' as const,
    }));
    api.readManualMarPacket.mockResolvedValue(history);
    render(view());
    fireEvent.click(await screen.findByRole('button', { name: 'View history' }));
    expect(screen.getByText('Test dose · Test route · Given (4 entries)')).toBeInTheDocument();
    for (const time of ['1 hour prior', '8 hours prior', '18.5 hours prior', '36 hours prior']) {
      expect(screen.getByText(time)).toBeInTheDocument();
    }
  });
});
