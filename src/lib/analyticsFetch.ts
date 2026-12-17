// Complete, deterministic retrieval of every authorized Admin Analytics attempt.
//
// The previous loop paged with OFFSET over `ORDER BY created_at DESC`. created_at is not unique (bulk assignment
// creates hundreds of rows with one timestamp), so Postgres may return tied rows in a different order per request
// and rows can be skipped or repeated across a page boundary; inserts/deletes mid-load also shift offsets, and a page
// shorter than requested (server max-rows cap below the client page size) ended the load early. Totals were then
// silently computed from a partial set.
//
// Now: keyset pagination over the unique total order (created_at DESC NULLS FIRST, id DESC), the exact server count
// taken with the first page, and a post-load check that unique ids == count. A mismatch retries once, then fails the
// load visibly instead of computing partial totals. Rows are de-duplicated by assignment id.
import { roomClinicalTags, type ClinicalRoomTagRelation } from './clinicalRoomTags';
import { buildAnalyticsDirectorySelect, buildAnalyticsSelect, isMissingAnalyticsTags, isMissingCaseStartColumn } from './analyticsQuery';
import type { AnalyticsRow } from './analyticsMetrics';

export type RawAnalyticsRecord = {
  id: string;
  school_id: string | null;
  is_sandbox: boolean;
  school: { id: string; name: string | null } | null;
  student_id: string;
  room_id: number;
  status: string | null;
  feedback_status: string | null;
  communication_score: number | null;
  mdm_score: number | null;
  grade: number | null;
  technical_incomplete?: boolean | null;
  created_at: string | null;
  scoring_start_at: string | null;
  case_started_at?: string | null;
  safety_result: Record<string, unknown> | null;
  completed_at: string | null;
  feedback_generated_at: string | null;
  case_difficulty: string | null;
  communication_breakdown: Record<string, unknown> | null;
  mdm_breakdown: Record<string, unknown> | null;
  nurse_feedback: Record<string, unknown> | null;
  feedback_debrief: Record<string, unknown> | null;
  student: { id: string; full_name: string | null; role: string | null } | null;
  room: (ClinicalRoomTagRelation & { id: number; room_number: string | null; specialty_id: string | null; specialty_ids: string[] | null }) | null;
};

export type AnalyticsQueryResult = { data: unknown[] | null; error: unknown; count?: number | null };
/** The subset of the PostgREST query builder this module uses (satisfied by supabase-js and postgrest-js). */
export interface AnalyticsQuery extends PromiseLike<AnalyticsQueryResult> {
  abortSignal?(signal: AbortSignal): AnalyticsQuery;
  order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): AnalyticsQuery;
  eq(column: string, value: unknown): AnalyticsQuery;
  or(filters: string): AnalyticsQuery;
  limit(count: number): AnalyticsQuery;
  range(from: number, to: number): AnalyticsQuery;
}
export type AnalyticsFetchClient = {
  from(table: 'student_room_assignments'): { select(columns: string, options?: { count?: 'exact' }): AnalyticsQuery };
};

export type AnalyticsFetchOptions = { schoolId: string | null; includeTest: boolean; pageSize?: number; signal?: AbortSignal; onPage?: () => void };
export type AnalyticsFetchResult = { rows: RawAnalyticsRecord[]; caseStartAvailable: boolean; clinicalTagsAvailable: boolean; expectedCount: number; attempts: number };

export const ANALYTICS_PAGE_SIZE = 1000;

export class AnalyticsIncompleteError extends Error {
  constructor(readonly retrieved: number, readonly expected: number | null) {
    super(expected == null
      ? 'Could not retrieve all attempts: the server did not report how many attempts are in scope, so totals cannot be verified. Please reload.'
      : `Could not retrieve all attempts: retrieved ${retrieved} of ${expected} attempts in scope. Totals are not shown to avoid partial results. Please reload.`);
    this.name = 'AnalyticsIncompleteError';
  }
}

/** Keep the first occurrence of each assignment id, preserving order. */
export const dedupeByAssignmentId = <T extends { id: string }>(rows: T[]): T[] => {
  const seen = new Set<string>();
  return rows.filter((row) => (seen.has(row.id) ? false : (seen.add(row.id), true)));
};

const quote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * Rows strictly after `last` in (created_at DESC NULLS FIRST, id DESC). NULL created_at sorts first, so after a NULL
 * cursor come the remaining NULLs (smaller id) and then every non-NULL row; after a non-NULL cursor, NULLs never follow.
 */
export const keysetAfter = (last: Pick<RawAnalyticsRecord, 'id' | 'created_at'>): string => last.created_at == null
  ? `created_at.not.is.null,and(created_at.is.null,id.lt.${quote(last.id)})`
  : `created_at.lt.${quote(last.created_at)},and(created_at.eq.${quote(last.created_at)},id.lt.${quote(last.id)})`;

class MissingCaseStartColumn extends Error {}
class MissingClinicalTags extends Error {}

// PostgreSQL also reports 57014 for deliberate cancellations. Never retry those.
function isStatementTimeout(error: unknown) {
  if (!error || typeof error !== 'object') return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  return code === '57014' && typeof message === 'string' && /statement timeout/i.test(message);
}

type DirectoryRecord = Pick<RawAnalyticsRecord,
  'id' | 'created_at' | 'school_id' | 'school' | 'is_sandbox' | 'student_id' | 'student' | 'room_id' | 'room'>;
type ReadOptions = AnalyticsFetchOptions & { directoryOnly?: boolean; roomId?: number; learnerId?: string };

type PageBudget = { limit: number; retried: boolean };

async function fetchOnce<T extends DirectoryRecord>(client: AnalyticsFetchClient,
  { schoolId, includeTest, signal, onPage, directoryOnly, roomId, learnerId }: ReadOptions, withCaseStart: boolean, withTags: boolean, budget: PageBudget) {
  const byId = new Map<string, T>();
  let expected: number | null = null;
  let cursor: T | null = null;
  while (true) {
    signal?.throwIfAborted();
    const columns = directoryOnly ? buildAnalyticsDirectorySelect(withTags) : buildAnalyticsSelect(withCaseStart, withTags);
    let query = client.from('student_room_assignments').select(columns, cursor ? undefined : { count: 'exact' });
    if (!includeTest) query = query.eq('is_sandbox', false);
    if (schoolId) query = query.eq('school_id', schoolId);
    if (roomId !== undefined) query = query.eq('room_id', roomId);
    if (learnerId !== undefined) query = query.eq('student_id', learnerId);
    if (cursor) query = query.or(keysetAfter(cursor));
    query = query.order('created_at', { ascending: false, nullsFirst: true }).order('id', { ascending: false }).limit(budget.limit);
    if (signal && query.abortSignal) query = query.abortSignal(signal);
    onPage?.();
    const result = await query;
    signal?.throwIfAborted();
    if (result.error) {
      // One smaller retry per load, including count retries and schema fallback.
      // Keep this cursor, all filters and the original exact-count check.
      if (!budget.retried && budget.limit > 1 && isStatementTimeout(result.error)) {
        budget.limit = Math.max(1, Math.floor(budget.limit / 4));
        budget.retried = true;
        continue;
      }
      if (withTags && isMissingAnalyticsTags(result.error)) throw new MissingClinicalTags();
      if (withCaseStart && isMissingCaseStartColumn(result.error)) throw new MissingCaseStartColumn();
      throw result.error;
    }
    if (expected === null) {
      if (typeof result.count !== 'number') throw new AnalyticsIncompleteError(0, null);
      expected = result.count;
    }
    const page = (result.data ?? []) as T[];
    // Never calculate a report from a mixed or incorrectly joined response.
    // A shared room can have another owning school. Check the assignment's school instead.
    for (const row of page) {
      if (!row.id || (schoolId && row.school_id !== schoolId) || (!includeTest && row.is_sandbox === true)
        || (roomId !== undefined && row.room_id !== roomId)
        || (learnerId !== undefined && row.student_id !== learnerId)
        || (row.school && row.school.id !== row.school_id)
        || (row.student && row.student.id !== row.student_id)
        || (row.room && row.room.id !== row.room_id)) {
        throw new Error('The records did not match this report. Refresh the selected school and try again.');
      }
    }
    let added = 0;
    for (const row of page) if (!byId.has(row.id)) { byId.set(row.id, row); added += 1; }
    // Stop only when the verified total is reached, or the server has nothing further (empty page / no progress).
    // A short page is NOT the end by itself: the server may cap pages below `pageSize`.
    if (byId.size >= expected || page.length === 0 || added === 0) break;
    cursor = page[page.length - 1];
  }
  return { rows: [...byId.values()], expected };
}

/**
 * Every authorized attempt in scope, each exactly once. Throws AnalyticsIncompleteError when the retrieved unique ids
 * still disagree with the server's exact count after one retry; never returns a partial set.
 */
async function readPages<T extends DirectoryRecord>(client: AnalyticsFetchClient, options: ReadOptions) {
  const budget = { limit: options.pageSize ?? ANALYTICS_PAGE_SIZE, retried: false };
  let caseStartAvailable = true;
  let clinicalTagsAvailable = true;
  let last: { rows: T[]; expected: number } | null = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    // Rebuild the complete set after any projection change, sharing a single timeout retry.
    for (;;) {
      try {
        last = await fetchOnce<T>(client, options, caseStartAvailable, clinicalTagsAvailable, budget);
        break;
      } catch (error) {
        if (caseStartAvailable && error instanceof MissingCaseStartColumn) caseStartAvailable = false;
        else if (clinicalTagsAvailable && error instanceof MissingClinicalTags) clinicalTagsAvailable = false;
        else throw error;
      }
    }
    if (last.rows.length === last.expected) return { rows: last.rows, caseStartAvailable, clinicalTagsAvailable, expectedCount: last.expected, attempts: attempt };
  }
  throw new AnalyticsIncompleteError(last?.rows.length ?? 0, last?.expected ?? null);
}

export function fetchAnalyticsAttempts(client: AnalyticsFetchClient, options: AnalyticsFetchOptions): Promise<AnalyticsFetchResult> {
  return readPages<RawAnalyticsRecord>(client, options);
}

// Compare only the values common to both reads. A changed label must not put
// one case or learner in the header and another in the spreadsheet.
function directoryIdentity(row: DirectoryRecord) {
  return JSON.stringify([
    row.created_at, row.is_sandbox, row.school_id, row.school?.name,
    row.student_id, row.student?.role, row.student?.full_name,
    row.room_id, row.room?.room_number, row.room?.specialty_id, row.room?.specialty_ids,
    row.room?.room_clinical_tags?.labels,
  ]);
}

// A return link may target two records out of thousands. Keep the whole authorized
// filter directory, but request large assessment payloads only for the requested
// case and learner. Both reads enforce the same school, sandbox and count checks.
export async function fetchAnalyticsReport(client: AnalyticsFetchClient, options: AnalyticsFetchOptions,
  caseId: string, learnerId: string) {
  if (caseId === 'all' && learnerId === 'all') {
    const report = await fetchAnalyticsAttempts(client, options);
    return { ...report, directory: report.rows };
  }
  const directory = await readPages<DirectoryRecord>(client, { ...options, directoryOnly: true });
  const selected = directory.rows.filter(row =>
    (caseId === 'all' || String(row.room_id) === caseId) && (learnerId === 'all' || row.student_id === learnerId));
  if (!selected.length) {
    return { directory: directory.rows, rows: [], caseStartAvailable: true, clinicalTagsAvailable: directory.clinicalTagsAvailable };
  }

  // Take filter values from authorized rows, never from a raw query string.
  const report = await readPages<RawAnalyticsRecord>(client, {
    ...options,
    roomId: caseId === 'all' ? undefined : selected[0].room_id,
    learnerId: learnerId === 'all' ? undefined : selected[0].student_id,
  });
  const expected = new Map(selected.map(row => [row.id, row]));
  if (expected.size !== report.rows.length || report.rows.some(row => {
    const prior = expected.get(row.id);
    return !prior || directoryIdentity(prior) !== directoryIdentity(row);
  })) {
    throw new Error('The selected attempts changed while loading. Refresh to verify the report.');
  }
  return { ...report, directory: directory.rows, clinicalTagsAvailable: directory.clinicalTagsAvailable && report.clinicalTagsAvailable };
}

/** Specialty ids referenced by the fetched rooms (for the follow-up specialties lookup). */
export const specialtyIdsFor = (raw: DirectoryRecord[]): string[] =>
  [...new Set(raw.flatMap((item) => [item.room?.specialty_id, ...(item.room?.specialty_ids ?? [])]).filter((id): id is string => Boolean(id)))];

export const mapAnalyticsChoice = (item: DirectoryRecord, specialtyMap: Map<string, string>) => {
  const room = item.room;
  const ids = [room?.specialty_id, ...(room?.specialty_ids ?? [])].filter((id): id is string => Boolean(id));
  const specialties = [...new Set(ids.map((id) => specialtyMap.get(id)?.trim()).filter((name): name is string => Boolean(name)))];
  return {
    id: item.id, schoolId: item.school_id, schoolName: item.school?.name ?? null, studentId: item.student_id, studentName: item.student?.full_name ?? 'Unknown learner',
    studentRole: item.student?.role ?? null, roomId: item.room_id, roomNumber: room?.room_number?.trim() || String(item.room_id),
    clinicalTags: room ? roomClinicalTags(room) : [],
    specialty: specialties.join(', ') || 'Unspecified', specialties,
  };
};

/** Only full records can contribute to totals, evidence and Excel. */
export const mapAnalyticsRecord = (item: RawAnalyticsRecord, specialtyMap: Map<string, string>, caseStartAvailable: boolean): AnalyticsRow => {
  return {
    ...mapAnalyticsChoice(item, specialtyMap),
    status: item.status, feedbackStatus: item.feedback_status, communicationScore: item.communication_score,
    mdmScore: item.mdm_score, legacyGrade: item.grade, technicalIncomplete: item.technical_incomplete,
    overallScore: item.communication_score != null && item.mdm_score != null
      ? Number(((item.communication_score + item.mdm_score) / 2).toFixed(2))
      : null,
    scoringStartAt: item.scoring_start_at, caseStartedAt: item.case_started_at ?? null, caseStartUnavailable: !caseStartAvailable, safetyResult: item.safety_result, createdAt: item.created_at, completedAt: item.completed_at, feedbackGeneratedAt: item.feedback_generated_at,
    caseDifficulty: item.case_difficulty, communicationBreakdown: item.communication_breakdown, mdmBreakdown: item.mdm_breakdown,
    nurseFeedback: item.nurse_feedback,
    feedbackDebrief: item.feedback_debrief,
  };
};
