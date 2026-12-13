import { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from './ui/Button';
import { Card, CardContent, CardHeader, CardTitle } from './ui/Card';
import { VitalSaveUnconfirmedNotice, type UnconfirmedSaveState } from './VitalSaveUnconfirmedNotice';
import { OpeningNotesView } from './OpeningNotesView';
import {
  MAX_BODY,
  MAX_SHIFT_LABEL,
  MAX_TITLE,
  OPENING_NOTE_DISCIPLINES,
  canonicalEntries,
  createPendingOpeningNotesSave,
  newOpeningEntry,
  openingNotesScopeKey,
  recheckOpeningNotesSave,
  saveOpeningNotesWithConfirmation,
  validateOpeningEntries,
  type OpeningNoteEntry,
  type OpeningNoteSet,
  type OpeningNotesSaveDeps,
  type PendingOpeningNotesSave,
} from '../lib/openingNotes';
import { openingNotesApi } from '../lib/openingNotesApi';
import { useSchools } from '../../../hooks/useSchools';

export interface SchoolOption {
  id: string;
  label: string;
}

type Loaded = { key: string; status: 'loading' } | { key: string; status: 'error'; message: string } | { key: string; status: 'ready'; set: OpeningNoteSet };

interface Draft {
  key: string;
  entries: OpeningNoteEntry[];
  baseVersion: number;
  saving: boolean;
  pending?: PendingOpeningNotesSave;
  unconfirmed?: UnconfirmedSaveState;
  errors: string[];
  notice?: string;
  conflict?: boolean;
}

const scopeOf = (pending: PendingOpeningNotesSave) => ({ schoolId: pending.schoolId, roomId: pending.roomId, patientId: pending.patientId });

/**
 * Super Admin authoring of the opening notes for one school + room (= stage) + patient. Saves apply to NEW attempts only
 * (the server freezes the set into each attempt at Case Start). A save is reported only after a fresh read shows exactly
 * the submitted notes; otherwise the draft stays with Recheck (read only) / Retry (same request key).
 */
export function OpeningNotesAuthoring({
  accountId,
  patientId,
  roomId,
  assignmentId,
  schools,
  defaultSchoolId,
}: {
  accountId: string | null;
  patientId: string;
  roomId: number;
  assignmentId?: string | null;
  schools: SchoolOption[];
  defaultSchoolId?: string | null;
}) {
  const [schoolId, setSchoolId] = useState<string | null>(defaultSchoolId ?? schools[0]?.id ?? null);
  useEffect(() => {
    if (!schoolId && (defaultSchoolId || schools[0]?.id)) setSchoolId(defaultSchoolId ?? schools[0]?.id ?? null);
  }, [schoolId, defaultSchoolId, schools]);

  const key = openingNotesScopeKey({ accountId, schoolId, patientId, roomId, assignmentId });
  const keyRef = useRef(key);
  keyRef.current = key; // updated during render so a response arriving before effects run is already stale
  const controllerRef = useRef<AbortController | null>(null);
  const inFlightKey = useRef<string | null>(null);
  const loadSeq = useRef(0);
  const [loadedState, setLoaded] = useState<Loaded | null>(null);
  const [draftState, setDraft] = useState<Draft | null>(null);
  const loaded = loadedState?.key === key ? loadedState : null;
  const draft = draftState?.key === key ? draftState : null;

  const load = useCallback(
    async (requestKey: string, signal: AbortSignal, replaceDraft: boolean) => {
      if (!schoolId) return;
      const seq = ++loadSeq.current;
      const stale = () => seq !== loadSeq.current || signal.aborted || keyRef.current !== requestKey;
      try {
        const set = await openingNotesApi.get({ schoolId, roomId, patientId }, { signal });
        if (stale()) return; // late read for another scope
        setLoaded({ key: requestKey, status: 'ready', set });
        if (replaceDraft) setDraft({ key: requestKey, entries: set.entries, baseVersion: set.version, saving: false, errors: [] });
      } catch (error) {
        if (stale()) return;
        setLoaded({ key: requestKey, status: 'error', message: error instanceof Error ? error.message : 'Could not load' });
      }
    },
    [schoolId, roomId, patientId],
  );

  // Scope change (account, school, patient, room/stage, attempt): abort in-flight requests, drop the draft and notices.
  useEffect(() => {
    const controller = new AbortController();
    controllerRef.current = controller;
    inFlightKey.current = null;
    setDraft(null);
    setLoaded({ key, status: 'loading' });
    void load(key, controller.signal, true);
    return () => controller.abort();
  }, [key, load]);

  const updateEntries = (fn: (entries: OpeningNoteEntry[]) => OpeningNoteEntry[]) =>
    setDraft((prev) => (prev && prev.key === keyRef.current && !prev.saving && !prev.pending ? { ...prev, entries: fn(prev.entries), notice: undefined, errors: [] } : prev));
  const updateEntry = (id: string, patch: Partial<OpeningNoteEntry>) =>
    updateEntries((entries) => entries.map((e) => (e.id === id ? { ...e, ...patch } : e)));

  const run = async (pending: PendingOpeningNotesSave, mode: 'save' | 'recheck') => {
    const signal = controllerRef.current?.signal;
    if (!signal || keyRef.current !== pending.scopeKey) return;
    inFlightKey.current = pending.scopeKey;
    setDraft((prev) =>
      prev && prev.key === pending.scopeKey
        ? { ...prev, saving: true, pending, errors: [], notice: undefined, unconfirmed: prev.unconfirmed ? { ...prev.unconfirmed, busy: true } : undefined }
        : prev,
    );
    const isCurrent = () => !signal.aborted && keyRef.current === pending.scopeKey;
    const deps: OpeningNotesSaveDeps = {
      write: (p, s) => openingNotesApi.save(p, s),
      read: (s) => openingNotesApi.get(scopeOf(pending), { signal: s }),
      isCurrent,
      signal,
    };
    const outcome = mode === 'recheck' ? await recheckOpeningNotesSave(pending, deps) : await saveOpeningNotesWithConfirmation(pending, deps);
    if (outcome.status === 'stale' || !isCurrent()) return; // another scope is open now: touch nothing
    inFlightKey.current = null;
    const k = pending.scopeKey;
    if (outcome.status === 'confirmed') {
      setLoaded({ key: k, status: 'ready', set: outcome.set });
      setDraft({
        key: k,
        entries: outcome.set.entries,
        baseVersion: outcome.set.version,
        saving: false,
        errors: [],
        notice: `Saved version ${outcome.set.version} (read back from the server). New attempts will start with these notes; attempts already started keep theirs.`,
      });
      return;
    }
    if (outcome.status === 'rejected') {
      setDraft((prev) =>
        prev && prev.key === k
          ? { ...prev, saving: false, pending: undefined, unconfirmed: undefined, errors: [outcome.message], conflict: outcome.kind === 'conflict' } // draft kept
          : prev,
      );
      return;
    }
    setDraft((prev) =>
      prev && prev.key === k
        ? { ...prev, saving: false, pending: outcome.pending, unconfirmed: { reason: outcome.reason, notRecorded: outcome.notRecorded, busy: false } }
        : prev,
    );
  };

  const save = () => {
    if (!draft || !schoolId || inFlightKey.current || draft.saving || draft.pending) return; // single-flight; unconfirmed: Recheck/Retry only
    const entries = canonicalEntries(draft.entries);
    const errors = validateOpeningEntries(entries);
    if (errors.length) {
      setDraft({ ...draft, errors });
      return;
    }
    const pending = createPendingOpeningNotesSave({ scopeKey: key, scope: { schoolId, roomId, patientId }, baseVersion: draft.baseVersion, entries });
    void run(pending, 'save');
  };
  const recheck = () => {
    if (!draft?.pending || inFlightKey.current) return;
    void run(draft.pending, 'recheck');
  };
  const retry = () => {
    if (!draft?.pending || !draft.unconfirmed?.notRecorded || inFlightKey.current) return; // only after a recheck found nothing
    void run(draft.pending, 'save');
  };
  const reloadSaved = () => {
    const signal = controllerRef.current?.signal;
    if (!signal || inFlightKey.current) return;
    void load(key, signal, true);
  };

  const locked = !draft || draft.saving || Boolean(draft.pending);
  const savedSet = loaded?.status === 'ready' ? loaded.set : null;

  return (
    <Card data-testid="opening-notes-authoring">
      <CardHeader>
        <CardTitle>Opening notes (Super Admin)</CardTitle>
        <p className="text-sm text-muted-foreground">
          Scoped to the selected school, this room/stage and this patient. Saving applies to <strong>new attempts only</strong>; attempts that
          already started keep the notes they started with.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-xs text-muted-foreground">School</span>
          <select
            data-testid="opening-notes-school"
            className="w-full max-w-sm rounded-md border border-border px-3 py-2 text-sm"
            value={schoolId ?? ''}
            onChange={(e) => setSchoolId(e.target.value || null)}
          >
            {schools.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>

        {!loaded || loaded.status === 'loading' ? (
          <p className="text-sm text-muted-foreground">Loading opening notes…</p>
        ) : loaded.status === 'error' ? (
          <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            Opening notes could not be loaded ({loaded.message}).
          </p>
        ) : null}

        {draft && (
          <div className="space-y-3" data-testid="opening-notes-editor">
            <p className="text-xs text-muted-foreground" data-testid="opening-notes-saved-version">
              Saved version: {draft.baseVersion === 0 ? 'none yet' : draft.baseVersion}
            </p>
            {draft.entries.length === 0 && (
              <Button size="sm" disabled={locked} onClick={() => updateEntries(() => [newOpeningEntry('opening')])} data-testid="opening-notes-start">
                <Plus className="h-4 w-4" /> Add Nursing opening note
              </Button>
            )}
            {draft.entries.map((entry, index) => (
              <fieldset
                key={entry.id}
                data-testid={entry.kind === 'opening' ? 'opening-entry-editor-opening' : 'opening-entry-editor-earlier'}
                className={`space-y-2 rounded-md border p-3 ${entry.planOnly ? 'border-dashed border-amber-400 bg-amber-50/40' : 'border-slate-200'}`}
                disabled={locked}
              >
                <legend className="px-1 text-sm font-semibold">{entry.kind === 'opening' ? 'Nursing opening note' : `Earlier entry ${index}`}</legend>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                  <label className="flex flex-col text-xs">
                    Discipline
                    <select
                      aria-label="Discipline"
                      className="mt-1 rounded-md border border-border px-2 py-1 text-sm"
                      value={entry.discipline}
                      disabled={entry.kind === 'opening'}
                      onChange={(e) => updateEntry(entry.id, { discipline: e.target.value })}
                    >
                      {OPENING_NOTE_DISCIPLINES.map((d) => (
                        <option key={d} value={d}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col text-xs">
                    When
                    <select
                      aria-label="When"
                      className="mt-1 rounded-md border border-border px-2 py-1 text-sm"
                      value={entry.timeKind}
                      onChange={(e) =>
                        updateEntry(entry.id, e.target.value === 'case_day' ? { timeKind: 'case_day', caseDay: entry.caseDay ?? 1 } : { timeKind: 'shift', shiftLabel: entry.shiftLabel ?? 'Day shift' })
                      }
                    >
                      <option value="shift">Shift</option>
                      <option value="case_day">Case day</option>
                    </select>
                  </label>
                  {entry.timeKind === 'case_day' ? (
                    <label className="flex flex-col text-xs">
                      Case day
                      <input
                        aria-label="Case day"
                        type="number"
                        min={0}
                        max={365}
                        className="mt-1 rounded-md border border-border px-2 py-1 text-sm"
                        value={entry.caseDay ?? ''}
                        onChange={(e) => updateEntry(entry.id, { caseDay: e.target.value === '' ? null : Number(e.target.value) })}
                      />
                    </label>
                  ) : (
                    <label className="flex flex-col text-xs">
                      Shift
                      <input
                        aria-label="Shift"
                        maxLength={MAX_SHIFT_LABEL}
                        className="mt-1 rounded-md border border-border px-2 py-1 text-sm"
                        value={entry.shiftLabel ?? ''}
                        onChange={(e) => updateEntry(entry.id, { shiftLabel: e.target.value })}
                      />
                    </label>
                  )}
                </div>
                <label className="flex flex-col text-xs">
                  Title
                  <input
                    aria-label="Title"
                    maxLength={MAX_TITLE}
                    className="mt-1 rounded-md border border-border px-2 py-1 text-sm"
                    value={entry.title}
                    onChange={(e) => updateEntry(entry.id, { title: e.target.value })}
                  />
                </label>
                <label className="flex flex-col text-xs">
                  Note text
                  <textarea
                    aria-label="Note text"
                    maxLength={MAX_BODY}
                    rows={entry.kind === 'opening' ? 8 : 4}
                    className="mt-1 rounded-md border border-border px-2 py-1 text-sm"
                    value={entry.body}
                    onChange={(e) => updateEntry(entry.id, { body: e.target.value })}
                  />
                </label>
                <div className="flex items-center justify-between">
                  <label className="flex items-center gap-2 text-sm">
                    <input aria-label="Plan only" type="checkbox" checked={entry.planOnly} onChange={(e) => updateEntry(entry.id, { planOnly: e.target.checked })} />
                    Plan only (not a completed visit)
                  </label>
                  {entry.kind === 'earlier' && (
                    <Button size="sm" variant="ghost" onClick={() => updateEntries((all) => all.filter((e) => e.id !== entry.id))} aria-label="Remove entry">
                      <Trash2 className="h-4 w-4 text-red-600" />
                    </Button>
                  )}
                </div>
              </fieldset>
            ))}
            <div className="flex flex-wrap gap-2">
              {draft.entries.length > 0 && (
                <Button size="sm" variant="outline" disabled={locked} onClick={() => updateEntries((all) => [...all, newOpeningEntry('earlier')])} data-testid="opening-notes-add-earlier">
                  <Plus className="h-4 w-4" /> Add earlier entry
                </Button>
              )}
              {draft.entries.length > 0 && (
                <Button size="sm" variant="ghost" disabled={locked} onClick={() => updateEntries(() => [])} data-testid="opening-notes-clear">
                  Remove all
                </Button>
              )}
              <Button size="sm" disabled={locked} onClick={save} data-testid="opening-notes-save">
                {draft.saving ? 'Saving…' : 'Save opening notes'}
              </Button>
            </div>
            {draft.errors.length > 0 && (
              <div role="alert" data-testid="opening-notes-errors" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                {draft.errors.map((e) => (
                  <p key={e}>{e}</p>
                ))}
                {draft.conflict && (
                  <Button size="sm" variant="outline" className="mt-2" onClick={reloadSaved} data-testid="opening-notes-load-saved">
                    Discard my draft and load the saved version
                  </Button>
                )}
              </div>
            )}
            {draft.unconfirmed && <VitalSaveUnconfirmedNotice state={draft.unconfirmed} onRecheck={recheck} onRetry={retry} />}
            {draft.notice && (
              <p role="status" data-testid="opening-notes-saved" className="rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                {draft.notice}
              </p>
            )}
          </div>
        )}

        {savedSet && savedSet.entries.length > 0 && (
          <OpeningNotesView entries={savedSet.entries} title="Learner preview (saved version)" subtitle="What a NEW attempt in this scope will see, read-only." />
        )}
      </CardContent>
    </Card>
  );
}

/** Super Admin entry point: loads the school list, then renders the authoring card. */
export function OpeningNotesAuthoringSection(props: Omit<Parameters<typeof OpeningNotesAuthoring>[0], 'schools'>) {
  const { schools, loading } = useSchools();
  if (loading) return <p className="text-sm text-muted-foreground">Loading schools…</p>;
  if (!schools.length) return null;
  return <OpeningNotesAuthoring {...props} schools={schools.map((s) => ({ id: s.id, label: String(s.display_name || s.name) }))} />;
}
