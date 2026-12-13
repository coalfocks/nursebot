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
  formatCollectedAt,
  flowsheetIsolationKey,
} from '../lib/vitalFlowsheet';

interface VitalsFlowsheetProps {
  patient: Patient;
  assignmentId?: string;
  /** Super Admin authoring view (no learner attempt) for a concrete room. */
  canEdit: boolean;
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
  draft: string;
  error?: string;
  status: 'editing' | 'saving';
};

type AddDraft = {
  key: string;
  collectedAt: string;
  values: Partial<Record<FlowsheetRowKey, string>>;
  error?: string;
  saving: boolean;
};

type Readback = { key: string; kind: 'correction' | 'observation'; vital: FlowsheetObservation };
type Loaded = { key: string; rows: FlowsheetObservation[] };
type LoadState = { key: string; status: 'loading' | 'ready' | 'error' | 'start-unavailable'; message?: string };

const isAttemptStartUnavailable = (error: unknown) => (error as { name?: string } | null)?.name === 'AttemptStartUnavailableError';

const cellDraftText = (observation: FlowsheetObservation, key: FlowsheetRowKey): string => {
  if (key === 'temperatureRaw') {
    const raw = observation.temperatureRaw ?? observation.temperature;
    return typeof raw === 'number' ? String(raw) : '';
  }
  if (key === 'bloodPressure') {
    const sys = observation.bloodPressureSystolic;
    const dia = observation.bloodPressureDiastolic;
    return typeof sys === 'number' && typeof dia === 'number' ? `${sys}/${dia}` : '';
  }
  const text = flowsheetCellText(observation, key);
  return text ?? '';
};

export function VitalsFlowsheet({ patient, assignmentId, canEdit, accountId, onSaved }: VitalsFlowsheetProps) {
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
  const [expanded, setExpanded] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const controllerRef = useRef<AbortController | null>(null);
  const inFlightKey = useRef<string | null>(null);

  // Only state created under the current key is ever rendered or saved.
  const edit = editState?.key === key ? editState : null;
  const addDraft = addState?.key === key ? addState : null;
  const readback = readbackState?.key === key ? readbackState : null;
  const observations = data?.key === key ? data.rows : [];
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

  const startEdit = (observation: FlowsheetObservation, rowKey: FlowsheetRowKey) => {
    if (!editable || inFlightKey.current) return;
    setReadback(null);
    setEdit({ key, vitalId: observation.id, rowKey, baseVersion: observation.version ?? 1, draft: cellDraftText(observation, rowKey), status: 'editing' });
  };

  const saveEdit = async () => {
    const draft = edit;
    const signal = controllerRef.current?.signal;
    if (!draft || roomId === null || inFlightKey.current || !signal) return; // single-flight
    const requestKey = draft.key;
    const parsed = parseFlowsheetCell(draft.rowKey, draft.draft);
    if (parsed.error || !parsed.values) {
      setEdit({ ...draft, error: parsed.error ?? 'Invalid value' }); // draft kept
      return;
    }
    inFlightKey.current = requestKey;
    setEdit({ ...draft, status: 'saving', error: undefined });
    try {
      const result = await emrApi.correctFlowsheetVital(
        { vitalId: draft.vitalId, patientId: patient.id, roomId, baseVersion: draft.baseVersion, values: parsed.values },
        { signal },
      );
      if (!isCurrent(requestKey, signal)) return; // late response for another chart: discard
      if (!result.ok) {
        setEdit({ ...draft, status: 'editing', error: result.message }); // draft kept on conflict/error
        if (result.kind === 'conflict') void load(requestKey, signal);
        return;
      }
      const rows = await load(requestKey, signal); // readback from the server, not local state
      if (!isCurrent(requestKey, signal)) return;
      const saved = rows?.find((row) => row.id === result.vital.id);
      setEdit(null);
      if (saved) setReadback({ key: requestKey, kind: 'correction', vital: saved });
      onSaved?.();
    } catch (error) {
      if (!isCurrent(requestKey, signal)) return;
      setEdit({ ...draft, status: 'editing', error: error instanceof Error ? error.message : 'Save failed' });
    } finally {
      if (inFlightKey.current === requestKey) inFlightKey.current = null;
    }
  };

  const openAdd = () => {
    if (!editable || inFlightKey.current) return;
    setReadback(null);
    setEdit(null);
    setAddDraft({ key, collectedAt: '', values: {}, saving: false });
  };

  const saveAdd = async () => {
    const draft = addDraft;
    const signal = controllerRef.current?.signal;
    if (!draft || roomId === null || inFlightKey.current || !signal) return;
    const requestKey = draft.key;
    const collectedMs = new Date(draft.collectedAt).getTime();
    if (!draft.collectedAt || !Number.isFinite(collectedMs)) {
      setAddDraft({ ...draft, error: 'Collection time is required (ISO, e.g. 2026-12-13T10:15:00Z).' });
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
    inFlightKey.current = requestKey;
    setAddDraft({ ...draft, saving: true, error: undefined });
    try {
      const result = await emrApi.addFlowsheetObservation(
        { roomId, patientId: patient.id, collectedAt: draft.collectedAt.trim(), values },
        { signal },
      );
      if (!isCurrent(requestKey, signal)) return; // late response for another chart: discard
      if (!result.ok) {
        setAddDraft({ ...draft, saving: false, error: result.message });
        return;
      }
      const rows = await load(requestKey, signal);
      if (!isCurrent(requestKey, signal)) return;
      const saved = rows?.find((row) => row.id === result.vital.id);
      setAddDraft(null);
      if (saved) setReadback({ key: requestKey, kind: 'observation', vital: saved });
      onSaved?.();
    } catch (error) {
      if (!isCurrent(requestKey, signal)) return;
      setAddDraft({ ...draft, saving: false, error: error instanceof Error ? error.message : 'Save failed' });
    } finally {
      if (inFlightKey.current === requestKey) inFlightKey.current = null;
    }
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
          Times are collection times (UTC), oldest → newest. {editable ? 'Click a cell to correct that reading.' : null}
        </p>
        {editable && (
          <Button size="sm" onClick={openAdd} data-testid="flowsheet-add-observation">
            + Add observation
          </Button>
        )}
      </div>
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
          <span title={readback.vital.timestamp}>{formatCollectedAt(readback.vital.timestamp)}</span> · version {readback.vital.version ?? 1} · edited by{' '}
          {readback.vital.editedBy ?? 'unknown'} at {readback.vital.effectiveFrom ?? readback.vital.createdAt ?? '—'}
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
        <div className="overflow-x-auto">
          <table className="min-w-full border text-sm" data-testid="flowsheet-grid">
            <thead>
              <tr>
                <th className="sticky left-0 border bg-gray-50 px-2 py-1 text-left">Vital</th>
                {observations.map((observation) => (
                  <th
                    key={observation.id}
                    className={`border px-2 py-1 text-left font-medium ${latest?.id === observation.id ? 'bg-blue-50' : 'bg-gray-50'}`}
                    data-testid="flowsheet-time-column"
                    data-collected-at={observation.timestamp}
                    title={observation.timestamp}
                  >
                    {formatCollectedAt(observation.timestamp)}
                    {latest?.id === observation.id && <span className="ml-1 text-xs text-blue-700">(latest)</span>}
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
                    const isEditing = !!edit && edit.rowKey === row.key && (edit.vitalId === observation.id || observation.previous.some((p) => p.id === edit.vitalId)); // conflict reload: keep draft on the new head
                    const previous = observation.previous[0];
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
                              disabled={edit.status === 'saving'}
                              onChange={(event) => setEdit({ ...edit, draft: event.target.value, error: undefined })}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') void saveEdit();
                                if (event.key === 'Escape') setEdit(null);
                              }}
                            />
                            <div className="flex gap-1">
                              <Button size="sm" onClick={() => void saveEdit()} disabled={edit.status === 'saving'}>
                                {edit.status === 'saving' ? 'Saving…' : 'Save correction'}
                              </Button>
                              <Button size="sm" variant="outline" onClick={() => setEdit(null)} disabled={edit.status === 'saving'}>
                                Cancel
                              </Button>
                            </div>
                            {edit.error && <p role="alert" className="text-xs text-red-600">{edit.error}</p>}
                          </div>
                        ) : editable ? (
                          <button
                            type="button"
                            className="w-full text-left hover:bg-yellow-50"
                            onClick={() => startEdit(observation, row.key)}
                            aria-label={`Correct ${row.label} at ${observation.timestamp}`}
                          >
                            <span data-testid="cell-value">{text ?? '—'}</span>
                            {changed && (
                              <span
                                className="ml-1 cursor-help text-xs text-amber-700"
                                data-testid="correction-marker"
                                title={`Corrected (v${observation.version}) by ${observation.editedBy ?? 'unknown'} at ${observation.effectiveFrom ?? '—'}. Previous: ${previousText ?? 'not documented'}`}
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
                            Previous: {previousText ?? 'not documented'} · corrected by {observation.editedBy ?? 'unknown'} at{' '}
                            {observation.effectiveFrom ?? '—'} · v{observation.version ?? 1}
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
      )}

      {addDraft && (
        <div role="dialog" aria-label="Add observation" className="rounded border border-blue-300 bg-blue-50 p-3" data-testid="add-observation-dialog">
          <h4 className="mb-2 font-semibold">Add observation (new collection time)</h4>
          <p className="mb-2 text-xs text-muted-foreground">
            Creates a new reading/column. Existing readings are not changed. Applies to attempts started after saving.
          </p>
          <label className="mb-2 block text-sm">
            Collection time (ISO 8601, UTC recommended)
            <input
              aria-label="Collection time"
              className="ml-2 w-64 rounded border px-1"
              placeholder="2026-12-13T10:15:00Z"
              value={addDraft.collectedAt}
              onChange={(event) => setAddDraft({ ...addDraft, collectedAt: event.target.value, error: undefined })}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {FLOWSHEET_ROWS.map((row) => (
              <label key={row.key} className="text-sm">
                {row.label} {row.unit && <span className="text-xs text-muted-foreground">({row.unit})</span>}
                <input
                  aria-label={`New ${row.label}`}
                  className="ml-2 w-28 rounded border px-1"
                  placeholder={row.key === 'bloodPressure' ? '120/80' : row.key === 'oxygenDevice' ? 'Nasal cannula' : ''}
                  value={addDraft.values[row.key] ?? ''}
                  onChange={(event) =>
                    setAddDraft({ ...addDraft, values: { ...addDraft.values, [row.key]: event.target.value }, error: undefined })
                  }
                />
              </label>
            ))}
          </div>
          {addDraft.error && <p role="alert" className="mt-2 text-sm text-red-600">{addDraft.error}</p>}
          <div className="mt-3 flex gap-2">
            <Button size="sm" onClick={() => void saveAdd()} disabled={addDraft.saving}>
              {addDraft.saving ? 'Saving…' : 'Save new observation'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAddDraft(null)} disabled={addDraft.saving}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
