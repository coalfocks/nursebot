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
import { buildAnalyticsSelect, isMissingCaseStartColumn } from './analyticsQuery';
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
  room: { id: number; room_number: string | null; specialty_id: string | null; specialty_ids: string[] | null } | null;
};

export type AnalyticsQueryResult = { data: unknown[] | null; error: unknown; count?: number | null };
/** The subset of the PostgREST query builder this module uses (satisfied by supabase-js and postgrest-js). */
export interface AnalyticsQuery extends PromiseLike<AnalyticsQueryResult> {
  order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): AnalyticsQuery;
  eq(column: string, value: unknown): AnalyticsQuery;
  or(filters: string): AnalyticsQuery;
  limit(count: number): AnalyticsQuery;
  range(from: number, to: number): AnalyticsQuery;
}
export type AnalyticsFetchClient = {
  from(table: 'student_room_assignments'): { select(columns: string, options?: { count?: 'exact' }): AnalyticsQuery };
};

export type AnalyticsFetchOptions = { schoolId: string | null; includeTest: boolean; pageSize?: number };
export type AnalyticsFetchResult = { rows: RawAnalyticsRecord[]; caseStartAvailable: boolean; expectedCount: number; attempts: number };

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

async function fetchOnce(client: AnalyticsFetchClient, { schoolId, includeTest, pageSize = ANALYTICS_PAGE_SIZE }: AnalyticsFetchOptions, withCaseStart: boolean) {
  const byId = new Map<string, RawAnalyticsRecord>();
  let expected: number | null = null;
  let cursor: RawAnalyticsRecord | null = null;
  while (true) {
    let query = client.from('student_room_assignments').select(buildAnalyticsSelect(withCaseStart), cursor ? undefined : { count: 'exact' });
    if (!includeTest) query = query.eq('is_sandbox', false);
    if (schoolId) query = query.eq('school_id', schoolId);
    if (cursor) query = query.or(keysetAfter(cursor));
    query = query.order('created_at', { ascending: false, nullsFirst: true }).order('id', { ascending: false }).limit(pageSize);
    const result = await query;
    if (result.error) {
      if (withCaseStart && isMissingCaseStartColumn(result.error)) throw new MissingCaseStartColumn();
      throw result.error;
    }
    if (expected === null) {
      if (typeof result.count !== 'number') throw new AnalyticsIncompleteError(0, null);
      expected = result.count;
    }
    const page = (result.data ?? []) as RawAnalyticsRecord[];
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
export async function fetchAnalyticsAttempts(client: AnalyticsFetchClient, options: AnalyticsFetchOptions): Promise<AnalyticsFetchResult> {
  let caseStartAvailable = true;
  let last: { rows: RawAnalyticsRecord[]; expected: number } | null = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      last = await fetchOnce(client, options, caseStartAvailable);
    } catch (error) {
      if (!(error instanceof MissingCaseStartColumn)) throw error;
      // Pre-migration database: drop only case_started_at, keep every other analytic, and mark timing unavailable.
      caseStartAvailable = false;
      last = await fetchOnce(client, options, false);
    }
    if (last.rows.length === last.expected) return { rows: last.rows, caseStartAvailable, expectedCount: last.expected, attempts: attempt };
  }
  throw new AnalyticsIncompleteError(last?.rows.length ?? 0, last?.expected ?? null);
}

/** Specialty ids referenced by the fetched rooms (for the follow-up specialties lookup). */
export const specialtyIdsFor = (raw: RawAnalyticsRecord[]): string[] =>
  [...new Set(raw.flatMap((item) => [item.room?.specialty_id, ...(item.room?.specialty_ids ?? [])]).filter((id): id is string => Boolean(id)))];

/** One fetched record as the dashboard/export row. Unchanged from the page's previous inline mapping. */
export const mapAnalyticsRecord = (item: RawAnalyticsRecord, specialtyMap: Map<string, string>, caseStartAvailable: boolean): AnalyticsRow => {
  const room = item.room;
  const ids = [room?.specialty_id, ...(room?.specialty_ids ?? [])].filter((id): id is string => Boolean(id));
  return {
    id: item.id, schoolId: item.school_id, schoolName: item.school?.name ?? null, studentId: item.student_id, studentName: item.student?.full_name ?? 'Unknown learner',
    studentRole: item.student?.role ?? null, roomId: item.room_id, roomNumber: room?.room_number ?? String(item.room_id),
    specialty: ids.map((id: string) => specialtyMap.get(id)).filter(Boolean).join(', ') || 'Unspecified',
    status: item.status, feedbackStatus: item.feedback_status, communicationScore: item.communication_score,
    mdmScore: item.mdm_score,
    overallScore: item.communication_score != null && item.mdm_score != null
      ? Number(((item.communication_score + item.mdm_score) / 2).toFixed(2))
      : null,
    scoringStartAt: item.scoring_start_at, caseStartedAt: item.case_started_at ?? null, caseStartUnavailable: !caseStartAvailable, safetyResult: item.safety_result, createdAt: item.created_at, completedAt: item.completed_at, feedbackGeneratedAt: item.feedback_generated_at,
    caseDifficulty: item.case_difficulty, communicationBreakdown: item.communication_breakdown, mdmBreakdown: item.mdm_breakdown,
    nurseFeedback: item.nurse_feedback,
    feedbackDebrief: item.feedback_debrief,
  };
};
