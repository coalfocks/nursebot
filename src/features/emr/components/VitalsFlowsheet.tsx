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
} from '../lib/vitalFlowsheet';

interface VitalsFlowsheetProps {
  patient: Patient;
  assignmentId?: string;
  /** Super Admin authoring view (no learner attempt) for a concrete room. */
  canEdit: boolean;
  /** Account identity; drafts are cleared when it changes. */
  accountId?: string | null;
  onSaved?: () => void;
}

type CellEdit = {
  vitalId: string;
  rowKey: FlowsheetRowKey;
  baseVersion: number;
  draft: string;
  error?: string;
  status: 'editing' | 'saving';
};

type AddDraft = {
  collectedAt: string;
  values: Partial<Record<FlowsheetRowKey, string>>;
  error?: string;
  saving: boolean;
};

type Readback = { kind: 'correction' | 'observation'; vital: FlowsheetObservation };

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
  const [observations, setObservations] = useState<FlowsheetObservation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [edit, setEdit] = useState<CellEdit | null>(null);
  const [addDraft, setAddDraft] = useState<AddDraft | null>(null);
  const [readback, setReadback] = useState<Readback | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const loadSeq = useRef(0);
  const inFlight = useRef(false);
  const roomId = typeof patient.roomId === 'number' ? patient.roomId : null;
  const editable = canEdit && roomId !== null && !assignmentId;

  const reload = useCallback(async (): Promise<FlowsheetObservation[] | null> => {
    const seq = ++loadSeq.current;
    try {
      const rows = await emrApi.listFlowsheetVitals(patient.id, assignmentId, roomId);
      if (seq !== loadSeq.current) return null; // stale read: a newer load superseded this one
      setObservations(rows);
      setLoadError(null);
      return rows;
    } catch (error) {
      if (seq !== loadSeq.current) return null;
      setLoadError(error instanceof Error ? error.message : 'Unable to load vitals');
      return null;
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [patient.id, assignmentId, roomId]);

  useEffect(() => {
    setLoading(true);
    void reload();
  }, [reload]);

  // Account change: never carry another account's drafts or readback.
  useEffect(() => {
    setEdit(null);
    setAddDraft(null);
    setReadback(null);
  }, [accountId]);

  const latest = selectLatestFlowsheetVitals(observations, assignmentId);

  const startEdit = (observation: FlowsheetObservation, rowKey: FlowsheetRowKey) => {
    if (!editable || inFlight.current) return;
    setReadback(null);
    setEdit({ vitalId: observation.id, rowKey, baseVersion: observation.version ?? 1, draft: cellDraftText(observation, rowKey), status: 'editing' });
  };

  const saveEdit = async () => {
    if (!edit || roomId === null || inFlight.current) return; // single-flight
    const parsed = parseFlowsheetCell(edit.rowKey, edit.draft);
    if (parsed.error || !parsed.values) {
      setEdit({ ...edit, error: parsed.error ?? 'Invalid value' }); // draft kept
      return;
    }
    inFlight.current = true;
    setEdit({ ...edit, status: 'saving', error: undefined });
    try {
      const result = await emrApi.correctFlowsheetVital({ vitalId: edit.vitalId, roomId, baseVersion: edit.baseVersion, values: parsed.values });
      if (!result.ok) {
        setEdit({ ...edit, status: 'editing', error: result.message }); // draft kept on conflict/error
        if (result.kind === 'conflict') void reload();
        return;
      }
      const rows = await reload(); // readback from the server, not local state
      const saved = rows?.find((row) => row.id === result.vital.id);
      setEdit(null);
      if (saved) setReadback({ kind: 'correction', vital: saved });
      onSaved?.();
    } finally {
      inFlight.current = false;
    }
  };

  const openAdd = () => {
    if (!editable || inFlight.current) return;
    setReadback(null);
    setEdit(null);
    setAddDraft({ collectedAt: '', values: {}, saving: false });
  };

  const saveAdd = async () => {
    if (!addDraft || roomId === null || inFlight.current) return;
    const collectedMs = new Date(addDraft.collectedAt).getTime();
    if (!addDraft.collectedAt || !Number.isFinite(collectedMs)) {
      setAddDraft({ ...addDraft, error: 'Collection time is required (ISO, e.g. 2026-12-13T10:15:00Z).' });
      return;
    }
    const values: FlowsheetValues = {};
    for (const row of FLOWSHEET_ROWS) {
      const raw = addDraft.values[row.key];
      if (raw === undefined || raw.trim() === '') continue;
      const parsed = parseFlowsheetCell(row.key, raw);
      if (parsed.error || !parsed.values) {
        setAddDraft({ ...addDraft, error: `${row.label}: ${parsed.error}` });
        return;
      }
      Object.assign(values, parsed.values);
    }
    if (!Object.keys(values).length) {
      setAddDraft({ ...addDraft, error: 'Enter at least one reading.' });
      return;
    }
    inFlight.current = true;
    setAddDraft({ ...addDraft, saving: true, error: undefined });
    try {
      const result = await emrApi.addFlowsheetObservation({ roomId, patientId: patient.id, collectedAt: addDraft.collectedAt.trim(), values });
      if (!result.ok) {
        setAddDraft({ ...addDraft, saving: false, error: result.message });
        return;
      }
      const rows = await reload();
      const saved = rows?.find((row) => row.id === result.vital.id);
      setAddDraft(null);
      if (saved) setReadback({ kind: 'observation', vital: saved });
      onSaved?.();
    } finally {
      inFlight.current = false;
    }
  };

  if (loading) return <p className="text-sm text-muted-foreground">Loading flowsheet…</p>;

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
      {loadError && <p role="alert" className="text-sm text-red-600">{loadError}</p>}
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
                    const isEditing = edit?.vitalId === observation.id && edit.rowKey === row.key;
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
