import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, ExternalLink, FileText, Loader2, RefreshCw } from 'lucide-react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import AdminLayout from '../components/admin/AdminLayout';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import { useAuthStore } from '../stores/authStore';
import { hasAdminAccess, isSuperAdmin } from '../lib/roles';
import { supabase } from '../lib/supabase';
import { buildAnalyticsSelect, CASE_START_UNAVAILABLE_NOTICE, describeAnalyticsLoadError, isMissingCaseStartColumn } from '../lib/analyticsQuery';
import { normalizeThemeMinimum, THEME_MINIMUM_OPTIONS, buildLearnerOverview, safetyFlagFor, computeDashboardMetrics, computeGroupedAnalytics, extractRecurringBehaviorThemes, extractRubricComponentThemes, isAssessed, type AnalyticsRow } from '../lib/analyticsMetrics';
import { ANALYTICS_PATH, ANALYTICS_STATUSES, buildAttemptReviewPath, DEFAULT_ANALYTICS_SCOPE, describeAnalyticsScope, effectiveFromDate, filterAnalyticsRows, formatScopeDescription, parseAnalyticsScope, serializeAnalyticsScope, TIME_SCOPE_LABELS, TIME_SCOPES, type AnalyticsScope, type AttemptReviewPanel } from '../lib/analyticsScope';

import { downloadAnalyticsWorkbook } from '../lib/analyticsExport';
import { CaseTiming, DomainPerformance, LearnerSummary, PagedRows, RecurringBehaviorThemesPanel, RubricComponentThemes, SafetyReview } from '../components/admin/AnalyticsPanels';

type RawAnalyticsRecord = {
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

const pct = (value: number | null) => value == null ? '—' : `${value}%`;

/** Loading, failed, and loaded are distinct: nothing renders as 0/empty until a load has succeeded. */
type LoadState = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready' };

export default function AdminAnalytics() {
  const { user, profile, activeSchoolId, setActiveSchoolId } = useAuthStore();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [rows, setRows] = useState<AnalyticsRow[]>([]);
  const [load, setLoad] = useState<LoadState>({ status: 'loading' });
  const [reloadKey, setReloadKey] = useState(0);
  const [caseStartUnavailable, setCaseStartUnavailable] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const superAdmin = isSuperAdmin(profile);
  // A school in the URL (refresh, or back from evidence) wins once on arrival for Super Admins; afterwards the URL
  // follows the school selector. School admins are always pinned to their own school; the param is ignored.
  const [initialUrlSchool] = useState(() => (superAdmin ? searchParams.get('school') : null));
  const [urlSchoolApplied, setUrlSchoolApplied] = useState(() => !initialUrlSchool || initialUrlSchool === activeSchoolId);
  useEffect(() => {
    if (urlSchoolApplied) return;
    if (initialUrlSchool) setActiveSchoolId(initialUrlSchool);
    setUrlSchoolApplied(true);
  }, [initialUrlSchool, setActiveSchoolId, urlSchoolApplied]);
  const scopedSchoolId = superAdmin ? (!urlSchoolApplied && initialUrlSchool ? initialUrlSchool : activeSchoolId) : profile?.school_id ?? null;

  const scope = useMemo(() => parseAnalyticsScope(searchParams), [searchParams]);
  const urlSchoolParam = superAdmin ? scopedSchoolId : null;
  const updateScope = (patch: Partial<AnalyticsScope>) => setSearchParams(serializeAnalyticsScope({ ...scope, ...patch }, urlSchoolParam), { replace: true });
  useEffect(() => {
    if ((searchParams.get('school') ?? null) === (urlSchoolParam ?? null)) return;
    setSearchParams(serializeAnalyticsScope(scope, urlSchoolParam), { replace: true });
  }, [scope, searchParams, setSearchParams, urlSchoolParam]);

  useEffect(() => {
    if (!user || !hasAdminAccess(profile)) {
      navigate('/dashboard');
      return;
    }
    let cancelled = false;
    setRows([]);
    setLoad({ status: 'loading' });
    const includeTest = scope.includeTest;
    const run = async () => {
      try {
        const pageSize = 1000;
        let from = 0;
        const raw: RawAnalyticsRecord[] = [];
        let caseStartAvailable = true;
        while (true) {
        const buildQuery = (withCaseStart: boolean) => {
          let query = supabase.from('student_room_assignments').select(buildAnalyticsSelect(withCaseStart)).order('created_at', { ascending: false }).range(from, from + pageSize - 1);
          if (!includeTest) query = query.eq('is_sandbox', false);
          if (scopedSchoolId) query = query.eq('school_id', scopedSchoolId);
          return query;
        };
        let result = await buildQuery(caseStartAvailable);
        // Pre-migration database: case_started_at does not exist yet. Drop only that column, keep every other analytic,
        // and mark timing unavailable with a reason. Any other error still fails the load with its real message.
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
        const specialtyIds = [...new Set(raw.flatMap((item) => [item.room?.specialty_id, ...(item.room?.specialty_ids ?? [])]).filter((id): id is string => Boolean(id)))];
        const specialtyMap = new Map<string, string>();
        if (specialtyIds.length) {
          const { data: specialties, error: specialtyError } = await supabase.from('specialties').select('id,name').in('id', specialtyIds);
          if (specialtyError) throw specialtyError;
          (specialties ?? []).forEach((item) => specialtyMap.set(item.id, item.name));
        }
        const mapped: AnalyticsRow[] = raw.map((item) => {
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
        });
        if (!cancelled) { setRows(mapped); setCaseStartUnavailable(!caseStartAvailable); setLoad({ status: 'ready' }); }
      } catch (err) {
        if (!cancelled) setLoad({ status: 'error', message: describeAnalyticsLoadError(err) });
      }
    };
    run();
    return () => { cancelled = true; };
  }, [user, profile, navigate, scopedSchoolId, scope.includeTest, reloadKey]);

  const ready = load.status === 'ready';
  const specialties = useMemo(() => [...new Set(rows.map((row) => row.specialty))].sort(), [rows]);
  const learners = useMemo(() => [...new Map(rows.map((row) => [row.studentId, { id: row.studentId ?? '', name: row.studentName }])).values()].filter((row) => row.id), [rows]);
  const cases = useMemo(() => [...new Map(rows.map((row) => [row.roomId, { id: row.roomId, name: row.roomNumber }])).values()], [rows]);

  const filteredRows = useMemo(() => filterAnalyticsRows(rows, scope), [rows, scope]);
  const selectedLearner = scope.learnerId === 'all' ? null : learners.find((item) => item.id === scope.learnerId) ?? null;
  const selectedCase = scope.caseId === 'all' ? null : cases.find((item) => String(item.id) === scope.caseId) ?? null;
  const schoolName = !scopedSchoolId ? (superAdmin ? 'All schools' : 'Your school')
    : rows.find((row) => row.schoolId === scopedSchoolId)?.schoolName ?? (ready ? 'Selected school' : 'Loading…');
  const scopeParts = describeAnalyticsScope(scope, {
    schoolName,
    caseLabel: selectedCase?.name ?? (ready ? null : 'Loading…'),
    learnerName: selectedLearner?.name ?? (ready ? null : 'Loading…'),
  });
  const scopeDescription = formatScopeDescription(scopeParts);
  const filtersActive = serializeAnalyticsScope({ ...scope, includeTest: false, minTheme: 3 }).toString() !== '';

  const eligibleLearners = useMemo(() => new Set(filteredRows.map((row) => row.studentId).filter(Boolean)).size, [filteredRows]);
  const metrics = useMemo(() => computeDashboardMetrics(filteredRows, eligibleLearners), [filteredRows, eligibleLearners]);
  const reviewQueue = filteredRows.filter((row) => row.status === 'completed' && row.feedbackStatus !== 'completed').slice(0, 12);
  const safetyFlagCount = filteredRows.filter((row) => row.status === 'completed' && safetyFlagFor(row)).length;
  const maxTrend = Math.max(1, ...metrics.trend.map((point) => point.attempts));

  // Themes follow ONE scope: the screen filters. With a learner selected the themes are that learner's (no threshold);
  // otherwise they are the filtered cohort's, subject to the distinct-learner minimum.
  const themeScope: 'cohort' | 'learner' = scope.learnerId === 'all' ? 'cohort' : 'learner';
  const themeMinimum = themeScope === 'cohort' ? scope.minTheme : 1;
  const assessedThemeRows = useMemo(() => filteredRows.filter(isAssessed), [filteredRows]);
  const themeLearners = new Set(assessedThemeRows.map((row) => row.studentId).filter(Boolean)).size;
  const rubricThemes = useMemo(() => extractRubricComponentThemes(assessedThemeRows, themeMinimum), [assessedThemeRows, themeMinimum]);
  const behaviorThemes = useMemo(() => extractRecurringBehaviorThemes(assessedThemeRows, themeMinimum), [assessedThemeRows, themeMinimum]);

  const learnerOverview = useMemo(() => scope.learnerId === 'all' ? null : buildLearnerOverview(filteredRows), [filteredRows, scope.learnerId]);
  const learnerName = selectedLearner?.name ?? 'Selected learner';

  // Evidence opens the authorized admin review flow for the exact attempt; returnTo carries this exact scope back.
  const returnPath = `${ANALYTICS_PATH}${searchParams.toString() ? `?${searchParams.toString()}` : ''}`;
  const openAttempt = (attemptId: string, panel: AttemptReviewPanel = 'evidence') => navigate(buildAttemptReviewPath(attemptId, panel, returnPath));

  const jumpTo = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    if (target instanceof HTMLDetailsElement) target.open = true;
    target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    target.focus?.({ preventScroll: true });
  };

  const exportBlockedReason = load.status === 'loading' ? 'Excel is available once this scope has finished loading.'
    : load.status === 'error' ? 'Excel is unavailable because analytics for this scope failed to load.'
      : !filteredRows.length ? 'No attempts match the current scope, so there is nothing to export.' : null;
  const exportExcel = async () => {
    if (exportBlockedReason || exporting) return;
    setExporting(true); setExportError(null);
    try {
      await downloadAnalyticsWorkbook(filteredRows, scopeDescription);
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : 'Excel export failed. Please try again.');
    } finally { setExporting(false); }
  };

  if (!user || !hasAdminAccess(profile)) return null;

  const label = 'text-xs font-semibold uppercase tracking-wide text-slate-500';
  const control = 'mt-1 block rounded-md border border-slate-200 px-3 py-2 text-sm';
  return <AdminLayout>
    <div className="space-y-6 px-6 py-6">
      <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><p className="text-xs font-semibold uppercase tracking-wide text-blue-600">Educator workspace</p><h1 className="mt-2 text-2xl font-semibold text-slate-900">Analytics & review</h1><p className="mt-2 max-w-3xl text-sm text-slate-600">Observed simulation performance and feedback coverage—not a certification or validated measure of clinical competence.</p></div>
          <div className="flex flex-col items-end gap-1">
            <div className="flex gap-2"><button type="button" onClick={() => setReloadKey((key) => key + 1)} disabled={load.status === 'loading'} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-sm disabled:opacity-50"><RefreshCw className="h-4 w-4" />Refresh</button><button type="button" onClick={exportExcel} disabled={Boolean(exportBlockedReason) || exporting} aria-describedby="analytics-export-note" className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50"><Download className="h-4 w-4" />{exporting ? 'Preparing Excel…' : 'Download Excel'}</button></div>
            <p id="analytics-export-note" className="max-w-xs text-right text-xs text-slate-500">{exportBlockedReason ?? `Exports the ${filteredRows.length} attempt${filteredRows.length === 1 ? '' : 's'} in the scope shown below: same filters, timing, and scores as this page.`}</p>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-end gap-4"><SchoolScopeSelector className="min-w-48" />
          <label className={label}>Specialty<select value={scope.specialty} onChange={(e) => updateScope({ specialty: e.target.value })} className={control}><option value="all">All specialties</option>{specialties.map((item) => <option key={item} value={item}>{item}</option>)}{scope.specialty !== 'all' && !specialties.includes(scope.specialty) && <option value={scope.specialty}>{scope.specialty}</option>}</select></label>
          <label className={label}>Case<select value={scope.caseId} onChange={(e) => updateScope({ caseId: e.target.value })} className={control}><option value="all">All cases</option>{cases.map((item) => <option key={item.id} value={String(item.id)}>Room {item.name}</option>)}{scope.caseId !== 'all' && !selectedCase && <option value={scope.caseId}>{ready ? 'Case not in this scope' : 'Loading…'}</option>}</select></label>
          <label className={label}>Status<select value={scope.status} onChange={(e) => updateScope({ status: e.target.value })} className={control}><option value="all">All statuses</option>{ANALYTICS_STATUSES.map((item) => <option key={item} value={item}>{item.replace('_', ' ')}</option>)}</select></label>
          <label className={label}>Learner<select value={scope.learnerId} onChange={(e) => updateScope({ learnerId: e.target.value })} className={`${control} max-w-52`}><option value="all">All learners</option>{learners.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}{scope.learnerId !== 'all' && !selectedLearner && <option value={scope.learnerId}>{ready ? 'Learner not in this scope' : 'Loading…'}</option>}</select></label>
          <label className="flex items-center gap-2 pb-2 text-sm text-slate-600"><input type="checkbox" checked={scope.includeTest} onChange={(e) => updateScope({ includeTest: e.target.checked })} />Include test/sandbox data</label></div>
        <div className="mt-4 flex flex-wrap items-end gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3"><span className="mr-2 self-center text-xs font-semibold uppercase tracking-wide text-slate-500">Dates</span>{TIME_SCOPES.map((value) => <button key={value} type="button" aria-pressed={scope.time === value} onClick={() => updateScope({ time: value })} className={`rounded-md px-3 py-2 text-sm ${scope.time === value ? 'bg-blue-600 text-white' : 'border border-slate-200 bg-white text-slate-700'}`}>{TIME_SCOPE_LABELS[value]}</button>)}
          {scope.time === 'custom' && <><label className={label}>From<input type="date" value={scope.from} onChange={(e) => updateScope({ from: e.target.value })} className={control} /></label><label className={label}>To<input type="date" value={scope.to} onChange={(e) => updateScope({ to: e.target.value })} className={control} /></label></>}
          <span className="ml-auto self-center text-xs text-slate-600">{scope.time === 'all' ? 'All historical activity' : scope.time === 'custom' ? `${scope.from || 'earliest'} to ${scope.to || 'today'}` : `Since ${effectiveFromDate(scope)}`}</span></div>
        <section aria-label="Current analytics scope" className="mt-4 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-xs font-semibold uppercase tracking-wide text-blue-800">Showing</h2>{filtersActive && <button type="button" onClick={() => setSearchParams(serializeAnalyticsScope({ ...DEFAULT_ANALYTICS_SCOPE, includeTest: scope.includeTest, minTheme: scope.minTheme }, urlSchoolParam), { replace: true })} className="text-xs text-blue-700 hover:underline">Clear case, learner, and date filters</button>}</div>
          <dl className="mt-1 flex flex-wrap gap-x-5 gap-y-1">{scopeParts.map(([key, value]) => <div key={key}><dt className="inline text-slate-500">{key}: </dt><dd className="inline font-medium text-slate-900">{value}</dd></div>)}</dl>
          <p className="mt-1 text-xs text-slate-600">{load.status === 'loading' ? 'Loading this scope…' : load.status === 'error' ? 'This scope failed to load.' : `${filteredRows.length} attempt${filteredRows.length === 1 ? '' : 's'} in scope. Every metric, review list, theme, and the Excel download use this scope. The scope is saved in the page address, so refresh and Back keep it.`}</p>
        </section>
        <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900">{scope.includeTest ? 'Test/sandbox data included by explicit choice.' : 'Test/sandbox data excluded from aggregates by default.'} Cancelled assignments are excluded from completion and performance metrics; missing scores are not zero.</div>
      </section>

      {exportError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{exportError}</p>}
      <div className="flex justify-end print:hidden"><button type="button" onClick={() => window.print()} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700">Print current view</button></div>
      {load.status === 'loading' ? <div role="status" className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-slate-600"><Loader2 className="mx-auto h-6 w-6 animate-spin" /><p className="mt-2">Loading authorized analytics…</p></div>
        : load.status === 'error' ? <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800"><p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{load.message}</p><p className="mt-2 text-xs">No numbers are shown because none could be read; this is not an empty result.</p><button type="button" onClick={() => setReloadKey((key) => key + 1)} className="mt-3 inline-flex items-center gap-2 rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-800"><RefreshCw className="h-4 w-4" />Retry</button></div>
        : !filteredRows.length ? <EmptyState noData={!rows.length} /> : <>
        {caseStartUnavailable && <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{CASE_START_UNAVAILABLE_NOTICE}</div>}
        <nav aria-label="Review shortcuts" className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-200 bg-white p-3 text-sm"><span className="mr-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Review</span>
          {[['analytics-safety-review', `Safety flags (${safetyFlagCount})`], ['analytics-feedback-review', `Feedback needing review (${reviewQueue.length}${reviewQueue.length === 12 ? '+' : ''})`], ['analytics-learner-attempts', `Learner attempts and evidence (${filteredRows.length})`]].map(([target, text]) => <button key={target} type="button" onClick={() => jumpTo(target)} className="rounded-md border border-slate-200 px-3 py-1.5 text-slate-700 hover:bg-slate-50">{text}</button>)}</nav>
        <section className="grid gap-4 md:grid-cols-2">{[
          ['Completed / assigned', `${metrics.completedAssignments} / ${metrics.eligibleAssignments}`, `${pct(metrics.completionRate)} completed · ${metrics.participatingLearners} of ${metrics.eligibleLearners} learners participating`],
          ['Completed with feedback', `${metrics.assessedAssignments} / ${metrics.completedAssignments}`, `${pct(metrics.assessmentCoverageRate)} of completed attempts have saved feedback`],
        ].map(([label, value, detail]) => <div key={String(label)} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><p className="text-sm text-slate-500">{label}</p><p className="mt-2 text-2xl font-semibold text-slate-900">{value}</p><p className="mt-1 text-xs text-slate-500">{detail}</p></div>)}</section>
        <SafetyReview rows={filteredRows} onOpen={(id) => openAttempt(id, 'evidence')} />
        <section id="analytics-feedback-review" tabIndex={-1} className="scroll-mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">Feedback processing review ({reviewQueue.length}{reviewQueue.length === 12 ? '+' : ''})</h2><p className="mt-1 text-xs text-slate-500">Completed attempts in this scope whose saved feedback is not complete. Opens the admin feedback review for that exact attempt.</p><div className="mt-3 space-y-2">{reviewQueue.length ? reviewQueue.map((row) => <button key={row.id} type="button" onClick={() => openAttempt(row.id, 'feedback')} className="block w-full rounded border p-3 text-left text-sm text-blue-700">{row.studentName} · Room {row.roomNumber} · Feedback {row.feedbackStatus ?? 'missing'}</button>) : <p className="text-sm text-slate-600">No completed attempts currently need feedback review.</p>}</div></section>
        <DomainPerformance metrics={metrics} />
        <Panel title="Selected learner summary" subtitle="Strengths and next practice goals taken from this learner's saved evaluations, with links to the source case and evaluation.">{learnerOverview ? <LearnerSummary overview={learnerOverview} learnerName={learnerName} onOpen={openAttempt} /> : <p className="text-sm text-slate-600">Choose a learner in the filters to see their summary.</p>}</Panel>
        <Panel title="Completion time by case" subtitle="Complete − Start, pauses included. Valid n counts attempts with both timestamps; completed n counts all completed attempts."><CaseTiming metrics={metrics} /></Panel>
        <details className="rounded-2xl border border-slate-200 bg-white p-5"><summary className="cursor-pointer font-semibold text-slate-900">Recurring themes and component evidence</summary>
          <p className="mt-3 rounded bg-slate-50 p-2 text-xs text-slate-700" aria-label="Theme scope">{themeScope === 'cohort'
            ? <><strong>Cohort themes</strong> for the scope shown above: {assessedThemeRows.length} assessed attempt{assessedThemeRows.length === 1 ? '' : 's'} from {themeLearners} learner{themeLearners === 1 ? '' : 's'}. Choose a learner in the filters to see that learner's themes instead.</>
            : <><strong>Selected learner themes</strong> for {learnerName}: {assessedThemeRows.length} assessed attempt{assessedThemeRows.length === 1 ? '' : 's'} in the scope shown above. Individual learner summaries have no threshold. Set Learner to “All learners” to see cohort themes.</>}</p>
          {themeScope === 'cohort' && <label className="mt-3 flex items-center gap-2 text-xs text-slate-600">Recurring-theme threshold (distinct known learners)<select aria-label="Minimum learners per theme" value={scope.minTheme} onChange={(event) => updateScope({ minTheme: normalizeThemeMinimum(event.target.value) })} className="rounded border px-2 py-1">{THEME_MINIMUM_OPTIONS.map((option) => <option key={option} value={option}>{option} distinct learners</option>)}</select></label>}
          <RecurringBehaviorThemesPanel themes={behaviorThemes} />
          <h3 className="mt-4 text-sm font-semibold text-slate-900">Component evidence</h3>
          <RubricComponentThemes themes={rubricThemes} scope={themeScope} minimumLearners={themeMinimum} onOpen={(id) => openAttempt(id, 'evidence')} />
        </details>
        <details className="rounded-2xl border border-slate-200 bg-white p-5"><summary className="cursor-pointer font-semibold text-slate-900">Activity trends and cohort comparison</summary><div className="mt-4 space-y-5"><Panel title="Attempts over time" subtitle="Assignment activity, not time-on-task."><PagedRows rows={metrics.trend} label="activity dates">{(dates) => <div className="space-y-3">{dates.map((point) => <div key={point.label} className="grid grid-cols-[7rem_1fr_8rem] items-center gap-3 text-sm"><span>{point.label}</span><div className="h-5 rounded bg-slate-100"><div className="h-5 rounded bg-blue-500" style={{ width: `${(point.attempts / maxTrend) * 100}%` }} /></div><span className="text-right text-xs text-slate-600">{point.completed}/{point.attempts} complete</span></div>)}</div>}</PagedRows></Panel>
        <GroupedTable rows={filteredRows} groupBy="specialty" />
        {superAdmin && <GroupedTable rows={filteredRows} groupBy="school" />}</div></details>
        <details id="analytics-learner-attempts" className="scroll-mt-4 rounded-2xl border border-slate-200 bg-white p-5"><summary className="cursor-pointer font-semibold text-slate-900">Learner attempts and evidence links ({filteredRows.length})</summary><div className="mt-3"><p className="mb-4 text-xs text-slate-500">These are the same attempts the Download Excel button exports.</p><PagedRows rows={filteredRows} label="learner attempts" pageSize={25}>{(page) => <LearnerTable rows={page} onOpen={openAttempt} />}</PagedRows></div></details>
      </>}
    </div>
  </AdminLayout>;
}

function Panel({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) { return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">{title}</h2><p className="mt-1 text-xs text-slate-500">{subtitle}</p><div className="mt-4">{children}</div></section>; }
function EmptyState({ noData }: { noData: boolean }) { return <div role="status" className="rounded-2xl border border-slate-200 bg-white p-12 text-center"><FileText className="mx-auto h-8 w-8 text-slate-400" /><h2 className="mt-3 font-semibold text-slate-900">{noData ? 'No authorized attempts in this school scope yet' : 'No authorized attempts match these filters'}</h2><p className="mt-1 text-sm text-slate-600">{noData ? 'Analytics loaded successfully and returned no attempts. Choose another school or include test/sandbox data.' : 'Analytics loaded successfully. Try widening the date, case, or learner filters.'} Missing data is shown as unavailable, not as zero.</p></div>; }
function LearnerTable({ rows, onOpen }: { rows: AnalyticsRow[]; onOpen: (attemptId: string, panel?: AttemptReviewPanel) => void }) { return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">Learner attempts and evidence links</h2><p className="mt-1 text-xs text-slate-500">Opens the admin review for that exact attempt: event evidence (transcript, EMR activity, notes) and saved feedback.</p><div className="mt-4 overflow-x-auto"><table className="w-full min-w-[760px] text-left text-sm"><thead><tr className="border-b text-xs uppercase text-slate-500"><th className="py-2">Learner</th><th>Case</th><th>Status</th><th>Feedback</th><th>Domains</th><th>Source</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id} className="border-b last:border-0"><td className="py-3 font-medium">{row.studentName}</td><td>Room {row.roomNumber}<span className="block text-xs text-slate-500">{row.specialty}</span></td><td>{row.status ?? 'unknown'}</td><td>{row.feedbackStatus ?? 'missing'}</td><td>{row.communicationScore ?? '—'} / {row.mdmScore ?? '—'}</td><td><button type="button" onClick={() => onOpen(row.id, 'evidence')} className="inline-flex items-center gap-1 text-blue-700 hover:underline"><ExternalLink className="h-3 w-3" />Open evidence</button></td></tr>)}</tbody></table></div></section>; }
function GroupedTable({ rows, groupBy }: { rows: AnalyticsRow[]; groupBy: 'school' | 'specialty' }) {
  const groups = [...computeGroupedAnalytics(rows, groupBy).entries()];
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">{groupBy === 'school' ? 'School participation' : 'Specialty / cohort comparison'}</h2><p className="mt-1 text-xs text-slate-500">{groupBy === 'school' ? 'School IDs are shown only when the Super Admin explicitly selects All schools.' : 'Specialty is the available cohort dimension today; cohort, rotation, and training-stage fields are not stored. Scores are shown with coverage, not as a leaderboard.'}</p><div className="mt-4 overflow-x-auto"><table className="w-full min-w-[680px] text-left text-sm"><thead><tr className="border-b text-xs uppercase text-slate-500"><th className="py-2">Group</th><th>Attempts</th><th>Completed</th><th>Assessed</th><th>Communication</th><th>Clinical Reasoning</th></tr></thead><tbody>{groups.map(([name, value]) => <tr key={name} className="border-b last:border-0"><td className="py-3 font-medium">{name}</td><td>{value.attempts}</td><td>{value.completed} / {value.attempts}</td><td>{value.assessed} / {value.completed}</td><td>{value.communication.length ? `${(value.communication.reduce((a, b) => a + b, 0) / value.communication.length).toFixed(2)} / 5 (${value.communication.length})` : '—'}</td><td>{value.mdm.length ? `${(value.mdm.reduce((a, b) => a + b, 0) / value.mdm.length).toFixed(2)} / 5 (${value.mdm.length})` : '—'}</td></tr>)}</tbody></table></div></section>;
}
