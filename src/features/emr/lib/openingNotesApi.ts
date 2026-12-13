import { supabase } from '../../../lib/supabase';
import type {
  AttemptOpeningNotes,
  OpeningNoteEntry,
  OpeningNoteSet,
  OpeningNotesScope,
  OpeningNotesWriteResult,
  PendingOpeningNotesSave,
} from './openingNotes';

type RpcResult = { data: unknown; error: { code?: string; message?: string; details?: string } | null };
type Abortable<T> = T & { abortSignal?: (signal: AbortSignal) => T };

// database.types.ts predates these functions; keep the call typed at the boundary instead of widening the client.
const notesRpc = (name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<RpcResult> => {
  const query = (supabase.rpc as unknown as (fn: string, params: Record<string, unknown>) => PromiseLike<RpcResult>)(name, args);
  const q = query as Abortable<PromiseLike<RpcResult>>;
  return Promise.resolve(signal && typeof q.abortSignal === 'function' ? q.abortSignal(signal) : query);
};

const isDatabaseErrorCode = (code?: string) => typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code);

const asEntries = (value: unknown): OpeningNoteEntry[] => (Array.isArray(value) ? (value as OpeningNoteEntry[]) : []);

export const mapOpeningNoteSet = (raw: unknown): OpeningNoteSet | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.version !== 'number' || typeof r.schoolId !== 'string' || typeof r.patientId !== 'string') return null;
  return {
    setId: typeof r.setId === 'string' ? r.setId : null,
    schoolId: r.schoolId,
    roomId: Number(r.roomId),
    patientId: r.patientId,
    version: r.version,
    entries: asEntries(r.entries),
    entriesSha256: typeof r.entriesSha256 === 'string' ? r.entriesSha256 : null,
    requestId: typeof r.requestId === 'string' ? r.requestId : null,
    updatedAt: typeof r.updatedAt === 'string' ? r.updatedAt : null,
    replayed: r.replayed === true,
  };
};

export const toOpeningNotesWriteResult = (data: unknown, error: RpcResult['error']): OpeningNotesWriteResult => {
  if (error) {
    const message = error.message ?? 'Save failed';
    if (error.code === 'PT409' || /version_conflict/.test(message)) {
      return { ok: false, kind: 'conflict', message: 'Someone else saved these opening notes first. Reload to see their version; your draft is kept.' };
    }
    if (error.code === '42501' || /forbidden/.test(message)) return { ok: false, kind: 'forbidden', message: 'Only Super Admin can edit opening notes.' };
    if (/patient_room_mismatch|school_room_mismatch|room_not_found/.test(message)) {
      return { ok: false, kind: 'invalid', message: 'This school, room/stage and patient do not belong together. Reload and try again.' };
    }
    if (error.code === '22023') return { ok: false, kind: 'invalid', message: error.details ? `${message}: ${error.details}` : message };
    if (isDatabaseErrorCode(error.code)) return { ok: false, kind: 'rejected', message };
    return { ok: false, kind: 'error', message };
  }
  const set = mapOpeningNoteSet(data);
  if (!set) return { ok: false, kind: 'error', message: 'Save returned no set' };
  return { ok: true, set, setId: set.setId, version: Number.isInteger(set.version) && set.version > 0 ? set.version : null };
};

export const openingNotesApi = {
  /** Super Admin authoring read of one scope. Throws on any failure (never "empty" on error). */
  async get(scope: OpeningNotesScope, options: { signal?: AbortSignal } = {}): Promise<OpeningNoteSet> {
    const { data, error } = await notesRpc(
      'emr_opening_notes_get',
      { p_school_id: scope.schoolId, p_room_id: scope.roomId, p_patient_id: scope.patientId },
      options.signal,
    );
    if (error) throw new Error(error.message ?? 'Could not load opening notes');
    const set = mapOpeningNoteSet(data);
    if (!set) throw new Error('Opening notes response was malformed');
    return set;
  },

  /** Save with the pending request key (a retry can never be recorded twice). */
  async save(pending: PendingOpeningNotesSave, signal?: AbortSignal): Promise<OpeningNotesWriteResult> {
    try {
      const { data, error } = await notesRpc(
        'emr_opening_notes_save',
        {
          p_school_id: pending.schoolId,
          p_room_id: pending.roomId,
          p_patient_id: pending.patientId,
          p_entries: pending.entries,
          p_base_version: pending.baseVersion,
          p_request_id: pending.requestId,
        },
        signal,
      );
      return toOpeningNotesWriteResult(data, error);
    } catch (error) {
      return { ok: false, kind: 'error', message: error instanceof Error ? error.message : 'network error' };
    }
  },

  /** The set frozen into this attempt at Case Start (own attempt, or Super Admin). Throws on failure. */
  async forAttempt(assignmentId: string, options: { signal?: AbortSignal } = {}): Promise<AttemptOpeningNotes> {
    const { data, error } = await notesRpc('emr_opening_notes_for_attempt', { p_assignment_id: assignmentId }, options.signal);
    if (error) throw new Error(error.message ?? 'Could not load opening notes');
    const r = (data ?? {}) as Record<string, unknown>;
    return {
      assignmentId,
      frozen: r.frozen === true,
      caseStarted: r.caseStarted === true,
      version: typeof r.version === 'number' ? r.version : 0,
      entries: asEntries(r.entries),
      entriesSha256: typeof r.entriesSha256 === 'string' ? r.entriesSha256 : null,
      capturedAt: typeof r.capturedAt === 'string' ? r.capturedAt : null,
    };
  },
};
