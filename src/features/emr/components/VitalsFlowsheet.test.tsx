import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VitalsFlowsheet } from './VitalsFlowsheet';
import type { Patient } from '../lib/types';
import type { FlowsheetObservation } from '../lib/vitalFlowsheet';

const { api } = vi.hoisted(() => ({
  api: { spaceRoutineHistory: vi.fn(), listFlowsheetVitals: vi.fn(), correctFlowsheetVital: vi.fn(), addFlowsheetObservation: vi.fn() },
}));
vi.mock('../lib/api', () => ({ emrApi: api }));

const patient: Patient = { id: 'p', roomId: 3102, mrn: 'SYN', firstName: 'Syn', lastName: 'Patient', dateOfBirth: '2000-01-01', gender: 'Other', allergies: [] };
const obs = (id: string, timestamp: string, extra: Partial<FlowsheetObservation> = {}): FlowsheetObservation => ({
  id, patientId: 'p', roomId: 3102, overrideScope: 'room', timestamp, version: 1, previous: [], corrected: false, ...extra,
});
const t1 = obs('t1', '2026-12-12T08:00:00Z', { heartRate: 112, pain: 6, oxygenDevice: 'Nasal cannula', oxygenFlowLpm: 2, temperatureRaw: 98.6 });
const t3 = obs('t3', '2026-12-12T10:00:00Z', { heartRate: 92, pain: 0, oxygenDevice: 'Room air', oxygenFlowLpm: 0, oxygenSaturation: 96 });

beforeEach(() => {
  vi.resetAllMocks();
  api.listFlowsheetVitals.mockResolvedValue([t1, t3]);
});

const hrRow = () => screen.getByTestId('flowsheet-row-heartRate');

describe('VitalsFlowsheet', () => {
  it('renders time columns ascending with SpO2, O2 device/flow and zero pain/flow as 0', async () => {
    render(<VitalsFlowsheet patient={patient} canEdit={false} />);
    const cols = await screen.findAllByTestId('flowsheet-time-column');
    expect(cols.map(c => c.textContent)).toEqual(['2h earlier', 'Latest']);
    expect(cols[0]).not.toHaveAttribute('title');
    expect(cols.map((c) => c.getAttribute('data-collected-at'))).toEqual([t1.timestamp, t3.timestamp]);
    expect(within(screen.getByTestId('flowsheet-row-pain')).getAllByTestId('cell-value').map((c) => c.textContent)).toEqual(['6', '0']);
    expect(within(screen.getByTestId('flowsheet-row-oxygenFlowLpm')).getAllByTestId('cell-value').map((c) => c.textContent)).toEqual(['2', '0']);
    expect(within(screen.getByTestId('flowsheet-row-oxygenDevice')).getAllByTestId('cell-value').map((c) => c.textContent)).toEqual(['Nasal cannula', 'Room air']);
    expect(within(screen.getByTestId('flowsheet-row-temperatureRaw')).getAllByTestId('cell-value')[0].textContent).toBe('98.6 °F');
  });

  it('learner view is read-only: no Add observation, no correction buttons, no markers', async () => {
    api.listFlowsheetVitals.mockResolvedValue([{ ...t1, corrected: true, version: 2, previous: [obs('t0', t1.timestamp, { heartRate: 100 })] }, t3]);
    render(<VitalsFlowsheet patient={patient} assignmentId="attempt" canEdit />);
    await screen.findAllByTestId('flowsheet-time-column');
    expect(screen.queryByTestId('flowsheet-add-observation')).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByTestId('correction-marker')).toBeNull();
  });

  it('anchors a first reading to admission instead of the authoring clock', async () => {
    api.listFlowsheetVitals.mockResolvedValue([]);
    api.addFlowsheetObservation.mockResolvedValue({ok:false, error:'Rejected'});
    render(<VitalsFlowsheet patient={{...patient, admissionDate:'2025-01-10T10:00:00Z'}} canEdit />);
    fireEvent.click(await screen.findByTestId('flowsheet-add-observation'));
    expect(screen.getByRole('dialog')).toHaveTextContent('Hours from admission');
    fireEvent.change(screen.getByLabelText('Collection time'), {target:{value:'0.5'}});
    fireEvent.change(screen.getByLabelText('New Heart rate'), {target:{value:'86'}});
    fireEvent.click(screen.getByText('Save new observation'));
    await waitFor(() => expect(api.addFlowsheetObservation).toHaveBeenCalledWith(
      expect.objectContaining({collectedAt:'2025-01-10T09:30:00.000Z'}), expect.anything()));
  });

  it('discloses when a first observation lacks an admission time', async () => {
    api.listFlowsheetVitals.mockResolvedValue([]);
    render(<VitalsFlowsheet patient={patient} canEdit />);
    fireEvent.click(await screen.findByTestId('flowsheet-add-observation'));
    expect(screen.getByRole('dialog')).toHaveTextContent('Admission time unavailable');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('case start');
  });

  it('prefills only the time, preserves partial inputs and refuses to duplicate a collection', async () => {
    render(<VitalsFlowsheet patient={patient} canEdit schedule={{label:'q4h', hours:4}} />);
    fireEvent.click(await screen.findByTestId('flowsheet-add-observation'));
    expect(screen.getByLabelText('Collection time')).toHaveValue('4');
    fireEvent.click(screen.getByText('q8h'));
    expect(screen.getByLabelText('Collection time')).toHaveValue('8');
    const hr = screen.getByLabelText('New Heart rate');
    expect(hr).toHaveValue('');
    fireEvent.change(hr, {target:{value:'85'}});
    fireEvent.keyDown(hr, {key:'Enter'});
    expect(screen.getByLabelText('New Blood pressure')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Collection time'), {target:{value:'2'}});
    fireEvent.click(screen.getByText('Save new observation'));
    expect(screen.getByRole('alert')).toHaveTextContent('already exists');
    expect(api.addFlowsheetObservation).not.toHaveBeenCalled();
    expect(hr).toHaveValue('85');
  });

  it('correct vs add are distinct controls calling distinct APIs', async () => {
    render(<VitalsFlowsheet patient={patient} canEdit />);
    await screen.findAllByTestId('flowsheet-time-column');
    fireEvent.click(within(hrRow()).getAllByRole('button')[0]);
    expect(screen.getByRole('button', { name: 'Save correction' })).toBeInTheDocument();
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByTestId('flowsheet-add-observation'));
    expect(screen.getByTestId('add-observation-dialog')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save correction' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Collection time'), { target: { value: '1' } });
    fireEvent.change(screen.getByLabelText('New Pain score'), { target: { value: '0' } });
    api.addFlowsheetObservation.mockImplementation(async (input: { clientRequestId: string }) => {
      const added = obs('new', '2026-12-12T09:00:00.000Z', { pain: 0, effectiveFrom: '2026-12-13T03:00:00Z', editedBy: 'sa', clientRequestId: input.clientRequestId });
      api.listFlowsheetVitals.mockResolvedValue([t1, added, t3]);
      return { ok: true, vital: added, rowId: 'new', rowVersion: 1 };
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save new observation' }));
    await waitFor(() => expect(api.addFlowsheetObservation).toHaveBeenCalledWith({ roomId: 3102, patientId: 'p', collectedAt: '2026-12-12T09:00:00.000Z', values: { pain: 0 }, clientRequestId: expect.any(String) }, { signal: expect.any(AbortSignal) }));
    expect(api.correctFlowsheetVital).not.toHaveBeenCalled();
    expect(await screen.findByTestId('flowsheet-readback')).toHaveTextContent('new observation');
    expect(screen.getByTestId('readback-pain').textContent).toBe('0');
  });

  it.each([
    [98.41999999999999, '98.42'],
    [36.800000000000004, '36.8'],
    [98.425, '98.425'],
  ] as const)('removes conversion noise but preserves precise temperature %s in the draft', async (raw, expected) => {
    api.listFlowsheetVitals.mockResolvedValue([{ ...t1, temperatureRaw: raw }, t3]);
    render(<VitalsFlowsheet patient={patient} canEdit />);
    fireEvent.click(await screen.findByRole('button', { name: 'Correct Temperature at 2h earlier' }));
    expect(screen.getByLabelText('Correct Temperature')).toHaveValue(expected);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(api.correctFlowsheetVital).not.toHaveBeenCalled();
  });

  it('inline correction: validation error keeps the draft and does not call the API', async () => {
    render(<VitalsFlowsheet patient={patient} canEdit />);
    await screen.findAllByTestId('flowsheet-time-column');
    fireEvent.click(within(hrRow()).getAllByRole('button')[0]);
    fireEvent.change(screen.getByLabelText('Correct Heart rate'), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect((screen.getByLabelText('Correct Heart rate') as HTMLInputElement).value).toBe('9999');
    expect(api.correctFlowsheetVital).not.toHaveBeenCalled();
  });

  it('inline correction: 409 keeps the draft, shows the conflict and reloads', async () => {
    api.correctFlowsheetVital.mockResolvedValue({ ok: false, kind: 'conflict', message: 'Someone else changed this reading.' });
    render(<VitalsFlowsheet patient={patient} canEdit />);
    await screen.findAllByTestId('flowsheet-time-column');
    fireEvent.click(within(hrRow()).getAllByRole('button')[0]);
    fireEvent.change(screen.getByLabelText('Correct Heart rate'), { target: { value: '130' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    expect(await screen.findByText('Someone else changed this reading.')).toBeInTheDocument();
    expect((screen.getByLabelText('Correct Heart rate') as HTMLInputElement).value).toBe('130');
    expect(api.correctFlowsheetVital).toHaveBeenCalledWith({ vitalId: 't1', patientId: 'p', roomId: 3102, baseVersion: 1, values: { heart_rate: 130 }, clientRequestId: expect.any(String) }, { signal: expect.any(AbortSignal) });
    await waitFor(() => expect(api.listFlowsheetVitals).toHaveBeenCalledTimes(2));
  });

  it('inline correction: single-flight, server readback, marker with previous value', async () => {
    let resolve!: (v: unknown) => void;
    api.correctFlowsheetVital.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<VitalsFlowsheet patient={patient} canEdit />);
    await screen.findAllByTestId('flowsheet-time-column');
    fireEvent.click(within(hrRow()).getAllByRole('button')[0]);
    fireEvent.change(screen.getByLabelText('Correct Heart rate'), { target: { value: '130' } });
    fireEvent.keyDown(screen.getByLabelText('Correct Heart rate'), { key: 'Enter' });
    fireEvent.keyDown(screen.getByLabelText('Correct Heart rate'), { key: 'Enter' });
    expect(api.correctFlowsheetVital).toHaveBeenCalledTimes(1);
    const requestId = api.correctFlowsheetVital.mock.calls[0][0].clientRequestId as string;
    const head = obs('t1c', t1.timestamp, { ...t1, id: 't1c', heartRate: 130, version: 2, corrected: true, previous: [t1], editedBy: 'sa', effectiveFrom: '2026-12-13T03:00:00Z', correctsVitalId: 't1', clientRequestId: requestId });
    api.listFlowsheetVitals.mockResolvedValue([head, t3]);
    resolve({ ok: true, vital: head, rowId: 't1c', rowVersion: 2 });
    const readback = await screen.findByTestId('flowsheet-readback');
    expect(readback).toHaveTextContent('version 2');
    expect(screen.getByTestId('readback-heartRate').textContent).toBe('130');
    const marker = within(hrRow()).getByTestId('correction-marker');
    expect(marker.getAttribute('title')).toContain('Previous: 112');
  });

  it('clears drafts when the account changes', async () => {
    const { rerender } = render(<VitalsFlowsheet patient={patient} canEdit accountId="a" />);
    await screen.findAllByTestId('flowsheet-time-column');
    fireEvent.click(screen.getByTestId('flowsheet-add-observation'));
    expect(screen.getByTestId('add-observation-dialog')).toBeInTheDocument();
    rerender(<VitalsFlowsheet patient={patient} canEdit accountId="b" />);
    await waitFor(() => expect(screen.queryByTestId('add-observation-dialog')).toBeNull());
  });
});

it.each(['A','B','C'])('appends a check in L&D 05 %s relative to that stage only', async stage => {
  const room = 'L&D 05 ' + stage;
  const roomId = { A:39, B:40, C:41 }[stage]!;
  api.addFlowsheetObservation.mockResolvedValue({ ok:false, error:'Rejected' });
  render(<VitalsFlowsheet patient={{ ...patient, room, roomId }} canEdit />);
  fireEvent.click(await screen.findByText('Next check · ' + room));
  expect(screen.getByLabelText('Offset unit')).toHaveValue('minutes');
  expect(screen.getByLabelText('Time direction')).toHaveValue('later');
  expect(screen.queryByText('Review q4h timing')).toBeNull();
  fireEvent.change(screen.getByLabelText('Collection time'), { target: { value:'17' } });
  fireEvent.change(screen.getByLabelText('New Heart rate'), { target: { value:'84' } });
  fireEvent.click(screen.getByText('Save new observation'));
  await waitFor(() => expect(api.addFlowsheetObservation).toHaveBeenCalledWith(
    expect.objectContaining({ roomId, collectedAt:'2026-12-12T10:17:00.000Z' }), expect.anything()));
});

it('previews routine timing without writing, then verifies the corrected heads', async () => {
  const set = [t1, obs('t2','2026-12-12T09:30:00Z'), t3];
  api.listFlowsheetVitals.mockResolvedValueOnce(set).mockResolvedValueOnce([
    { ...t1, id:'t1b', correctsVitalId:t1.id, timestamp:'2026-12-12T06:00:00Z' }, set[1],t3,
  ]);
  api.spaceRoutineHistory.mockResolvedValue(1);
  render(<VitalsFlowsheet patient={patient} canEdit schedule={{ label:'q4h', hours:4 }} />);
  fireEvent.click(await screen.findByText('Review q4h timing'));
  expect(screen.getByRole('dialog')).toHaveTextContent('4h earlier');
  expect(api.spaceRoutineHistory).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('Apply to future attempts'));
  expect(await screen.findByRole('status')).toHaveTextContent('Verified 1 updated');
  expect(api.spaceRoutineHistory).toHaveBeenCalledTimes(1);
});
