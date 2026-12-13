import { flowsheetIsolationKey } from './vitalFlowsheet';
import { SAVE_TIMEOUT_MS } from './vitalSaveConfirmation';

// Local copies of the vitals save helpers (kept private there; the shipped vitals module is intentionally not changed).
export const newRequestId = (): string => {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === 'function') c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

class SaveTimeoutError extends Error {}

const withTimeout = async <T,>(work: (signal: AbortSignal) => Promise<T>, signal: AbortSignal | undefined, timeoutMs: number): Promise<T> => {
  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new SaveTimeoutError('timed out'));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
};

/**
 * EMR opening notes (server: supabase/migrations/20261213180000_emr_opening_notes.sql).
 *
 * A Super Admin authors one set per school + stage room + patient: a Nursing opening note plus optional earlier entries.
 * Each entry has a discipline, a case day or shift, a title, a body and a plan-only flag (a plan is not a completed visit and
 * is always shown apart from completed entries). The set is frozen into each attempt at Case Start; learners read only their
 * own attempt's frozen copy. Saves are compare-and-set on the set version and idempotent on a client request key, and are
 * reported as saved only after a fresh read shows exactly what was submitted (same protocol as the vitals editors).
 */
export const OPENING_NOTE_DISCIPLINES = [
  'Nursing',
  'Physician',
  'Advanced practice provider',
  'Respiratory therapy',
  'Pharmacy',
  'Physical therapy',
  'Occupational therapy',
  'Social work',
  'Case management',
  'Nutrition',
  'Other',
] as const;
export type OpeningNoteDiscipline = (typeof OPENING_NOTE_DISCIPLINES)[number];

export const MAX_OPENING_ENTRIES = 20;
export const MAX_TITLE = 200;
export const MAX_BODY = 20000;
export const MAX_SHIFT_LABEL = 60;

export interface OpeningNoteEntry {
  id: string;
  kind: 'opening' | 'earlier';
  discipline: string;
  timeKind: 'case_day' | 'shift';
  /** Whole case day (0..365) when timeKind = case_day, else null. */
  caseDay: number | null;
  /** Shift label when timeKind = shift, else null. */
  shiftLabel: string | null;
  title: string;
  body: string;
  /** A plan (not yet done), never a completed visit. */
  planOnly: boolean;
}

export interface OpeningNotesScope {
  schoolId: string;
  roomId: number;
  patientId: string;
}

export interface OpeningNoteSet extends OpeningNotesScope {
  setId: string | null;
  /** 0 = no set saved yet. */
  version: number;
  entries: OpeningNoteEntry[];
  entriesSha256: string | null;
  /** Request key of the save that produced this version. */
  requestId: string | null;
  updatedAt: string | null;
  replayed: boolean;
}

export interface AttemptOpeningNotes {
  assignmentId: string;
  /** false = this attempt has no frozen set (started before one existed, or not started yet). */
  frozen: boolean;
  caseStarted: boolean;
  version: number;
  entries: OpeningNoteEntry[];
  entriesSha256: string | null;
  capturedAt: string | null;
}

/**
 * Isolation key for one authoring scope: account + patient + room (= stage) + attempt (the shared chart key) + school.
 * Drafts, notices and every async response are bound to it; anything carrying another key is discarded.
 */
export const openingNotesScopeKey = (parts: {
  accountId?: string | null;
  schoolId?: string | null;
  patientId: string;
  roomId?: number | null;
  assignmentId?: string | null;
}): string =>
  JSON.stringify([
    flowsheetIsolationKey({ accountId: parts.accountId, patientId: parts.patientId, roomId: parts.roomId, assignmentId: parts.assignmentId }),
    parts.schoolId ?? null,
  ]);

export const newOpeningEntry = (kind: OpeningNoteEntry['kind']): OpeningNoteEntry => ({
  id: newRequestId(),
  kind,
  discipline: kind === 'opening' ? 'Nursing' : 'Physician',
  timeKind: 'shift',
  caseDay: null,
  shiftLabel: 'Day shift',
  title: '',
  body: '',
  planOnly: false,
});

/** Exactly the stored form (same keys and order as the server's canonical form; text trimmed). */
export const canonicalEntry = (entry: OpeningNoteEntry): OpeningNoteEntry => ({
  id: entry.id,
  kind: entry.kind,
  discipline: entry.discipline,
  timeKind: entry.timeKind,
  caseDay: entry.timeKind === 'case_day' ? entry.caseDay : null,
  shiftLabel: entry.timeKind === 'shift' ? (entry.shiftLabel ?? '').trim() : null,
  title: entry.title.trim(),
  body: entry.body.trim(),
  planOnly: entry.planOnly === true,
});

export const canonicalEntries = (entries: OpeningNoteEntry[]): OpeningNoteEntry[] => entries.map(canonicalEntry);

/** Client-side mirror of the server validation (the server re-checks everything). Returns readable problems. */
export const validateOpeningEntries = (entries: OpeningNoteEntry[]): string[] => {
  const errors: string[] = [];
  if (entries.length > MAX_OPENING_ENTRIES) errors.push(`At most ${MAX_OPENING_ENTRIES} entries.`);
  if (entries.length > 0) {
    const openings = entries.filter((e) => e.kind === 'opening');
    if (openings.length !== 1 || entries[0].kind !== 'opening' || entries[0].discipline !== 'Nursing') {
      errors.push('The first entry must be the one Nursing opening note.');
    }
  }
  const ids = new Set<string>();
  entries.forEach((raw, index) => {
    const e = canonicalEntry(raw);
    const label = index === 0 && e.kind === 'opening' ? 'Opening note' : `Earlier entry ${index}`;
    if (ids.has(e.id)) errors.push(`${label}: duplicate id.`);
    ids.add(e.id);
    if (!(OPENING_NOTE_DISCIPLINES as readonly string[]).includes(e.discipline)) errors.push(`${label}: choose a discipline.`);
    if (e.timeKind === 'case_day') {
      if (e.caseDay === null || !Number.isInteger(e.caseDay) || e.caseDay < 0 || e.caseDay > 365) errors.push(`${label}: case day must be a whole number 0–365.`);
    } else if (!e.shiftLabel || e.shiftLabel.length > MAX_SHIFT_LABEL) {
      errors.push(`${label}: shift is required (up to ${MAX_SHIFT_LABEL} characters).`);
    }
    if (!e.title || e.title.length > MAX_TITLE) errors.push(`${label}: title is required (up to ${MAX_TITLE} characters).`);
    if (!e.body || e.body.length > MAX_BODY) errors.push(`${label}: note text is required (up to ${MAX_BODY} characters).`);
  });
  return errors;
};

/** Field-by-field equality of two canonical entry lists (order matters). */
export const sameEntries = (a: OpeningNoteEntry[], b: OpeningNoteEntry[]): boolean =>
  a.length === b.length &&
  a.every((x, i) => {
    const y = b[i];
    return (
      x.id === y.id &&
      x.kind === y.kind &&
      x.discipline === y.discipline &&
      x.timeKind === y.timeKind &&
      x.caseDay === y.caseDay &&
      x.shiftLabel === y.shiftLabel &&
      x.title === y.title &&
      x.body === y.body &&
      x.planOnly === y.planOnly
    );
  });

export const entryTimingLabel = (entry: OpeningNoteEntry): string =>
  entry.timeKind === 'case_day' ? `Case day ${entry.caseDay ?? '—'}` : entry.shiftLabel || 'Shift';

/** Completed entries and plans are never mixed: plans are listed separately and marked as not done. */
export const groupOpeningEntries = (entries: OpeningNoteEntry[]) => ({
  opening: entries.find((e) => e.kind === 'opening' && !e.planOnly) ?? null,
  completed: entries.filter((e) => !e.planOnly && e.kind !== 'opening'),
  plans: entries.filter((e) => e.planOnly),
});

// ---------------------------------------------------------------------------------------------------------------------
// Confirm-after-save (same protocol as vitalSaveConfirmation: fresh read, Recheck never writes, Retry reuses the key).

export interface PendingOpeningNotesSave extends OpeningNotesScope {
  /** Scope key the save was made under; never confirmed against another scope. */
  scopeKey: string;
  /** Client idempotency key, generated once per intended save and reused on retry. */
  requestId: string;
  baseVersion: number;
  /** Canonical entries as submitted. */
  entries: OpeningNoteEntry[];
  /** Exactly what the save response carried (null = missing / no response). */
  returnedVersion: number | null;
  returnedSetId: string | null;
}

export type OpeningNotesWriteResult =
  | { ok: true; set: OpeningNoteSet; setId: string | null; version: number | null }
  | { ok: false; kind: 'conflict' | 'forbidden' | 'invalid' | 'rejected' | 'error'; message: string };

export type OpeningNotesCheck =
  | { status: 'confirmed'; set: OpeningNoteSet }
  | { status: 'unconfirmed'; reason: string; notRecorded: boolean };

export type OpeningNotesSaveOutcome =
  | { status: 'confirmed'; set: OpeningNoteSet; pending: PendingOpeningNotesSave }
  | { status: 'rejected'; kind: 'conflict' | 'forbidden' | 'invalid' | 'rejected'; message: string }
  | { status: 'unconfirmed'; reason: string; notRecorded: boolean; pending: PendingOpeningNotesSave; set?: OpeningNoteSet }
  | { status: 'stale' };

export const createPendingOpeningNotesSave = (input: {
  scopeKey: string;
  scope: OpeningNotesScope;
  baseVersion: number;
  entries: OpeningNoteEntry[];
}): PendingOpeningNotesSave => ({
  ...input.scope,
  scopeKey: input.scopeKey,
  baseVersion: input.baseVersion,
  entries: canonicalEntries(input.entries),
  requestId: newRequestId(),
  returnedVersion: null,
  returnedSetId: null,
});

/** Pure check of a pending save against a fresh read of its scope. */
export const checkOpeningNotesSave = (
  pending: PendingOpeningNotesSave,
  fresh: OpeningNoteSet,
  options: { requireResponseIdentity: boolean },
): OpeningNotesCheck => {
  const unconfirmed = (reason: string, notRecorded = false): OpeningNotesCheck => ({ status: 'unconfirmed', reason, notRecorded });
  if (options.requireResponseIdentity && pending.returnedVersion === null) {
    return unconfirmed('The save response did not include the saved version.');
  }
  if (fresh.schoolId !== pending.schoolId || fresh.roomId !== pending.roomId || fresh.patientId !== pending.patientId) {
    return unconfirmed('The fresh read belongs to another school, room/stage or patient.');
  }
  if (fresh.requestId !== pending.requestId) {
    // The head is unchanged since the draft was opened: this save definitely did not land, so an explicit retry (same key) is safe.
    if (fresh.version === pending.baseVersion) return unconfirmed('A fresh read does not contain this save.', true);
    return unconfirmed('The notes were changed by someone else after this save. Reload to see the current version; your draft is kept.');
  }
  if (pending.returnedSetId && fresh.setId !== pending.returnedSetId) return unconfirmed('The fresh read is a different set than the one saved.');
  if ((pending.returnedVersion !== null && fresh.version !== pending.returnedVersion) || fresh.version !== pending.baseVersion + 1) {
    return unconfirmed('The saved set has a different version than expected.');
  }
  if (!sameEntries(fresh.entries, pending.entries)) return unconfirmed('The saved notes differ from what was submitted.');
  return { status: 'confirmed', set: fresh };
};

export interface OpeningNotesSaveDeps {
  write: (pending: PendingOpeningNotesSave, signal: AbortSignal) => Promise<OpeningNotesWriteResult>;
  /** Fresh read of the same scope (throws on failure). */
  read: (signal: AbortSignal) => Promise<OpeningNoteSet>;
  /** Is pending.scopeKey still the open scope? Checked after every await. */
  isCurrent: () => boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

const readAndCheck = async (
  pending: PendingOpeningNotesSave,
  deps: OpeningNotesSaveDeps,
  requireResponseIdentity: boolean,
): Promise<OpeningNotesSaveOutcome> => {
  let fresh: OpeningNoteSet;
  try {
    fresh = await withTimeout((s) => deps.read(s), deps.signal, deps.timeoutMs ?? SAVE_TIMEOUT_MS);
  } catch {
    if (!deps.isCurrent()) return { status: 'stale' };
    return { status: 'unconfirmed', reason: 'The notes could not be re-read to confirm the save.', notRecorded: false, pending };
  }
  if (!deps.isCurrent()) return { status: 'stale' };
  const check = checkOpeningNotesSave(pending, fresh, { requireResponseIdentity });
  if (check.status === 'confirmed') return { status: 'confirmed', set: check.set, pending };
  return { status: 'unconfirmed', reason: check.reason, notRecorded: check.notRecorded, pending, set: fresh };
};

/** One write (first save or explicit retry with the SAME pending/request key), then a fresh read. Callers are single-flight. */
export const saveOpeningNotesWithConfirmation = async (
  pending: PendingOpeningNotesSave,
  deps: OpeningNotesSaveDeps,
): Promise<OpeningNotesSaveOutcome> => {
  if (!deps.isCurrent()) return { status: 'stale' };
  let result: OpeningNotesWriteResult;
  try {
    result = await withTimeout((s) => deps.write(pending, s), deps.signal, deps.timeoutMs ?? SAVE_TIMEOUT_MS);
  } catch (error) {
    if (!deps.isCurrent()) return { status: 'stale' };
    const reason = error instanceof SaveTimeoutError ? 'The save timed out before the server answered.' : 'The save response was lost.';
    return { status: 'unconfirmed', reason, notRecorded: false, pending };
  }
  if (!deps.isCurrent()) return { status: 'stale' };
  if (!result.ok) {
    if (result.kind === 'error') {
      return { status: 'unconfirmed', reason: `The save failed without a definite answer (${result.message}).`, notRecorded: false, pending };
    }
    return { status: 'rejected', kind: result.kind, message: result.message };
  }
  const answered: PendingOpeningNotesSave = { ...pending, returnedVersion: result.version, returnedSetId: result.setId };
  if (answered.returnedVersion === null) {
    return { status: 'unconfirmed', reason: 'The save response did not include the saved version.', notRecorded: false, pending: answered };
  }
  return readAndCheck(answered, deps, true);
};

/** Recheck an unconfirmed save: re-read only. Never writes. */
export const recheckOpeningNotesSave = (
  pending: PendingOpeningNotesSave,
  deps: Omit<OpeningNotesSaveDeps, 'write'>,
): Promise<OpeningNotesSaveOutcome> => {
  if (!deps.isCurrent()) return Promise.resolve({ status: 'stale' });
  return readAndCheck(pending, { ...deps, write: () => Promise.reject(new Error('recheck never writes')) }, false);
};
