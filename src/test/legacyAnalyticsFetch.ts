// TEST-ONLY reference copy of the pre-fix Admin Analytics fetch loop (src/pages/AdminAnalytics.tsx at 197091c).
// Kept verbatim in behavior so tests and scripts/analytics-fetch-completeness.mjs can compare old vs new retrieval.
// Do not import from app code.
import { buildAnalyticsSelect, isMissingCaseStartColumn } from '../lib/analyticsQuery';
import type { AnalyticsFetchClient, RawAnalyticsRecord } from '../lib/analyticsFetch';

export async function legacyFetchAnalyticsAttempts(
  client: AnalyticsFetchClient,
  { schoolId, includeTest, pageSize = 1000 }: { schoolId: string | null; includeTest: boolean; pageSize?: number },
): Promise<{ rows: RawAnalyticsRecord[]; caseStartAvailable: boolean }> {
  let from = 0;
  const raw: RawAnalyticsRecord[] = [];
  let caseStartAvailable = true;
  while (true) {
    const buildQuery = (withCaseStart: boolean) => {
      let query = client.from('student_room_assignments').select(buildAnalyticsSelect(withCaseStart)).order('created_at', { ascending: false }).range(from, from + pageSize - 1);
      if (!includeTest) query = query.eq('is_sandbox', false);
      if (schoolId) query = query.eq('school_id', schoolId);
      return query;
    };
    let result = await buildQuery(caseStartAvailable);
    if (result.error && caseStartAvailable && isMissingCaseStartColumn(result.error)) {
      caseStartAvailable = false;
      from = 0;
      raw.length = 0;
      result = await buildQuery(false);
    }
    const { data, error: queryError } = result;
    if (queryError) throw queryError;
    const page = (data ?? []) as unknown as RawAnalyticsRecord[];
    raw.push(...page);
    if (page.length < pageSize) break;
    from += pageSize;
  }
  return { rows: raw, caseStartAvailable };
}
