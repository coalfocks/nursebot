import { admissionSeries } from '../lib/admissionSeries';
import { dayOneView } from '../lib/dayOne';
import { reachedRows, type StageFeed } from '../lib/stageVitals';
import { StageVitalSchedule } from './StageVitalSchedule';
import { routineHistory, collectionLabel, collectionTimeline, nextOpenOffset, priorCollectionTime, type VitalSchedule } from '../lib/vitalSchedule';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from './ui/Button';
import { emrApi } from '../lib/api';
import type { Patient } from '../lib/types';
import {
  FLOWSHEET_ROWS,
  flowsheetCellText,
  parseFlowsheetCell,
  selectLatestFlowsheetVitals,
  type FlowsheetObservation,
  type FlowsheetRowKey,
  type FlowsheetValues,
  flowsheetIsolationKey,
} from '../lib/vitalFlowsheet';
import {
  createPendingVitalWrite,
  readPendingVitalChart,
  recheckVitalWrite,
  saveVitalWithConfirmation,
  writePendingVital,
  type PendingVitalWrite,
  type VitalSaveOutcome,
} from '../lib/vitalSaveConfirmation';
import { VitalSaveUnconfirmedNotice, type UnconfirmedSaveState } from './VitalSaveUnconfirmedNotice';

interface VitalsFlowsheetProps {
  stageFeed?: StageFeed;
  patient: Patient;
  assignmentId?: string;
  /** Super Admin authoring view (no learner attempt) for a concrete room. */
  canEdit: boolean;
  schedule?: VitalSchedule;
  /** Account identity (auth user id); part of the isolation key, so drafts are cleared when it changes or on sign-out. */
  accountId?: string | null;
  onSaved?: () => void;
}

// Every draft/notice carries the isolation key it was created under; it renders and saves only while that key is current.
type CellEdit = {
  key: string;
  vitalId: string;
  rowKey: FlowsheetRowKey;
  baseVersion: number;
  /** Collection time of the reading being corrected (a correction keeps it exactly). */
  collectedAt: string;
  draft: string;
  error?: string;
  status: 'editing' | 'saving';
  /** Sent but not confirmed by a fresh read: draft locked, Recheck (read only) / Retry (same request key). */
  pending?: PendingVitalWrite;
  unconfirmed?: UnconfirmedSaveState;
};

type AddDraft = {
  anchor: number;
  origin: 'latest reading' | 'admission' | 'draft opening';
  later: boolean;
  unit: 'hours' | 'minutes';
  key: string;
  collectedAt: string;
  values: Partial<Record<FlowsheetRowKey, string>>;
  error?: string;
  saving: boolean;
  pending?: PendingVitalWrite;
  unconfirmed?: UnconfirmedSaveState;
};

type Readback = { key: string; kind: 'correction' | 'observation'; vital: FlowsheetObservation };
type Loaded = { key: string; rows: FlowsheetObservation[] };
type LoadState = { key: string; status: 'loading' | 'ready' | 'error' | 'start-unavailable'; message?: string };

const isAttemptStartUnavailable = (error: unknown) => (error as { name?: string } | null)?.name === 'AttemptStartUnavailableError';

const cellDraftText = (observation: FlowsheetObservation, key: FlowsheetRowKey): string => {
  if (key === 'temperatureRaw') {
    const raw = observation.temperatureRaw ?? observation.temperature;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return '';
    // Only trim conversion noise near a displayed hundredth. Keep genuine extra precision editable.
    const displayed = Number(raw.toFixed(2));
    return String(Math.abs(raw - displayed) <= Number.EPSILON * Math.abs(raw) ? displayed : raw);
  }
  if (key === 'bloodPressure') {
    const sys = observation.bloodPressureSystolic;
    const dia = observation.bloodPressureDiastolic;
    return typeof sys === 'number' && typeof dia === 'number' ? `${sys}/${dia}` : '';
  }
  const text = flowsheetCellText(observation, key);
  return text ?? '';
};

function DayOneDisplay({ patientId, sourceKey }: { patientId:string; sourceKey?:string }) {
  const [state,setState] = useState<'loading'|'ready'|'saved'|'error'>('loading');
  const check = useCallback(async (enable=false) => {
    setState('loading');
    try {
      const verify = (activate = false) => sourceKey
        ? emrApi.admissionDisplay(patientId, sourceKey.split(','), activate)
        : activate ? emrApi.dayOneDisplay(patientId, true) : emrApi.dayOneDisplay(patientId);
      if (enable) await verify(true);
      const saved = await verify();
      setState(saved ? 'saved' : enable ? 'error' : 'ready');
    } catch { setState('error'); }
  },[patientId,sourceKey]);
  useEffect(()=>{ void check(); },[check]);
  return <div className="rounded bg-teal-50 p-3 text-sm">
    {sourceKey ? <p>Room 401 · Show admission at 20 hours, then 16, 12, 8 and 4 hours prior, a 30-minute recheck and the event. All 60 original readings stay in this editor.</p>
      : <p>Day 1 · Keep intake, 4 hours earlier, 30 minutes earlier and the latest reading for future attempts. All originals remain in this editor.</p>}
    {state === 'saved' ? <p role="status">Short view verified for future attempts.</p> :
      <button type="button" className="font-medium text-teal-900 underline" disabled={state==='loading'}
        onClick={()=>void check(state==='ready')}>{state==='loading' ? 'Checking…' : state==='error' ? 'Recheck day-one view' : sourceKey ? 'Use admission series' : 'Use short day-one view'}</button>}
  </div>;
}

export function VitalsFlowsheet({ patient, assignmentId, canEdit, accountId, schedule, onSaved, stageFeed }: VitalsFlowsheetProps) {
  const roomId = typeof patient.roomId === 'number' ? patient.roomId : null;
  const editable = canEdit && roomId !== null && !assignmentId;
  // Chart isolation key: account + patient + room (stage) + attempt.
  const key = flowsheetIsolationKey({ accountId, patientId: patient.id, roomId, assignmentId });
  const keyRef = useRef(key);
  keyRef.current = key; // updated during render so a response arriving before effects run is already stale

  const [data, setData] = useState<Loaded | null>(null);
  const [loadState, setLoadState] = useState<LoadState>({ key, status: 'loading' });
  const [editState, setEdit] = useState<CellEdit | null>(null);
  const [addState, setAddDraft] = useState<AddDraft | null>(null);
  const [readbackState, setReadback] = useState<Readback | null>(null);
  const [timing, setTiming] = useState<{ key: string; state: 'preview' | 'saving' | 'error' | 'saved'; message?: string }>();
  const timingState = timing?.key === key ? timing.state : undefined;
  const [expanded, setExpanded] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const inFlightKey = useRef<string | null>(null);

  // Only state created under the current key is ever rendered or saved.
  const edit = editState?.key === key ? editState : null;
  const addDraft = addState?.key === key ? addState : null;
  const readback = readbackState?.key === key ? readbackState : null;
  const grid = useRef<HTMLDivElement>(null);
  const opening = data?.key === key ? data.rows : [];
  const reached = reachedRows(stageFeed, selectLatestFlowsheetVitals(opening, assignmentId), assignmentId);
  const observations = reached.length ? [...opening, ...reached] : opening;
  useEffect(() => {
    if (grid.current) grid.current.scrollLeft = grid.current.scrollWidth;
  }, [key, observations.length]);
  const status = loadState.key === key ? loadState : { key, status: 'loading' as const };

  const isCurrent = (requestKey: string, signal: AbortSignal) => !signal.aborted && keyRef.current === requestKey;

  const load = useCallback(
    async (requestKey: string, signal: AbortSignal): Promise<FlowsheetObservation[] | null> => {
      const seq = ++loadSeq.current;
      const stale = () => seq !== loadSeq.current || signal.aborted || keyRef.current !== requestKey;
      try {
        const rows = await emrApi.listFlowsheetVitals(patient.id, assignmentId, roomId, { signal });
        if (stale()) return null; // superseded, aborted, or another chart is open now
        setData({ key: requestKey, rows });
        setLoadState({ key: requestKey, status: 'ready' });
        return rows;
      } catch (error) {
        if (stale()) return null;
        if (isAttemptStartUnavailable(error)) {
          setData(null); // fail closed: no readings without the attempt cutoff
          setLoadState({ key: requestKey, status: 'start-unavailable' });
        } else {
          setLoadState({ key: requestKey, status: 'error', message: error instanceof Error ? error.message : 'Unable to load vitals' });
        }
        return null;
      }
    },
    [patient.id, assignmentId, roomId],
  );

  // Key change (patient, room/stage, attempt, account, sign-out): abort in-flight requests, drop every draft/notice.
  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    inFlightKey.current = null;
    setEdit(null);
    setAddDraft(null);
    setReadback(null);
    setExpanded(null);
    setTiming(undefined);
    setData(null);
    setLoadState({ key, status: 'loading' });
    void load(key, controller.signal);
    return () => controller.abort();
  }, [key, load]);

  const retry = () => {
    const controller = controllerRef.current;
    if (!controller || controller.signal.aborted) return;
    setLoadState({ key, status: 'loading' });
    void load(key, controller.signal);
  };

  const latest = selectLatestFlowsheetVitals(observations, assignmentId);
  const timeFor = collectionTimeline(observations, latest?.timestamp);

  // An unconfirmed save keeps its editor: no other editor may replace it until it is confirmed or explicitly cancelled.
  const hasUnconfirmed = Boolean(edit?.pending || addDraft?.pending);

  const startEdit = (observation: FlowsheetObservation, rowKey: FlowsheetRowKey) => {
    if (!editable || inFlightKey.current || hasUnconfirmed || timingState === 'preview') return;
    setReadback(null);
    setEdit({
      key,
      vitalId: observation.id,
      rowKey,
      baseVersion: observation.version ?? 1,
      collectedAt: observation.timestamp,
      draft: cellDraftText(observation, rowKey),
      status: 'editing',
    });
  };

  /**
   * Shared confirm-after-save (lib/vitalSaveConfirmation): 'save' sends exactly one write with the pending request key
   * (first save or an explicit retry), 'recheck' only re-reads. Success is shown only for a confirmed fresh read.
   */
  const confirmWrite = async (
    requestKey: string,
    signal: AbortSignal,
    pending: PendingVitalWrite,
    op: 'save' | 'recheck',
  ): Promise<VitalSaveOutcome> => {
    const deps = {
      write: writePendingVital,
      read: (s: AbortSignal) => readPendingVitalChart(pending, s),
      isCurrent: () => isCurrent(requestKey, signal),
      signal,
    };
    try {
      return op === 'recheck' ? await recheckVitalWrite(pending, deps) : await saveVitalWithConfirmation(pending, deps);
    } catch {
      if (!isCurrent(requestKey, signal)) return { status: 'stale' };
      return { status: 'unconfirmed', reason: 'The save could not be confirmed.', notRecorded: false, pending };
    }
  };

  const showFreshRows = (requestKey: string, rows: FlowsheetObservation[] | undefined) => {
    if (!rows) return;
    loadSeq.current += 1; // supersede any older read
    setData({ key: requestKey, rows });
    setLoadState({ key: requestKey, status: 'ready' });
  };

  const runEdit = async (draft: CellEdit, pending: PendingVitalWrite, op: 'save' | 'recheck', signal: AbortSignal) => {
    const requestKey = draft.key;
    inFlightKey.current = requestKey;
    setEdit(
      draft.unconfirmed
        ? { ...draft, unconfirmed: { ...draft.unconfirmed, busy: true } }
        : { ...draft, status: 'saving', error: undefined },
    );
    try {
      const outcome = await confirmWrite(requestKey, signal, pending, op);
      if (outcome.status === 'stale') return; // late response for another chart: discard
      if (outcome.status === 'rejected') {
        setEdit({ ...draft, status: 'editing', pending: undefined, unconfirmed: undefined, error: outcome.message }); // draft kept
        if (outcome.kind === 'conflict') void load(requestKey, signal);
        return;
      }
      if (outcome.status === 'unconfirmed') {
        showFreshRows(requestKey, outcome.rows);
        setEdit({
          ...draft,
          status: 'editing',
          error: undefined,
          pending: outcome.pending,
          unconfirmed: { reason: outcome.reason, notRecorded: outcome.notRecorded, busy: false },
        });
        return;
      }
      showFreshRows(requestKey, outcome.rows);
      setEdit(null);
      setReadback({ key: requestKey, kind: 'correction', vital: outcome.row });
      onSaved?.();
    } finally {
      if (inFlightKey.current === requestKey) inFlightKey.current = null;
    }
  };

  const saveEdit = async () => {
    const draft = edit;
    const signal = controllerRef.current?.signal;
    if (!draft || roomId === null || inFlightKey.current || !signal) return; // single-flight
    if (draft.pending) return; // unconfirmed: only Recheck / Retry (same request key)
    const parsed = parseFlowsheetCell(draft.rowKey, draft.draft);
    if (parsed.error || !parsed.values) {
      setEdit({ ...draft, error: parsed.error ?? 'Invalid value' }); // draft kept
      return;
    }
    const pending = createPendingVitalWrite({
      chartKey: draft.key,
      patientId: patient.id,
      roomId,
      intent: { kind: 'correct', vitalId: draft.vitalId, baseVersion: draft.baseVersion, collectedAt: draft.collectedAt, values: parsed.values },
    });
    await runEdit(draft, pending, 'save', signal);
  };

  const recheckEdit = () => {
    const draft = edit;
    const signal = controllerRef.current?.signal;
    if (!draft?.pending || inFlightKey.current || !signal) return;
    void runEdit(draft, draft.pending, 'recheck', signal);
  };

  const retryEdit = () => {
    const draft = edit;
    const signal = controllerRef.current?.signal;
    if (!draft?.pending || !draft.unconfirmed?.notRecorded || inFlightKey.current || !signal) return;
    void runEdit(draft, draft.pending, 'save', signal); // same pending = same request key: cannot duplicate
  };

  const stage = /^L&D\s*0?5\s*[ABC]$/i.test(patient.room?.trim() ?? '');
  const shortDay = editable && patient.room === '402' && dayOneView(observations,roomId) !== observations;
  const admissionKey = editable && patient.room === '401' && admissionSeries(observations, roomId) !== observations
    ? observations.map(r => r.id).join(',') : undefined;
  const allowRoutine = editable && patient.room !== '401' && !shortDay && !stage && !/^(ED|L&D)/i.test(patient.room ?? '') &&
    schedule && !schedule.extra && (schedule.label === 'q4h' || schedule.label === 'No fixed interval documented');
  const proposal = allowRoutine ? routineHistory(observations) : [];
  const applyTiming = async () => {
    const signal = controllerRef.current?.signal;
    if (!proposal.length || timingState !== 'preview' || roomId === null || inFlightKey.current || !signal) return;
    inFlightKey.current = key;
    setTiming({ key, state: 'saving' });
    try {
      const count = await emrApi.spaceRoutineHistory(patient.id, roomId, proposal.map(p => p.row), signal);
      if (!isCurrent(key, signal)) return;
      const fresh = await load(key, signal);
      if (!isCurrent(key, signal)) return;
      if (!fresh || count !== proposal.filter(p => p.changed).length || !proposal.every(p =>
        fresh.some(r => (p.changed ? r.correctsVitalId === p.row.id : r.id === p.row.id) &&
          Date.parse(r.timestamp) === Date.parse(p.timestamp)))) {
        throw new Error('Could not verify the updated times. Reload the chart to check.');
      }
      setTiming({ key, state: 'saved', message: 'Verified ' + count + ' updated times for future attempts.' });
      onSaved?.();
    } catch (error) {
      if (isCurrent(key, signal)) {
        setTiming({ key, state: 'error', message: error instanceof Error ? error.message : 'Unable to confirm collection times. Reload the chart.' });
        await load(key, signal);
        if (isCurrent(key, signal)) onSaved?.();
      }
    } finally {
      if (isCurrent(key, signal)) inFlightKey.current = null;
    }
  };

  const openAdd = () => {
    if (!editable || inFlightKey.current || hasUnconfirmed || timingState === 'preview') return;
    setReadback(null);
    setTiming(undefined);
    setEdit(null);
    const admission = Date.parse(patient.admissionDate ?? '');
    const origin = latest ? 'latest reading' : Number.isFinite(admission) ? 'admission' : 'draft opening';
    const anchor = latest ? Date.parse(latest.timestamp) : Number.isFinite(admission) ? admission : Date.now();
    const collectedAt = !latest ? '0' : schedule?.hours
      ? nextOpenOffset(schedule.hours, anchor, observations.map(item => item.timestamp)) : '';
    setAddDraft({ key, anchor, origin, later:false, unit:'hours', collectedAt, values: {}, saving: false });
  };

  const saveAdd = async () => {
    const draft = addDraft;
    const signal = controllerRef.current?.signal;
    if (!draft || roomId === null || inFlightKey.current || !signal) return;
    if (draft.pending) return; // unconfirmed: only Recheck / Retry
    const collectedAt = priorCollectionTime(draft.collectedAt, draft.anchor, draft.later, draft.unit);
    if (!collectedAt) {
      setAddDraft({ ...draft, error: draft.unit === 'minutes' ? 'Enter an offset in minutes.' : 'Enter an offset in hours, e.g. 0.5 for 30 minutes.' });
      return;
    }
    if (observations.some(item => Date.parse(item.timestamp) === Date.parse(collectedAt))) {
      setAddDraft({ ...draft, error: 'A reading already exists then. Correct its cells or choose a different time.' });
      return;
    }
    const values: FlowsheetValues = {};
    for (const row of FLOWSHEET_ROWS) {
      const raw = draft.values[row.key];
      if (raw === undefined || raw.trim() === '') continue;
      const parsed = parseFlowsheetCell(row.key, raw);
      if (parsed.error || !parsed.values) {
        setAddDraft({ ...draft, error: `${row.label}: ${parsed.error}` });
        return;
      }
      Object.assign(values, parsed.values);
    }
    if (!Object.keys(values).length) {
      setAddDraft({ ...draft, error: 'Enter at least one reading.' });
      return;
    }
    const pending = createPendingVitalWrite({
      chartKey: draft.key,
      patientId: patient.id,
      roomId,
      intent: { kind: 'add', collectedAt, values },
    });
    await runAdd(draft, pending, 'save', signal);
  };

  const runAdd = async (draft: AddDraft, pending: PendingVitalWrite, op: 'save' | 'recheck', signal: AbortSignal) => {
    const requestKey = draft.key;
    inFlightKey.current = requestKey;
    setAddDraft(
      draft.unconfirmed ? { ...draft, unconfirmed: { ...draft.unconfirmed, busy: true } } : { ...draft, saving: true, error: undefined },
    );
    try {
      const outcome = await confirmWrite(requestKey, signal, pending, op);
      if (outcome.status === 'stale') return; // late response for another chart: discard
      if (outcome.status === 'rejected') {
        setAddDraft({ ...draft, saving: false, pending: undefined, unconfirmed: undefined, error: outcome.message });
        return;
      }
      if (outcome.status === 'unconfirmed') {
        showFreshRows(requestKey, outcome.rows);
        setAddDraft({
          ...draft,
          saving: false,
          error: undefined,
          pending: outcome.pending,
          unconfirmed: { reason: outcome.reason, notRecorded: outcome.notRecorded, busy: false },
        });
        return;
      }
      showFreshRows(requestKey, outcome.rows);
      setAddDraft(null);
      setReadback({ key: requestKey, kind: 'observation', vital: outcome.row });
      onSaved?.();
    } finally {
      if (inFlightKey.current === requestKey) inFlightKey.current = null;
    }
  };

  const recheckAdd = () => {
    const draft = addDraft;
    const signal = controllerRef.current?.signal;
    if (!draft?.pending || inFlightKey.current || !signal) return;
    void runAdd(draft, draft.pending, 'recheck', signal);
  };

  const retryAdd = () => {
    const draft = addDraft;
    const signal = controllerRef.current?.signal;
    if (!draft?.pending || !draft.unconfirmed?.notRecorded || inFlightKey.current || !signal) return;
    void runAdd(draft, draft.pending, 'save', signal); // same request key
  };

  if (status.status === 'loading') return <p className="text-sm text-muted-foreground">Loading flowsheet…</p>;

  if (status.status === 'start-unavailable') {
    return (
      <div role="alert" data-testid="flowsheet-start-unavailable" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm">
        <p className="font-medium">Couldn&apos;t load attempt start time.</p>
        <p className="text-xs text-muted-foreground">
          Readings are hidden until it loads, so no edit made after this attempt started can be shown by mistake.
        </p>
        <Button size="sm" className="mt-2" onClick={retry} data-testid="flowsheet-retry">
          Retry
        </Button>
      </div>
    );
  }


  return (
    <div className="space-y-3" data-testid="vitals-flowsheet">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">
          Collected · oldest → newest · actual intervals. {editable ? 'Click a cell to correct that reading.' : null}
        </p>
        {editable && (
          <div className="flex flex-wrap gap-2">
          {!!proposal.length && !edit && !addDraft && status.status === 'ready' && (
            <Button size="sm" variant="outline" onClick={() => { setReadback(null); setTiming({ key, state: 'preview' }); }}
              disabled={timingState === 'saving'}>Review q4h timing</Button>
          )}
          <Button size="sm" onClick={() => openAdd()} disabled={timingState === 'preview' || timingState === 'saving' || !!addDraft || status.status !== 'ready' || hasUnconfirmed} data-testid="flowsheet-add-observation">
            + Add observation
          </Button>
          </div>
        )}
      </div>
      {admissionKey && <DayOneDisplay key={key + admissionKey} patientId={patient.id} sourceKey={admissionKey} />}
      {shortDay && <DayOneDisplay key={key} patientId={patient.id} />}
      {editable && stage && roomId !== null &&
        <StageVitalSchedule key={key} room={roomId} name={patient.room!} patient={patient.id} />}
      {timingState && timing?.message && <p className="text-sm" role={timingState === 'error' ? 'alert' : 'status'}>{timing.message}</p>}
      {(timingState === 'preview' || timingState === 'saving') && !!proposal.length && (
        <div role="dialog" aria-label="Review routine timing" className="space-y-2 rounded border border-teal-400 bg-teal-50 p-3 text-sm">
          <strong>{patient.room} · Routine checks every 4 hours</strong>
          <p>Confirm that the latest reading is the event and this stay covers the proposed times. Keep documented rechecks, instability and other ordered intervals unchanged by cancelling.</p>
          <div className="max-h-48 overflow-auto">
            <table className="w-full text-left"><thead><tr><th>Current</th><th>Proposed</th><th>BP</th><th>HR</th></tr></thead>
              <tbody>{proposal.map(({ row, timestamp, changed }) =>
                <tr className={changed ? 'bg-white' : ''} key={row.id}>
                  <td>{timeFor(row)}</td><td>{collectionLabel(timestamp, latest?.timestamp)}</td>
                  <td>{flowsheetCellText(row, 'bloodPressure') ?? '—'}</td><td>{row.heartRate ?? '—'}</td>
                </tr>)}</tbody>
            </table>
          </div>
          <p>Only times in this recording period change. Values, previous periods and started attempts stay intact.</p>
          <Button size="sm" disabled={timingState === 'saving'} onClick={() => void applyTiming()}>Apply to future attempts</Button>
          <Button size="sm" variant="outline" disabled={timingState === 'saving'} onClick={() => setTiming(undefined)}>Cancel</Button>
        </div>
      )}
      {addDraft && (
        <div role="dialog" aria-label="Add observation" className="rounded-md border border-teal-300 bg-teal-50 p-3" data-testid="add-observation-dialog">
          <h4 className="font-semibold text-teal-950">New observation</h4>
          <p className="mb-3 text-xs text-slate-600">
            Enter only what was measured. Blank cells stay empty. Applies to future attempts.
          </p>
          {addDraft.origin === 'draft opening' && <p role="status" className="mb-2 text-sm">
            Admission time unavailable. Zero uses the time you opened this draft.
          </p>}
          <fieldset disabled={addDraft.saving || !!addDraft.pending} className="mb-3 flex min-w-0 flex-wrap items-end gap-2 text-sm">
            <label>
              {addDraft.unit === 'hours' ? 'Hours' : 'Minutes'} from {addDraft.origin}
              <input aria-label="Collection time" inputMode="decimal" placeholder={addDraft.unit === 'hours' ? 'e.g. 0.5' : 'e.g. 15'}
                className="mt-1 block w-36 rounded border px-2 py-1.5"
                value={addDraft.collectedAt}
                onChange={event => setAddDraft({ ...addDraft, collectedAt: event.target.value, error: undefined })} />
            </label>
            <select aria-label="Offset unit" className="rounded border bg-white px-2 py-1.5"
              value={addDraft.unit}
              onChange={e => setAddDraft({ ...addDraft, unit: e.target.value === 'minutes' ? 'minutes' : 'hours', collectedAt: '', error: undefined })}>
              <option value="hours">Hours</option><option value="minutes">Minutes</option>
            </select>
            <select aria-label="Time direction" className="rounded border bg-white px-2 py-1.5"
              value={addDraft.later ? 'later' : 'earlier'}
              onChange={event => setAddDraft({ ...addDraft, later: event.target.value === 'later', error: undefined })}>
              <option value="earlier">Earlier</option><option value="later">Later</option>
            </select>
            {latest && <div className="flex flex-wrap gap-1">
              {[1, 2, 4, 8, 12, 24].filter(h => h !== 1 || schedule?.hours === 1).map(hours =>
                <button type="button" key={hours}
                  className="rounded border bg-white px-2 py-1.5 text-teal-900 hover:bg-teal-100"
                  onClick={() => setAddDraft({ ...addDraft, later: false, unit: 'hours', error: undefined,
                    collectedAt: nextOpenOffset(hours, addDraft.anchor, observations.map(item => item.timestamp)) })}>
                  q{hours}h{schedule?.hours === hours ? ' · ordered' : ''}
                </button>)}
            </div>}
          </fieldset>
          {latest && <p className="mb-3 text-xs text-slate-600">Shortcuts find the next empty earlier slot. For extra checks, choose Minutes or enter fractional hours. Orders stay unchanged.</p>}
          <div className="grid gap-3" style={{gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%, 10.5rem),1fr))'}}>
            {FLOWSHEET_ROWS.map((row) => (
              <label key={row.key} className="text-sm">
                {row.label} {row.unit && <span className="text-xs text-muted-foreground">({row.unit})</span>}
                <input
                  aria-label={`New ${row.label}`}
                  className="mt-1 block w-full rounded border px-2 py-1.5 tabular-nums"
                  inputMode={['bloodPressure','oxygenDevice'].includes(row.key) ? 'text' : 'decimal'}
                  onKeyDown={event => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    const cells = event.currentTarget.closest('[role="dialog"]')?.querySelectorAll<HTMLInputElement>('input[aria-label^="New "]');
                    cells?.[FLOWSHEET_ROWS.indexOf(row) + 1]?.focus();
                  }}
                  placeholder={row.key === 'bloodPressure' ? '120/80' : row.key === 'oxygenDevice' ? 'Nasal cannula' : ''}
                  value={addDraft.values[row.key] ?? ''}
                  disabled={addDraft.saving || !!addDraft.pending}
                  onChange={(event) =>
                    setAddDraft({ ...addDraft, values: { ...addDraft.values, [row.key]: event.target.value }, error: undefined })
                  }
                />
                {latest && <span className="text-xs text-slate-600">Latest · {flowsheetCellText(latest, row.key) ?? '—'}</span>}
              </label>
            ))}
          </div>
          {addDraft.error && <p role="alert" className="mt-2 text-sm text-red-600">{addDraft.error}</p>}
          {addDraft.unconfirmed && (
            <div className="mt-2">
              <VitalSaveUnconfirmedNotice state={addDraft.unconfirmed} onRecheck={recheckAdd} onRetry={retryAdd} />
            </div>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void saveAdd()} disabled={addDraft.saving || !!addDraft.pending}>
              {addDraft.saving ? 'Saving…' : 'Save new observation'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAddDraft(null)} disabled={addDraft.saving || !!addDraft.unconfirmed?.busy}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {status.status === 'error' && (
        <div role="alert" className="flex items-center gap-2 text-sm text-red-600">
          <span>{status.message ?? 'Unable to load vitals'}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            Retry
          </Button>
        </div>
      )}
      {readback && (
        <div role="status" data-testid="flowsheet-readback" className="rounded border border-green-300 bg-green-50 p-2 text-sm">
          <strong>Saved</strong> ({readback.kind === 'correction' ? 'correction' : 'new observation'}) — collected{' '}
          <span>{timeFor(readback.vital)}</span> · version {readback.vital.version ?? 1} · edited by{' '}
          {readback.vital.editedBy ?? 'unknown'}
          <div className="mt-1 text-xs">
            {FLOWSHEET_ROWS.map((row) => {
              const text = flowsheetCellText(readback.vital, row.key);
              return text === null ? null : (
                <span key={row.key} className="mr-3">
                  {row.label}: <span data-testid={`readback-${row.key}`}>{text}</span>
                </span>
              );
            })}
          </div>
        </div>
      )}
      {observations.length === 0 ? (
        <p className="text-sm text-muted-foreground">No vitals documented.</p>
      ) : (
        <>
        {observations.length > 4 && <div className="mb-1 flex items-center gap-3 text-xs text-teal-800">
          <span className="mr-auto text-slate-600">{observations.length} observations</span>
          <button type="button" className="underline" onClick={() => { if (grid.current) grid.current.scrollLeft = 0; }}>First reading</button>
          <button type="button" className="underline" onClick={() => { if (grid.current) grid.current.scrollLeft = grid.current.scrollWidth; }}>Latest reading</button>
        </div>}
        <div className="overflow-x-auto" ref={grid}>
          <table className="min-w-full border text-sm" data-testid="flowsheet-grid">
            <thead>
              <tr>
                <th className="sticky left-0 border bg-gray-50 px-2 py-1 text-left">Vital</th>
                {observations.map((observation) => (
                  <th
                    key={observation.id}
                    className={`min-w-28 border px-2 py-1 text-left font-medium ${latest?.id === observation.id ? 'bg-teal-100 text-teal-950' : 'bg-gray-50'}`}
                    data-testid="flowsheet-time-column"
                    data-collected-at={observation.timestamp}
                  >
                    {timeFor(observation)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FLOWSHEET_ROWS.map((row) => (
                <tr key={row.key} data-testid={`flowsheet-row-${row.key}`}>
                  <th className="sticky left-0 border bg-white px-2 py-1 text-left font-normal">
                    {row.label}
                    {row.unit && <span className="ml-1 text-xs text-muted-foreground">{row.unit}</span>}
                  </th>
                  {observations.map((observation) => {
                    const text = flowsheetCellText(observation, row.key);
                    const isEditing = !!edit && edit.rowKey === row.key && (edit.vitalId === observation.id || observation.previous?.some((p) => p.id === edit.vitalId)); // conflict reload: keep draft on the new head
                    const previous = observation.previous?.[0];
                    const previousText = previous ? flowsheetCellText(previous, row.key) : null;
                    const changed = editable && observation.corrected && previous && previousText !== text;
                    const cellId = `${observation.id}:${row.key}`;
                    return (
                      <td key={observation.id} className="border px-2 py-1 align-top" data-testid={`cell-${row.key}`}>
                        {isEditing ? (
                          <div className="space-y-1">
                            <input
                              aria-label={`Correct ${row.label}`}
                              className="w-24 rounded border px-1"
                              value={edit.draft}
                              disabled={edit.status === 'saving' || !!edit.pending}
                              onChange={(event) => setEdit({ ...edit, draft: event.target.value, error: undefined })}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' && !edit.pending) void saveEdit();
                                if (event.key === 'Escape') setEdit(null);
                              }}
                            />
                            <div className="flex gap-1">
                              <Button size="sm" onClick={() => void saveEdit()} disabled={edit.status === 'saving' || !!edit.pending}>
                                {edit.status === 'saving' ? 'Saving…' : 'Save correction'}
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => setEdit(null)}
                                disabled={edit.status === 'saving' || !!edit.unconfirmed?.busy}
                              >
                                Cancel
                              </Button>
                            </div>
                            {edit.error && <p role="alert" className="text-xs text-red-600">{edit.error}</p>}
                            {edit.unconfirmed && (
                              <VitalSaveUnconfirmedNotice state={edit.unconfirmed} onRecheck={recheckEdit} onRetry={retryEdit} />
                            )}
                          </div>
                        ) : editable && timingState !== 'preview' && timingState !== 'saving' ? (
                          <button
                            type="button"
                            className="w-full text-left hover:bg-yellow-50"
                            onClick={() => startEdit(observation, row.key)}
                            aria-label={`Correct ${row.label} at ${timeFor(observation)}`}
                          >
                            <span data-testid="cell-value">{text ?? '—'}</span>
                            {changed && (
                              <span
                                className="ml-1 cursor-help text-xs text-amber-700"
                                data-testid="correction-marker"
                                title={`Corrected (v${observation.version}) by ${observation.editedBy ?? 'unknown'}. Previous: ${previousText ?? 'not documented'}`}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setExpanded(expanded === cellId ? null : cellId);
                                }}
                              >
                                ✎
                              </span>
                            )}
                          </button>
                        ) : (
                          <span data-testid="cell-value">{text ?? '—'}</span>
                        )}
                        {changed && expanded === cellId && (
                          <div className="mt-1 text-xs text-muted-foreground" data-testid="correction-history">
                            Previous: {previousText ?? 'not documented'} · corrected by {observation.editedBy ?? 'unknown'} · v{observation.version ?? 1}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}


    </div>
  );
}
