import { assignedLearnerCount, isClassroomAttempt } from '../lib/classroomAttempts';
import './AnalyticsAttempts.css';
import { clinicalTagKey } from '../lib/clinicalRoomTags';
import { hasStatusMismatch, mismatchNote, outcomeKeys, reviewCounts, reviewKeys, reviewLabels, type ReviewFocus } from '../lib/analyticsReview';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, ExternalLink, FileText, Loader2, RefreshCw } from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import AdminLayout from '../components/admin/AdminLayout';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import { useAuthStore } from '../stores/authStore';
import { hasAdminAccess, isSuperAdmin } from '../lib/roles';
import { supabase } from '../lib/supabase';
import { CASE_START_UNAVAILABLE_NOTICE, describeAnalyticsLoadError } from '../lib/analyticsQuery';
import { fetchAnalyticsReport, mapAnalyticsChoice, mapAnalyticsRecord, specialtyIdsFor, type AnalyticsFetchClient } from '../lib/analyticsFetch';
import { completionMinutesFor, formatCompletionDuration, unscoredFeedbackReason, analyticsSpecialtyNames, normalizeThemeMinimum, THEME_MINIMUM_OPTIONS, buildLearnerOverview, safetyFlagFor, computeDashboardMetrics, computeGroupedAnalytics, extractRecurringBehaviorThemes, extractRubricComponentThemes, isAssessed, isEvaluated, type AnalyticsRow } from '../lib/analyticsMetrics';
import { ANALYTICS_PATH, ANALYTICS_STATUSES, buildAttemptReviewPath, DEFAULT_ANALYTICS_SCOPE, describeAnalyticsScope, effectiveFromDate, effectiveToDate, filterAnalyticsRows, formatScopeDescription, matchesAnalyticsSpecialty, parseAnalyticsScope, serializeAnalyticsScope, TIME_SCOPE_LABELS, TIME_SCOPES, type AnalyticsScope, type AttemptReviewPanel } from '../lib/analyticsScope';

import { downloadAnalyticsWorkbook } from '../lib/analyticsExport';
import { ActivityTrend, CaseTiming, DomainPerformance, LearnerSummary, PagedRows, RecurringBehaviorThemesPanel, RubricComponentThemes, SafetyReview } from '../components/admin/AnalyticsPanels';

const pct = (value: number | null) => value == null ? '—' : `${value}%`;

/** Loading, failed, and loaded are distinct: nothing renders as 0/empty until a load has succeeded. */
type LoadState = { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; rows: AnalyticsRow[]; directory?: ReturnType<typeof mapAnalyticsChoice>[]; caseStartUnavailable: boolean; tagsUnavailable: boolean; missingSpecialties: boolean };
const EMPTY_ANALYTICS_ROWS: AnalyticsRow[] = [];

export default function AdminAnalytics() {
  const { user, profile, activeSchoolId, setActiveSchoolId } = useAuthStore();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [snapshot, setSnapshot] = useState<{ key: string; load: LoadState }>({ key: '', load: { status: 'loading' } });
  const [reloadKey, setReloadKey] = useState(0);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const userId = user?.id;
  const adminAccess = hasAdminAccess(profile) && !!userId && profile?.id === userId;
  const schoolMissing = adminAccess && !isSuperAdmin(profile) && !profile?.school_id?.trim();
  const superAdmin = adminAccess && isSuperAdmin(profile);
  // A school in the URL (refresh, or back from evidence) wins once on arrival for Super Admins; afterwards the URL
  // follows the school selector. School admins are always pinned to their own school; the param is ignored.
  const [initialUrlSchool] = useState(() => (superAdmin ? searchParams.get('school') : null));
  const initialSchoolId = initialUrlSchool === 'all' ? null : initialUrlSchool;
  const [urlSchoolApplied, setUrlSchoolApplied] = useState(() => initialUrlSchool === null || initialSchoolId === activeSchoolId);
  useEffect(() => {
    if (!superAdmin || urlSchoolApplied) return;
    setActiveSchoolId(initialSchoolId);
    setUrlSchoolApplied(true);
  }, [initialSchoolId, setActiveSchoolId, superAdmin, urlSchoolApplied]);
  const scopedSchoolId = superAdmin ? (!urlSchoolApplied ? initialSchoolId : activeSchoolId) : profile?.school_id ?? null;

  const scope = useMemo(() => parseAnalyticsScope(searchParams), [searchParams]);
  const urlSchoolParam = superAdmin ? scopedSchoolId ?? 'all' : null;
  const baseKey = JSON.stringify([userId, profile?.role, scopedSchoolId, scope.includeTest, reloadKey]);
  // Once a full report is loaded, narrowing filters remains instantaneous.
  const fullReport = snapshot.key === baseKey && snapshot.load.status === 'ready';
  const caseFilter = fullReport ? 'all' : scope.caseId;
  const learnerFilter = fullReport ? 'all' : scope.learnerId;
  const loadKey = caseFilter === 'all' && learnerFilter === 'all'
    ? baseKey : JSON.stringify([baseKey, caseFilter, learnerFilter]);
  const load: LoadState = snapshot.key === loadKey ? snapshot.load : { status: 'loading' };
  const rows = load.status === 'ready' ? load.directory ?? load.rows : EMPTY_ANALYTICS_ROWS;
  const attempts = load.status === 'ready' ? load.rows : EMPTY_ANALYTICS_ROWS;
  const caseStartUnavailable = load.status === 'ready' && load.caseStartUnavailable;
  const updateScope = (patch: Partial<AnalyticsScope>) => {
    const next = { ...scope, ...patch };
    const params = serializeAnalyticsScope(next, urlSchoolParam);
    // Keep an invalid link blocked until that boundary or the date range is changed.
    if (scope.time === 'custom' && next.time === 'custom') {
      for (const key of ['from', 'to'] as const) {
        const raw = searchParams.get(key);
        if (patch[key] === undefined && raw && !scope[key]) params.set(key, raw);
      }
    }
    setSearchParams(params, { replace: true });
  };
  useEffect(() => {
    if (!adminAccess || schoolMissing) return;
    if ((searchParams.get('school') ?? null) === (urlSchoolParam ?? null)) return;
    const corrected = new URLSearchParams(searchParams);
    if (urlSchoolParam) corrected.set('school', urlSchoolParam);
    else corrected.delete('school');
    setSearchParams(corrected, { replace: true });
  }, [adminAccess, schoolMissing, scope, searchParams, setSearchParams, urlSchoolParam]);

  useEffect(() => {
    if (!userId || !adminAccess || schoolMissing) return;
    const controller = new AbortController();
    const { signal } = controller;
    setSnapshot({ key: loadKey, load: { status: 'loading' } });
    const includeTest = scope.includeTest;
    // Reset per network request. Large schools can take more than 30 s overall.
    let timer: number | undefined;
    const watchRequest = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (signal.aborted) return;
        controller.abort();
        setSnapshot({ key: loadKey, load: { status: 'error', message: 'The report took too long to load. Retry to fetch the full selection.' } });
      }, 30_000);
    };
    const run = async () => {
      try {
        // Every authorized attempt exactly once (keyset paging + exact-count check); throws rather than return a partial set.
        const { rows: raw, directory, caseStartAvailable, clinicalTagsAvailable } = await fetchAnalyticsReport(
          supabase as unknown as AnalyticsFetchClient, { schoolId: scopedSchoolId, includeTest, signal, onPage: watchRequest },
          caseFilter, learnerFilter,
        );
        if (signal.aborted) return;
        // Test users can also have non-sandbox attempts. Apply the same scope to every selector and report.
        const eligible = includeTest ? raw : raw.filter(isClassroomAttempt);
        const choices = directory === raw ? eligible : includeTest ? directory : directory.filter(isClassroomAttempt);
        const specialtyIds = specialtyIdsFor(choices);
        const specialtyMap = new Map<string, string>();
        if (specialtyIds.length) {
          watchRequest();
          const { data: specialties, error: specialtyError } = await supabase.from('specialties').select('id,name').in('id', specialtyIds).abortSignal(signal);
          if (specialtyError) throw specialtyError;
          for (const item of specialties ?? []) {
            if (item.name?.trim()) specialtyMap.set(item.id, item.name.trim());
          }
        }
        const mapped: AnalyticsRow[] = eligible.map((item) => mapAnalyticsRecord(item, specialtyMap, caseStartAvailable));
        if (!signal.aborted) setSnapshot({ key: loadKey, load: { status: 'ready', rows: mapped,
          directory: directory === raw ? undefined : choices.map(item => mapAnalyticsChoice(item, specialtyMap)),
          caseStartUnavailable: !caseStartAvailable,
          tagsUnavailable: clinicalTagsAvailable === false, missingSpecialties: specialtyIds.some(id => !specialtyMap.has(id)) } });
      } catch (err) {
        if (!signal.aborted) setSnapshot({ key: loadKey, load: { status: 'error', message: describeAnalyticsLoadError(err) } });
      } finally {
        window.clearTimeout(timer);
      }
    };
    run();
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [userId, adminAccess, schoolMissing, scopedSchoolId, scope.includeTest, loadKey, caseFilter, learnerFilter]);

  const ready = load.status === 'ready';
  const incompleteLabels = load.status === 'ready' && load.missingSpecialties;
  const tagsUnavailable = load.status === 'ready' && load.tagsUnavailable;
  const topicBlocked = tagsUnavailable && Boolean(scope.clinicalTag);
  const specialtyBlocked = incompleteLabels && scope.specialty !== 'all';
  const specialtyNotice = 'Some specialty names could not be loaded. Refresh to retry or view all specialties.';
  const specialties = useMemo(() => {
    const options = new Set(rows.flatMap(analyticsSpecialtyNames));
    if (scope.specialty !== 'all' && !options.has(scope.specialty) && rows.some((row) => matchesAnalyticsSpecialty(row, scope.specialty))) {
      options.add(scope.specialty);
    }
    return [...options].sort((a, b) => a.localeCompare(b));
  }, [rows, scope.specialty]);
  const topics = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const row of rows) {
      for (const tag of row.clinicalTags ?? []) {
        const key = clinicalTagKey(tag);
        if (key && !byKey.has(key)) byKey.set(key, tag);
      }
    }
    if (scope.clinicalTag) byKey.set(clinicalTagKey(scope.clinicalTag), scope.clinicalTag);
    return [...byKey.values()].sort((a, b) => a.localeCompare(b));
  }, [rows, scope.clinicalTag]);
  const learners = useMemo(() => [...new Map(rows.map((row) => [row.studentId, { id: row.studentId ?? '', name: row.studentName }])).values()].filter((row) => row.id), [rows]);
  const cases = useMemo(() => [...new Map(rows.map((row) => [row.roomId, { id: row.roomId, name: row.roomNumber }])).values()], [rows]);

  const reportingDay = new Date().toISOString().slice(0, 10);
  const asOf = useMemo(() => new Date(reportingDay + 'T00:00:00Z'), [reportingDay]);
  const invalidDate = scope.time === 'custom' && (
    (searchParams.get('from') && !scope.from) || (searchParams.get('to') && !scope.to)
  );
  const dateProblem = invalidDate ? 'Enter a valid date for each boundary, or clear the date filter.'
    : scope.time === 'custom' && scope.from && scope.from > effectiveToDate(scope, asOf)
      ? 'Choose an end date on or after the start date.' : null;
  const filteredRows = useMemo(() => dateProblem || specialtyBlocked || topicBlocked ? EMPTY_ANALYTICS_ROWS : filterAnalyticsRows(attempts, scope, asOf), [attempts, scope, asOf, dateProblem, specialtyBlocked, topicBlocked]);
  const selectedLearner = scope.learnerId === 'all' ? null : learners.find((item) => item.id === scope.learnerId) ?? null;
  const selectedCase = scope.caseId === 'all' ? null : cases.find((item) => String(item.id) === scope.caseId) ?? null;
  const schoolName = !scopedSchoolId ? (superAdmin ? 'All schools' : 'Your school')
    : rows.find((row) => row.schoolId === scopedSchoolId)?.schoolName ?? (ready ? 'Selected school' : 'Loading…');
  const scopeParts = describeAnalyticsScope(scope, {
    schoolName,
    caseLabel: selectedCase?.name ?? (ready ? null : 'Loading…'),
    learnerName: selectedLearner?.name ?? (ready ? null : 'Loading…'),
  }, asOf);
  const scopeDescription = formatScopeDescription(scopeParts)
    + (incompleteLabels ? ' · Specialty labels incomplete' : '');
  const filtersActive = serializeAnalyticsScope({ ...scope, includeTest: false, minTheme: 3 }).toString() !== '';

  const eligibleLearners = useMemo(() => assignedLearnerCount(filteredRows), [filteredRows]);
  const metrics = useMemo(() => computeDashboardMetrics(filteredRows, eligibleLearners), [filteredRows, eligibleLearners]);
  const counts = useMemo(() => reviewCounts(filteredRows), [filteredRows]);
  const reviewQueue = filteredRows.filter((row) => row.status === 'completed' && row.feedbackStatus !== 'completed');
  const completeSafetyFlags = filteredRows.filter((row) => row.status === 'completed').map(safetyFlagFor).filter(Boolean);
  const safetyFlagCount = completeSafetyFlags.length;
  const criticalFlagCount = completeSafetyFlags.filter((flag) => flag?.level === 'critical').length;
  const reviewShortcuts = [
    { target: 'analytics-safety-review', label: `Safety flags (${safetyFlagCount})`, detail: `Critical ${criticalFlagCount} · Concern ${safetyFlagCount - criticalFlagCount}`, urgent: criticalFlagCount > 0 },
    { target: 'analytics-feedback-review', label: `Feedback needing review (${reviewQueue.length})`, detail: 'Completed attempts awaiting feedback', urgent: false },
    { target: 'analytics-learner-attempts', label: `Learner attempts and evidence (${filteredRows.length})`, detail: 'Open attempt timelines and evidence', urgent: false },
  ];

  // Themes follow ONE scope: the screen filters. With a learner selected the themes are that learner's (no threshold);
  // otherwise they are the filtered cohort's, subject to the distinct-learner minimum.
  const themeScope: 'cohort' | 'learner' = scope.learnerId === 'all' ? 'cohort' : 'learner';
  const themeMinimum = themeScope === 'cohort' ? scope.minTheme : 1;
  const assessedThemeRows = useMemo(() => filteredRows.filter(isEvaluated), [filteredRows]);
  const themeLearners = new Set(assessedThemeRows.map((row) => row.studentId).filter(Boolean)).size;
  const rubricThemes = useMemo(() => extractRubricComponentThemes(assessedThemeRows, themeMinimum), [assessedThemeRows, themeMinimum]);
  const behaviorThemes = useMemo(() => extractRecurringBehaviorThemes(assessedThemeRows, themeMinimum), [assessedThemeRows, themeMinimum]);

  const learnerOverview = useMemo(() => scope.learnerId === 'all' ? null : buildLearnerOverview(filteredRows), [filteredRows, scope.learnerId]);
  const learnerName = selectedLearner?.name ?? 'Selected learner';

  // Evidence opens the authorized admin review flow for the exact attempt; returnTo carries this exact scope back.
  const returnQuery = serializeAnalyticsScope(scope, urlSchoolParam).toString();
  const returnPath = returnQuery ? `${ANALYTICS_PATH}?${returnQuery}` : ANALYTICS_PATH;
  const openAttempt = (attemptId: string, panel: AttemptReviewPanel = 'evidence') => navigate(buildAttemptReviewPath(attemptId, panel, returnPath));

  const jumpTo = (id: string) => {
    const target = document.getElementById(id);
    if (!target) return;
    if (target instanceof HTMLDetailsElement) target.open = true;
    target.scrollIntoView?.({ block: 'start' });
    target.focus?.({ preventScroll: true });
  };

  const openActivityDate = (date: string) => {
    updateScope({ time: 'custom', from: date, to: date });
    jumpTo('analytics-learner-attempts');
  };

  // Invalidate a pending download before a different account, scope or refresh can paint.
  const pendingExport = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setExporting(false);
    setExportError(null);
    return () => {
      pendingExport.current?.abort();
      pendingExport.current = null;
    };
  }, [loadKey, returnPath, adminAccess, schoolMissing, reportingDay, dateProblem]);

  const exportBlockedReason = topicBlocked ? 'Clear the clinical tag or retry loading before exporting.' : specialtyBlocked ? specialtyNotice : dateProblem ? 'Fix the date range before exporting.' : load.status === 'loading' ? 'Excel is available once this scope has finished loading.'
    : load.status === 'error' ? 'Excel is unavailable because analytics for this scope failed to load.'
      : !filteredRows.length ? 'No attempts match the current scope, so there is nothing to export.' : null;
  const exportExcel = async () => {
    if (exportBlockedReason || pendingExport.current) return;
    const request = new AbortController();
    pendingExport.current = request;
    setExporting(true); setExportError(null);
    try {
      // A workbook may be opened much later. Its review links retain the actual reporting dates.
      const reportPath = scope.time === 'all' ? returnPath : ANALYTICS_PATH + '?' +
        serializeAnalyticsScope({ ...scope, time: 'custom', from: effectiveFromDate(scope, asOf),
          to: effectiveToDate(scope, asOf) }, urlSchoolParam).toString();
      await downloadAnalyticsWorkbook(filteredRows, scopeDescription, reportPath, request.signal);
    } catch (cause) {
      if (!request.signal.aborted) setExportError(cause instanceof Error ? cause.message : 'Excel export failed. Please try again.');
    } finally {
      if (pendingExport.current === request) {
        pendingExport.current = null;
        setExporting(false);
      }
    }
  };

  const [printLearner, setPrintLearner] = useState(false);
  useEffect(() => {
    const clear = () => setPrintLearner(false);
    window.addEventListener('afterprint', clear);
    return () => window.removeEventListener('afterprint', clear);
  }, []);
  const canReport = ready && !!filteredRows.length && !dateProblem;
  const canPrintLearner = Boolean(canReport && selectedLearner && learnerOverview &&
    filteredRows.every(row => row.studentId === selectedLearner?.id));
  useEffect(() => {
    if (!printLearner) return;
    if (canPrintLearner) window.print();
    setPrintLearner(false);
  }, [printLearner, canPrintLearner]);
  if (!adminAccess || schoolMissing) return <main role="alert" className="p-6">
    <p>{schoolMissing ? 'A school must be attached to your account to view analytics.' : 'Unable to verify your administrator profile.'}</p>
    <button type="button" onClick={() => navigate('/dashboard')} className="mt-3 underline">Return to dashboard</button>
  </main>;

  const label = 'min-w-0 text-xs font-medium text-slate-600';
  const control = 'mt-1 block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-2 text-sm font-normal text-slate-900 focus:ring-2 focus:ring-blue-600';
  return <AdminLayout pageTitle="Analytics & review">
    {printLearner && canPrintLearner && learnerOverview && <article className="faculty-sheet hidden print:block">
      <h1>{learnerName}</h1>
      <p>Clinical simulation performance · {scopeDescription}</p>
      <p>{metrics.completedAssignments} of {metrics.eligibleAssignments} completed · {metrics.assessedAssignments} with feedback · Average elapsed time {formatCompletionDuration(metrics.caseTiming.averageMinutes)} ({metrics.caseTiming.validSamples} timed)</p>
      <table><thead><tr><th>Room</th><th>Outcome</th><th>Communication / 5</th><th>Reasoning / 5</th><th>Elapsed</th></tr></thead>
        <tbody>{filteredRows.map(row => <tr key={row.id}>
          <td>{row.roomNumber}</td><td>{unscoredFeedbackReason(row) ?? (row.status === 'completed' && row.feedbackStatus !== 'completed' ? 'Feedback pending' : row.status?.replace(/_/g,' '))}</td>
          <td>{isAssessed(row) ? row.communicationScore ?? '—' : '—'}</td><td>{isAssessed(row) ? row.mdmScore ?? '—' : '—'}</td>
          <td>{formatCompletionDuration(completionMinutesFor(row))}</td>
        </tr>)}</tbody>
      </table>
      <p>Elapsed time includes pauses. A dash means no eligible measurement.</p>
      {([['Strengths',learnerOverview.strengths],['Next practice',learnerOverview.nextPractice],
        ['Saved comments without linked evidence',learnerOverview.unsupported]] as const).map(([title, entries]) =>
        entries.length > 0 && <section key={title}><h2>{title}</h2>{entries.slice(0,3).map((entry,i) =>
          <p key={i}><strong>Room {entry.caseLabel}</strong> · {entry.text}</p>)}</section>)}
      <p>Selected comments from saved evaluations, up to three per section.</p>
    </article>}
    <div className={`faculty-review mx-auto max-w-[1320px] bg-white px-3 py-3 sm:px-6 sm:py-5 ${printLearner && canPrintLearner ? 'print:hidden' : ''}`}>
      <section className="rounded-2xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 print:hidden">
          <SchoolScopeSelector className="min-w-0 max-w-full break-words sm:max-w-xs" />
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" aria-controls="analytics-filters" aria-expanded={filtersOpen}
              onClick={() => setFiltersOpen(open => !open)}
              className="rounded-lg border border-slate-200 px-2 py-2 text-xs font-semibold sm:hidden">Filters</button>
            <button type="button" onClick={() => setReloadKey(key => key + 1)} disabled={load.status === 'loading'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-2 text-xs font-medium disabled:opacity-50 sm:text-sm">
              <RefreshCw className="h-4 w-4" />Refresh
            </button>
            {canPrintLearner && <button className="faculty-print" type="button" onClick={() => setPrintLearner(true)}>Print learner report</button>}
            <button type="button" onClick={() => window.print()} disabled={!canReport} aria-label="Print current view"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-2 text-xs font-medium disabled:opacity-50 sm:text-sm">
              <FileText className="h-4 w-4" /><span className="hidden sm:inline">Print</span>
            </button>
            <button type="button" onClick={exportExcel} disabled={Boolean(exportBlockedReason) || exporting}
              aria-describedby="analytics-export-note"
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-2 py-2 text-xs font-medium text-white disabled:opacity-50 sm:px-3 sm:text-sm">
              <Download className="h-4 w-4" />{exporting ? 'Preparing Excel…' : 'Download Excel'}
            </button>
          </div>
          <p id="analytics-export-note" className="sr-only">{exportBlockedReason ?? 'Export the same attempts, timing and scores shown here.'}</p>
        </div>
        <div id="analytics-filters" className={`px-4 py-3 sm:block print:hidden ${filtersOpen ? 'block' : 'hidden'}`}>
        <div className={`grid grid-cols-2 gap-2 sm:grid-cols-3 md:gap-3 ${topics.length ? 'lg:grid-cols-6' : 'md:grid-cols-5'}`}>
          <label className={label}>Specialty<select value={scope.specialty} onChange={(e) => updateScope({ specialty: e.target.value })} className={control}><option value="all">All specialties</option>{specialties.map((item) => <option key={item} value={item}>{item}</option>)}{scope.specialty !== 'all' && !specialties.includes(scope.specialty) && <option value={scope.specialty}>{scope.specialty}</option>}</select></label>
          {topics.length > 0 && <label className={label}>Clinical tag
            <select className={control} value={scope.clinicalTag} onChange={e => updateScope({ clinicalTag: e.target.value })}>
              <option value="">All clinical tags</option>
              {topics.map(item => <option key={clinicalTagKey(item)} value={item}>{item}</option>)}
            </select>
          </label>}
          <label className={label}>Case<select value={scope.caseId} onChange={(e) => updateScope({ caseId: e.target.value })} className={control}><option value="all">All cases</option>{cases.map((item) => <option key={item.id} value={String(item.id)}>Room {item.name}</option>)}{scope.caseId !== 'all' && !selectedCase && <option value={scope.caseId}>{ready ? 'Case not in this scope' : 'Loading…'}</option>}</select></label>
          <label className={label}>Status<select value={scope.status} onChange={(e) => updateScope({ status: e.target.value })} className={control}><option value="all">All statuses</option>{ANALYTICS_STATUSES.map((item) => <option key={item} value={item}>{item.replace('_', ' ')}</option>)}</select></label>
          <label className={label}>Review focus<select value={scope.focus} className={control}
            onChange={(event) => updateScope({focus: event.target.value as ReviewFocus})}>
            {reviewKeys.map(key => <option key={key} value={key}>{reviewLabels[key]}</option>)}
          </select></label>
          <label className={label}>Learner<select id="faculty-learner" value={scope.learnerId} onChange={(e) => updateScope({ learnerId: e.target.value })} className={`${control} max-w-52`}><option value="all">All learners</option>{learners.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}{scope.learnerId !== 'all' && !selectedLearner && <option value={scope.learnerId}>{ready ? 'Learner not in this scope' : 'Loading…'}</option>}</select></label>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-1.5"><span className="mr-2 self-center text-xs font-semibold uppercase tracking-wide text-slate-500">Dates</span>{TIME_SCOPES.map((value) => <button key={value} type="button" aria-pressed={scope.time === value} onClick={() => updateScope({ time: value })} className={`rounded-md px-2.5 py-2 text-xs ${scope.time === value ? 'bg-blue-600 text-white' : 'border border-slate-200 bg-white text-slate-700'}`}>{TIME_SCOPE_LABELS[value]}</button>)}
          {scope.time === 'custom' && <><label className={label}>From<input type="date" value={scope.from} onChange={(e) => updateScope({ from: e.target.value })} className={control} /></label><label className={label}>To<input type="date" value={scope.to} onChange={(e) => updateScope({ to: e.target.value })} className={control} /></label></>}
          <label className="flex items-center ml-auto gap-2 self-center text-xs text-slate-600"><input type="checkbox" checked={scope.includeTest} onChange={(e) => updateScope({ includeTest: e.target.checked })} />Include test/sandbox data</label>
        </div>
        </div>
        <section aria-label="Current analytics scope" className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-b-2xl border-t border-slate-100 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
          <strong className="text-slate-900">{load.status === 'loading' ? 'Loading this scope…' : load.status === 'error' ? 'This scope failed to load.' : topicBlocked ? 'Matching attempts could not be verified.' : specialtyBlocked ? 'Specialty totals unavailable' : dateProblem ? 'Check the selected dates.' : `${filteredRows.length} attempt${filteredRows.length === 1 ? '' : 's'} in scope`}</strong>
          <dl className="flex min-w-0 flex-wrap gap-x-3 gap-y-1">
            {scopeParts.map(([key,value]) => <div key={key} className={value.startsWith('All ') && key !== 'Dates' && key !== 'School' ? 'sr-only print:not-sr-only' : 'break-words'}>
              <dt className="inline">{key}: </dt><dd className="inline font-medium text-slate-800">{value}</dd>
            </div>)}
          </dl>
          {scope.focus !== 'all' && <button type="button" className="text-blue-700 underline print:hidden"
            onClick={() => updateScope({focus:'all'})}>Clear review focus</button>}
          {filtersActive && <button type="button" onClick={() => setSearchParams(serializeAnalyticsScope({ ...DEFAULT_ANALYTICS_SCOPE, includeTest: scope.includeTest, minTheme: scope.minTheme }, urlSchoolParam), { replace: true })}
            className="font-medium text-blue-700 underline print:hidden">Reset filters</button>}
        </section>
      </section>

      {tagsUnavailable && <div role={topicBlocked ? 'alert' : 'status'} className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
        Clinical tags are unavailable. {topicBlocked ? 'Clear the clinical tag to view other results.' : 'All other filters still apply.'}{' '}
        <button type="button" onClick={() => setReloadKey(n => n + 1)} className="underline">Retry tags</button>
        {topicBlocked && <button type="button" onClick={() => updateScope({ clinicalTag: '' })} className="ml-3 underline">Clear clinical tag</button>}
      </div>}
      {incompleteLabels && <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
        {specialtyNotice} {specialtyBlocked && <button type="button" className="underline" onClick={() => updateScope({specialty: 'all'})}>View all specialties</button>}
      </div>}
      {exportError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{exportError}</p>}
      {load.status === 'loading' ? <div role="status" className="rounded-2xl border border-slate-200 bg-white p-12 text-center text-slate-600"><Loader2 className="mx-auto h-6 w-6 animate-spin" /><p className="mt-2">Loading authorized analytics…</p></div>
        : load.status === 'error' ? <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-800"><p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{load.message}</p><p className="mt-2 text-xs">No numbers are shown because none could be read; this is not an empty result.</p><button type="button" onClick={() => setReloadKey((key) => key + 1)} className="mt-3 inline-flex items-center gap-2 rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-800"><RefreshCw className="h-4 w-4" />Retry</button></div>
        : dateProblem ? <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-900">
          {dateProblem} <button type="button" className="underline" onClick={() => updateScope({ time: 'all', from: '', to: '' })}>Clear dates</button>
        </div>
        : specialtyBlocked || topicBlocked ? null : !filteredRows.length ? <EmptyState noData={!rows.length} /> : <>
        {caseStartUnavailable && <div role="status" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">{CASE_START_UNAVAILABLE_NOTICE}</div>}
        <nav aria-label="Review shortcuts" className="faculty-links">
          {reviewShortcuts.map(({ target, label, detail, urgent }) => <button
            key={target}
            type="button"
            aria-label={label}
            aria-describedby={`${target}-shortcut-detail`}
            onClick={() => jumpTo(target)}
            className={`rounded-lg border px-3 py-2 text-left text-sm hover:border-blue-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-600 ${urgent ? 'border-amber-300 bg-amber-50 text-amber-950' : 'border-slate-200 bg-white text-slate-900'}`}
          >
            <span className="block font-semibold">{label}</span>
            <span id={`${target}-shortcut-detail`} className="sr-only">{detail}</span>
          </button>)}
        </nav>
        {counts.statusMismatch > 0 && <aside aria-label="Completion status review"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          <span>Some open attempts have saved feedback. Their scores are excluded from completed averages.</span>
          <button type="button" className="font-semibold underline underline-offset-2"
            onClick={() => { updateScope({focus:'statusMismatch'}); jumpTo('analytics-learner-attempts'); }}>
            Review {counts.statusMismatch} status {counts.statusMismatch === 1 ? 'mismatch' : 'mismatches'}
          </button>
        </aside>}
        <section aria-label="Completion and feedback" className="rounded-2xl border border-slate-200 bg-white shadow-sm">
          <div className="faculty-counts">{[
            ['Completed / assigned', `${metrics.completedAssignments} / ${metrics.eligibleAssignments}`, `${pct(metrics.completionRate)} completed · ${metrics.participatingLearners} of ${metrics.eligibleLearners} learners participating`],
            ['Completed with feedback', `${metrics.assessedAssignments} / ${metrics.completedAssignments}`, `${pct(metrics.assessmentCoverageRate)} of completed attempts have saved feedback`],
            ['Average completion time', formatCompletionDuration(metrics.caseTiming.averageMinutes), 'First open to completion, including pauses'],
            ['Median completion time', metrics.caseTiming.medianMinutes == null ? '—' : `${metrics.caseTiming.medianMinutes} min`,
              `${metrics.caseTiming.validSamples} timed · ${counts.noTime} excluded`],
          ].map(([label, value, detail]) => <div key={label} className="min-w-0 px-2 py-3 sm:px-5">
            <p className="text-xs text-slate-600 sm:text-sm">{label}</p>
            <p className="mt-1 text-base sm:text-2xl font-semibold tabular-nums text-slate-900">{value}</p>
            <p className="mt-1 text-xs text-slate-600">{detail}</p>
          </div>)}</div>
          {metrics.completedAssignments > 0 && <OutcomeChart counts={counts} completed={metrics.completedAssignments}
            focus={scope.focus} select={focus => updateScope({focus})} />}
        </section>
        <nav className="faculty-index" aria-label="Teaching review">
          <button type="button" onClick={() => jumpTo('faculty-specialties')}>Compare specialties</button>
          <button type="button" onClick={() => {
            if (learnerOverview) return jumpTo('faculty-learner-summary');
            setFiltersOpen(true);
            requestAnimationFrame(() => jumpTo('faculty-learner'));
          }}>{learnerOverview ? 'Review learner' : 'Choose a learner'}</button>
          <button type="button" onClick={() => jumpTo('faculty-time')}>Time by case</button>
          <button type="button" onClick={() => jumpTo('faculty-themes')}>Recurring needs</button>
        </nav>
        <div id="faculty-specialties" tabIndex={-1}>
          <SpecialtyComparison rows={filteredRows} selected={scope.specialty} onChoose={specialty => {
            updateScope({specialty});
            jumpTo('faculty-specialties');
          }} />
        </div>
        <SafetyReview rows={filteredRows} onOpen={(id) => openAttempt(id, 'evidence')} />
        <section id="analytics-feedback-review" tabIndex={-1} className="scroll-mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <h2 className="font-semibold text-slate-900">Feedback processing review ({reviewQueue.length})</h2>
          <p className="mt-1 text-xs text-slate-600">Open a completed attempt to check its saved feedback status.</p>
          <div className="mt-3">
            {reviewQueue.length ? <PagedRows rows={reviewQueue} label="feedback reviews" pageSize={6}>{(reviews) => <ul className="space-y-2">
              {reviews.map((row) => <li key={row.id}><button type="button" onClick={() => openAttempt(row.id, 'feedback')} className="block w-full rounded border p-3 text-left text-sm text-blue-700">{row.studentName} · Room {row.roomNumber} · Feedback {row.feedbackStatus ?? 'missing'}</button></li>)}
            </ul>}</PagedRows> : <p className="text-sm text-slate-600">No completed attempts currently need feedback review.</p>}
          </div>
        </section>
        <DomainPerformance metrics={metrics} />
        <div id="faculty-learner-summary" tabIndex={-1}><Panel title="Selected learner summary" subtitle="Strengths and next practice goals taken from this learner's saved evaluations, with links to the source case and evaluation.">{learnerOverview ? <LearnerSummary overview={learnerOverview} learnerName={learnerName} onOpen={openAttempt} /> : <p className="text-sm text-slate-600">Choose a learner in the filters to see their summary.</p>}</Panel></div>
        <div id="faculty-time" tabIndex={-1}><Panel title="Completion time by case" subtitle="Compare average and median time, then open an attempt to review its timeline."><CaseTiming metrics={metrics} onOpen={(id) => openAttempt(id, 'evidence')} /></Panel></div>
        <details id="faculty-themes" tabIndex={-1} className="rounded-2xl border border-slate-200 bg-white p-5"><summary className="cursor-pointer font-semibold text-slate-900">Recurring themes and component evidence</summary>
          <p className="mt-3 rounded bg-slate-50 p-2 text-xs text-slate-700" aria-label="Theme scope">{themeScope === 'cohort'
            ? <><strong>Cohort themes</strong> for the scope shown above: {assessedThemeRows.length} assessed attempt{assessedThemeRows.length === 1 ? '' : 's'} from {themeLearners} learner{themeLearners === 1 ? '' : 's'}. Choose a learner in the filters to see that learner's themes instead.</>
            : <><strong>Selected learner themes</strong> for {learnerName}: {assessedThemeRows.length} assessed attempt{assessedThemeRows.length === 1 ? '' : 's'} in the scope shown above. Individual learner summaries have no threshold. Set Learner to “All learners” to see cohort themes.</>}</p>
          {themeScope === 'cohort' && <label className="mt-3 flex items-center gap-2 text-xs text-slate-600">Recurring-theme threshold (distinct known learners)<select aria-label="Minimum learners per theme" value={scope.minTheme} onChange={(event) => updateScope({ minTheme: normalizeThemeMinimum(event.target.value) })} className="rounded border px-2 py-1">{THEME_MINIMUM_OPTIONS.map((option) => <option key={option} value={option}>{option} distinct learners</option>)}</select></label>}
          <RecurringBehaviorThemesPanel themes={behaviorThemes} />
          <h3 className="mt-4 text-sm font-semibold text-slate-900">Component evidence</h3>
          <RubricComponentThemes themes={rubricThemes} scope={themeScope} minimumLearners={themeMinimum} onOpen={(id) => openAttempt(id, 'evidence')} />
        </details>
        <details className="rounded-2xl border border-slate-200 bg-white p-5">
          <summary className="cursor-pointer font-semibold text-slate-900">Activity trends and cohort comparison</summary>
          <div className="mt-4 space-y-5">
            <Panel title="Attempts over time" subtitle="Dates use completion when recorded and otherwise assignment creation. Select a date to review the attempts.">
              <ActivityTrend points={metrics.trend} onSelectDate={openActivityDate} />
            </Panel>
        
        {superAdmin && <GroupedTable rows={filteredRows} groupBy="school" />}</div></details>
        <AttemptList rows={filteredRows} onOpen={openAttempt} />
      </>}
      <p className="text-xs text-slate-600">These results describe simulation performance. They do not certify clinical competence. Completion and performance exclude cancelled assignments. Missing scores are excluded from averages.</p>
    </div>
  </AdminLayout>;
}

const outcomeColors = {scored:'bg-teal-600', unscored:'bg-indigo-500', other:'bg-slate-500', waiting:'bg-amber-500'};
function OutcomeChart({counts, completed, focus, select}: {
  counts: ReturnType<typeof reviewCounts>; completed: number; focus: ReviewFocus; select: (focus: ReviewFocus) => void;
}) {
  const present = outcomeKeys.filter(key => counts[key] > 0);
  const description = present.map(key => {
    const label = key === 'scored' && counts[key] === 1 ? 'saved score' : reviewLabels[key].toLowerCase();
    return `${counts[key]} ${label}`;
  }).join(', ');
  return <div className="border-t border-slate-100 px-5 pb-3 pt-4">
    <div role="img" aria-label={`${completed} completed attempt${completed === 1 ? '' : 's'}, ${description}`} className="flex h-2.5 overflow-hidden rounded-full bg-slate-100">
      {present.map(key => <span key={key} className={outcomeColors[key]} style={{width:`${100*counts[key]/completed}%`}} />)}
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
      {present.map(key => <button type="button" key={key} aria-pressed={focus===key}
        className="inline-flex items-center gap-1.5 rounded px-1 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-600 aria-pressed:bg-blue-50"
        onClick={() => select(focus===key ? 'all' : key)}>
        <span aria-hidden="true" className={`h-2 w-2 rounded-full ${outcomeColors[key]}`} />
        {reviewLabels[key]} <strong className="tabular-nums">{counts[key]}</strong>
      </button>)}
    </div>
  </div>;
}

function Panel({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) { return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">{title}</h2><p className="mt-1 text-xs text-slate-500">{subtitle}</p><div className="mt-4">{children}</div></section>; }
function EmptyState({ noData }: { noData: boolean }) { return <div role="status" className="rounded-2xl border border-slate-200 bg-white p-12 text-center"><FileText className="mx-auto h-8 w-8 text-slate-400" /><h2 className="mt-3 font-semibold text-slate-900">{noData ? 'No authorized attempts in this school scope yet' : 'No authorized attempts match these filters'}</h2><p className="mt-1 text-sm text-slate-600">{noData ? 'Analytics loaded successfully and returned no attempts. Choose another school or include test/sandbox data.' : 'Analytics loaded successfully. Try widening the date, case, or learner filters.'} Missing data is shown as unavailable, not as zero.</p></div>; }
function FeedbackLabel({ row }: { row: AnalyticsRow }) {
  if (hasStatusMismatch(row)) return <span className="font-medium text-amber-900">{mismatchNote}</span>;
  const reason = unscoredFeedbackReason(row);
  return reason ? <span>Not scored · {reason}</span> : <>{row.feedbackStatus ?? 'missing'}</>;
}
type AttemptListProps = { rows: AnalyticsRow[]; onOpen: (attemptId: string, panel?: AttemptReviewPanel) => void };

function AttemptList({ rows, onOpen }: AttemptListProps) {
  // The return hint can only locate an already authorized row. Never widen the scope to find it.
  const { state } = useLocation();
  const reviewedId = typeof state?.reviewedAttempt === 'string' ? state.reviewedAttempt : null;
  const index = reviewedId ? rows.findIndex(row => row.id === reviewedId) : -1;
  return (
    <details id="analytics-learner-attempts" tabIndex={-1} className="scroll-mt-4 rounded-2xl border border-slate-200 bg-white p-5">
      <summary className="cursor-pointer font-semibold text-slate-900">Learner attempts and evidence links ({rows.length})</summary>
      <div className="mt-3">
        <p className="mb-4 text-xs text-slate-500">These are the same attempts the Download Excel button exports.</p>
        <PagedRows rows={rows} label="learner attempts" pageSize={25} initialIndex={index}>
          {page => <LearnerTable rows={page} onOpen={onOpen} reviewedId={reviewedId} />}
        </PagedRows>
      </div>
    </details>
  );
}

function LearnerTable({ rows, onOpen, reviewedId }: AttemptListProps & { reviewedId: string | null }) {
  const reviewedRow = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    const row = reviewedRow.current;
    const list = row?.closest('details');
    if (!row || !list) return;
    list.open = true;
    row.focus({ preventScroll: true });
    row.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }, []);
  const headings = ['Learner', 'Case', 'Status', 'Feedback', 'Communication', 'Clinical reasoning', 'Review'];
  const score = (value: number | null) => value == null ? '—' : `${value}/5`;
  return <div className="analytics-attempts">
    <table aria-label="Learner attempts" role="table" className="text-sm text-slate-800">
      <thead role="rowgroup" className="border-b bg-slate-50">
        <tr role="row">{headings.map(title => <th key={title} scope="col" role="columnheader">{title}</th>)}</tr>
      </thead>
      <tbody role="rowgroup">
        {rows.map(row => <tr role="row" key={row.id} tabIndex={-1} ref={row.id === reviewedId ? reviewedRow : undefined}
          className="border-b border-slate-200 last:border-0 focus:bg-blue-50 focus:outline focus:outline-2 focus:outline-blue-600">
          <td role="cell" className="font-semibold">{row.studentName}</td>
          <td role="cell">Room {row.roomNumber}<span className="block text-xs text-slate-500">{row.specialty}</span>
            {!!row.clinicalTags?.length && <span className="block text-xs text-teal-800">{row.clinicalTags.join(' · ')}</span>}
          </td>
          <td role="cell"><span className="mobile-label" aria-hidden="true">Status</span>{row.status?.replace(/_/g, ' ') ?? 'unknown'}</td>
          <td role="cell"><span className="mobile-label" aria-hidden="true">Feedback</span><FeedbackLabel row={row} /></td>
          <td role="cell"><span className="mobile-label" aria-hidden="true">Communication</span><strong className="tabular-nums">{score(row.communicationScore)}</strong></td>
          <td role="cell"><span className="mobile-label" aria-hidden="true">Clinical reasoning</span><strong className="tabular-nums">{score(row.mdmScore)}</strong></td>
          <td role="cell">
            <div className="review-links">
              <button type="button" onClick={() => onOpen(row.id, 'evidence')} className="inline-flex min-h-9 items-center gap-1 text-blue-700 hover:underline">
                <ExternalLink className="h-3 w-3" aria-hidden="true" />Open evidence
              </button>
              {isAssessed(row) && <button type="button" onClick={() => onOpen(row.id, 'feedback')} className="min-h-9 rounded-md bg-blue-50 px-2 font-medium text-blue-800 hover:bg-blue-100">
                Open saved feedback
              </button>}
            </div>
          </td>
        </tr>)}
      </tbody>
    </table>
  </div>;
}

function GroupedTable({ rows, groupBy }: { rows: AnalyticsRow[]; groupBy: 'school' | 'specialty' }) {
  const groups = [...computeGroupedAnalytics(rows, groupBy).entries()];
  return <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">{groupBy === 'school' ? 'School participation' : 'Specialty / cohort comparison'}</h2><p className="mt-1 text-xs text-slate-500">{groupBy === 'school' ? 'School IDs are shown only when the Super Admin explicitly selects All schools.' : 'Cases with multiple specialties contribute to each applicable group. Overall totals count each attempt once.'}</p><div className="mt-4 overflow-x-auto"><table className="w-full min-w-[600px] text-left text-sm"><thead><tr className="border-b text-xs uppercase text-slate-500"><th className="py-2">Group</th><th>Attempts</th><th>Completed</th><th>Assessed</th><th>Communication</th><th>Clinical Reasoning</th></tr></thead><tbody>{groups.map(([name, value]) => <tr key={name} className="border-b last:border-0"><td className="py-3 font-medium">{name}</td><td>{value.attempts}</td><td>{value.completed} / {value.attempts}</td><td>{value.assessed} / {value.completed}</td><td>{value.communication.length ? `${(value.communication.reduce((a, b) => a + b, 0) / value.communication.length).toFixed(2)} / 5 (${value.communication.length})` : '—'}</td><td>{value.mdm.length ? `${(value.mdm.reduce((a, b) => a + b, 0) / value.mdm.length).toFixed(2)} / 5 (${value.mdm.length})` : '—'}</td></tr>)}</tbody></table></div></section>;
}

function SpecialtyComparison({ rows, selected, onChoose }: {
  rows: AnalyticsRow[]; selected: string; onChoose: (name: string) => void;
}) {
  const groups = [...computeGroupedAnalytics(rows, 'specialty')];
  const summary = groups.filter(([name]) => selected === 'all' || name === selected).map(([name, group]) => {
    const completed = rows.filter(row => row.status === 'completed' && analyticsSpecialtyNames(row).includes(name));
    const times = completed.map(completionMinutesFor).filter((t): t is number => t != null);
    const flags = completed.map(safetyFlagFor).filter(Boolean);
    return {name, group, critical: flags.filter(f => f?.level === 'critical').length, flagged: flags.length,
      average: times.length ? times.reduce((sum,t) => sum+t,0)/times.length : null, timed:times.length};
  }).sort((a,b) => b.critical-a.critical || b.flagged-a.flagged || a.name.localeCompare(b.name));
  const score = (values: number[]) => {
    if (!values.length) return <span>—</span>;
    const mean = values.reduce((a,b) => a+b,0)/values.length;
    return <span className="faculty-value"><span>{mean.toFixed(2)} <small>n={values.length}</small></span>
      <span aria-hidden="true"><i style={{width:Math.min(100, Math.max(0,mean*20))+'%'}} /></span></span>;
  };
  return <section className="faculty-comparison">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h2>Specialty / cohort comparison</h2>
      {selected !== 'all' && <button type="button" onClick={() => onChoose('all')}>All specialties</button>}
    </div>
    <p>Select a specialty to review its cases and feedback. Scores are out of 5. Shared cases count once in each applicable specialty.</p>
    <div className="faculty-row faculty-labels" aria-hidden="true"><span>Specialty</span><span>Completed</span><span>Critical / all flags</span><span>Communication</span><span>Reasoning</span><span>Avg. time</span></div>
    {summary.map(({name,group,critical,flagged,average,timed}) =>
      <button type="button" key={name} className="faculty-row" aria-pressed={selected===name}
        onClick={() => onChoose(selected===name ? 'all' : name)}>
        <strong>{name}</strong>
        <span><small>Completed</small>{group.completed} / {group.attempts}</span>
        <span className={critical ? 'font-semibold text-amber-900':''}><small>Critical / all flags</small>{critical} / {flagged}</span>
        <span><small>Communication</small>{score(group.communication)}</span>
        <span><small>Reasoning</small>{score(group.mdm)}</span>
        <span><small>Avg. time</small>{formatCompletionDuration(average)} <span className="text-xs text-slate-600">n={timed}</span></span>
      </button>)}
    <p>Flag counts come from saved safety assessments. Zero recorded flags does not establish a safe performance. Time includes pauses.</p>
  </section>;
}
