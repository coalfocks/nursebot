import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { VitalsFlowsheet } from './VitalsFlowsheet';
import type { Patient } from '../lib/types';
import type { FlowsheetObservation } from '../lib/vitalFlowsheet';

// Chart isolation: drafts and async responses are scoped to account + patient + room + attempt.
const { api, StartError } = vi.hoisted(() => {
  class StartError extends Error {
    constructor() {
      super('attempt start unavailable');
      this.name = 'AttemptStartUnavailableError';
    }
  }
  return {
    api: { listFlowsheetVitals: vi.fn(), correctFlowsheetVital: vi.fn(), addFlowsheetObservation: vi.fn() },
    StartError,
  };
});
vi.mock('../lib/api', () => ({ emrApi: api, AttemptStartUnavailableError: StartError }));

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
const deferred = <T,>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const mk = (id: string, patientId: string, roomId: number): Patient => ({
  id: patientId, roomId, mrn: id, firstName: 'Syn', lastName: id, dateOfBirth: '2000-01-01', gender: 'Other', allergies: [],
});
const PA = mk('A', 'pA', 3102);
const PB = mk('B', 'pB', 3201);
const obs = (id: string, patientId: string, roomId: number, heartRate: number, version = 1): FlowsheetObservation => ({
  id, patientId, roomId, overrideScope: 'room', timestamp: '2026-12-12T08:00:00Z', heartRate, version, previous: [], corrected: false,
});
const A_ROWS = [obs('a1', 'pA', 3102, 111)];
const B_ROWS = [obs('b1', 'pB', 3201, 66, 5)];
const rowsFor = (patientId: string) => (patientId === 'pA' ? A_ROWS : B_ROWS);

const hrValues = () => within(screen.getByTestId('flowsheet-row-heartRate')).getAllByTestId('cell-value').map((c) => c.textContent);
const openAddAndFill = () => {
  fireEvent.click(screen.getByTestId('flowsheet-add-observation'));
  fireEvent.change(screen.getByLabelText('Collection time'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('New Heart rate'), { target: { value: '120' } });
};

beforeEach(() => {
  vi.resetAllMocks();
  api.listFlowsheetVitals.mockImplementation(async (patientId: string) => rowsFor(patientId));
});

describe('VitalsFlowsheet chart isolation', () => {
  it('switching patient A -> B with Add open closes the dialog and clears the draft', async () => {
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />);
    await screen.findAllByTestId('flowsheet-time-column');
    openAddAndFill();
    expect(screen.getByTestId('add-observation-dialog')).toBeInTheDocument();
    rerender(<VitalsFlowsheet patient={PB} canEdit accountId="sa" />);
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull(); // not even for one render
    await waitFor(() => expect(hrValues()).toEqual(['66']));
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull();
    rerender(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />); // back to A: draft is gone, not restored
    await waitFor(() => expect(hrValues()).toEqual(['111']));
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull();
  });

  it('switching patient closes the inline correction editor', async () => {
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />);
    await screen.findAllByTestId('flowsheet-time-column');
    fireEvent.click(within(screen.getByTestId('flowsheet-row-heartRate')).getAllByRole('button')[0]);
    fireEvent.change(screen.getByLabelText('Correct Heart rate'), { target: { value: '130' } });
    rerender(<VitalsFlowsheet patient={PB} canEdit accountId="sa" />);
    expect(screen.queryByLabelText('Correct Heart rate')).toBeNull();
    await waitFor(() => expect(hrValues()).toEqual(['66']));
    expect(screen.queryByLabelText('Correct Heart rate')).toBeNull();
    rerender(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />); // back to A: the old draft is not resurrected
    await waitFor(() => expect(hrValues()).toEqual(['111']));
    expect(screen.queryByLabelText('Correct Heart rate')).toBeNull();
  });

  it('a late save (and its reload) from patient A after switching to B is ignored', async () => {
    const save = deferred<unknown>();
    api.addFlowsheetObservation.mockReturnValue(save.promise);
    const onSaved = vi.fn();
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" onSaved={onSaved} />);
    await screen.findAllByTestId('flowsheet-time-column');
    openAddAndFill();
    fireEvent.click(screen.getByRole('button', { name: 'Save new observation' }));
    expect(api.addFlowsheetObservation).toHaveBeenCalledTimes(1);
    rerender(<VitalsFlowsheet patient={PB} canEdit accountId="sa" onSaved={onSaved} />);
    await waitFor(() => expect(hrValues()).toEqual(['66']));
    const calls = api.listFlowsheetVitals.mock.calls.length;
    await act(async () => {
      save.resolve({ ok: true, vital: obs('a-new', 'pA', 3102, 120) });
      await new Promise((r) => setTimeout(r, 0));
    });
    // B's readings are untouched, no readback/notice from A, no A reload, no onSaved for A
    expect(hrValues()).toEqual(['66']);
    expect(screen.queryByTestId('flowsheet-readback')).toBeNull();
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull();
    expect(api.listFlowsheetVitals.mock.calls.slice(calls).some(([pid]) => pid === 'pA')).toBe(false);
    expect(onSaved).not.toHaveBeenCalled();
    // B's base version is unchanged: a correction on B still uses B's version 5 and B's room
    api.correctFlowsheetVital.mockResolvedValue({ ok: false, kind: 'error', message: 'x' });
    fireEvent.click(within(screen.getByTestId('flowsheet-row-heartRate')).getAllByRole('button')[0]);
    fireEvent.change(screen.getByLabelText('Correct Heart rate'), { target: { value: '70' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    await waitFor(() =>
      expect(api.correctFlowsheetVital).toHaveBeenCalledWith(
        expect.objectContaining({ vitalId: 'b1', patientId: 'pB', roomId: 3201, baseVersion: 5, values: { heart_rate: 70 } }),
        expect.anything(),
      ),
    );
  });

  it('a late correction save from A (and its readback reload) after switching to B cannot replace B readings', async () => {
    const save = deferred<unknown>();
    api.correctFlowsheetVital.mockReturnValue(save.promise);
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />);
    await screen.findAllByTestId('flowsheet-time-column');
    fireEvent.click(within(screen.getByTestId('flowsheet-row-heartRate')).getAllByRole('button')[0]);
    fireEvent.change(screen.getByLabelText('Correct Heart rate'), { target: { value: '130' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    rerender(<VitalsFlowsheet patient={PB} canEdit accountId="sa" />);
    await waitFor(() => expect(hrValues()).toEqual(['66']));
    const corrected = obs('a1c', 'pA', 3102, 130, 2);
    api.listFlowsheetVitals.mockImplementation(async (patientId: string) => (patientId === 'pA' ? [corrected] : B_ROWS));
    await act(async () => {
      save.resolve({ ok: true, vital: corrected });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(hrValues()).toEqual(['66']);
    expect(screen.queryByTestId('flowsheet-readback')).toBeNull();
    expect(screen.queryByLabelText('Correct Heart rate')).toBeNull();
  });

  it('a late initial read for A that lands after B loaded is discarded', async () => {
    const readA = deferred<FlowsheetObservation[]>();
    api.listFlowsheetVitals.mockImplementation(async (patientId: string) => (patientId === 'pA' ? readA.promise : B_ROWS));
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />);
    rerender(<VitalsFlowsheet patient={PB} canEdit accountId="sa" />);
    await waitFor(() => expect(hrValues()).toEqual(['66']));
    await act(async () => {
      readA.resolve(A_ROWS);
      await Promise.resolve();
    });
    expect(hrValues()).toEqual(['66']);
  });

  it('aborts the in-flight request of the previous chart on switch', async () => {
    const readA = deferred<FlowsheetObservation[]>();
    api.listFlowsheetVitals.mockImplementation(async (patientId: string) => (patientId === 'pA' ? readA.promise : B_ROWS));
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />);
    await waitFor(() => expect(api.listFlowsheetVitals).toHaveBeenCalledTimes(1));
    const signal = api.listFlowsheetVitals.mock.calls[0][3]?.signal as AbortSignal | undefined;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);
    rerender(<VitalsFlowsheet patient={PB} canEdit accountId="sa" />);
    await waitFor(() => expect(signal?.aborted).toBe(true));
  });

  it('account change clears drafts and ignores the previous account save response', async () => {
    const save = deferred<unknown>();
    api.addFlowsheetObservation.mockReturnValue(save.promise);
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa-1" />);
    await screen.findAllByTestId('flowsheet-time-column');
    openAddAndFill();
    fireEvent.click(screen.getByRole('button', { name: 'Save new observation' }));
    rerender(<VitalsFlowsheet patient={PA} canEdit accountId="sa-2" />);
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull();
    await screen.findAllByTestId('flowsheet-time-column');
    const added = obs('a-new', 'pA', 3102, 120);
    api.listFlowsheetVitals.mockImplementation(async () => [...A_ROWS, added]);
    await act(async () => {
      save.resolve({ ok: true, vital: added });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByTestId('flowsheet-readback')).toBeNull();
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull();
    // the new account can open a fresh Add immediately (no stale single-flight lock)
    fireEvent.click(screen.getByTestId('flowsheet-add-observation'));
    expect((screen.getByLabelText('New Heart rate') as HTMLInputElement).value).toBe('');
  });

  it('sign-out (account -> null) clears drafts', async () => {
    const { rerender } = render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />);
    await screen.findAllByTestId('flowsheet-time-column');
    openAddAndFill();
    await act(async () => {
      rerender(<VitalsFlowsheet patient={PA} canEdit accountId={null} />);
    });
    expect(screen.queryByTestId('add-observation-dialog')).toBeNull();
  });

  it('same-key save response still applies (readback shown)', async () => {
    let added!: FlowsheetObservation;
    api.addFlowsheetObservation.mockImplementation(async (input: { clientRequestId: string; collectedAt: string }) => {
      added = { ...obs('a-new', 'pA', 3102, 120), timestamp: input.collectedAt, clientRequestId: input.clientRequestId };
      return { ok: true, vital: added, rowId: 'a-new', rowVersion: 1 };
    });
    render(<VitalsFlowsheet patient={PA} canEdit accountId="sa" />);
    await screen.findAllByTestId('flowsheet-time-column');
    openAddAndFill();
    api.listFlowsheetVitals.mockImplementation(async () => [...A_ROWS, added]);
    fireEvent.click(screen.getByRole('button', { name: 'Save new observation' }));
    expect(await screen.findByTestId('flowsheet-readback')).toHaveTextContent('new observation');
    expect(screen.getByTestId('readback-heartRate').textContent).toBe('120');
  });

  it('a read keyed to the old attempt is ignored after the attempt changes', async () => {
    const readOld = deferred<FlowsheetObservation[]>();
    api.listFlowsheetVitals.mockImplementation(async (_p: string, assignmentId?: string) =>
      assignmentId === 'att-1' ? readOld.promise : [obs('n1', 'pA', 3102, 77)],
    );
    const { rerender } = render(<VitalsFlowsheet patient={PA} assignmentId="att-1" canEdit={false} accountId="learner" />);
    rerender(<VitalsFlowsheet patient={PA} assignmentId="att-2" canEdit={false} accountId="learner" />);
    await waitFor(() => expect(hrValues()).toEqual(['77']));
    await act(async () => {
      readOld.resolve([obs('o1', 'pA', 3102, 99)]);
      await Promise.resolve();
    });
    expect(hrValues()).toEqual(['77']);
  });

  it('attempt start time unavailable: shows a Retry state with no readings, and Retry recovers', async () => {
    let fail = true;
    api.listFlowsheetVitals.mockImplementation(async () => {
      if (fail) throw new StartError();
      return [obs('a1', 'pA', 3102, 111)];
    });
    render(<VitalsFlowsheet patient={PA} assignmentId="att-1" canEdit={false} accountId="learner" />);
    const banner = await screen.findByTestId('flowsheet-start-unavailable');
    expect(banner).toHaveTextContent(/couldn.t load attempt start time/i);
    expect(screen.queryByTestId('flowsheet-grid')).toBeNull();
    fail = false;
    fireEvent.click(within(banner).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(hrValues()).toEqual(['111']));
    expect(screen.queryByTestId('flowsheet-start-unavailable')).toBeNull();
  });
});
