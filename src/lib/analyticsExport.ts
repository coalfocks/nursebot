import { clinicalTagKey, normalizeClinicalTag } from './clinicalRoomTags';
import { reviewCounts, reviewKeys, reviewLabels } from './analyticsReview';
import type { SheetData } from 'write-excel-file/browser';
import { analyticsFilterDate, buildAttemptReviewPath } from './analyticsScope';
import { isAssessed, componentScoreFor, unscoredFeedbackReason, buildLearnerOverview, CASE_TIMING_EXCLUSION_LABELS, caseTimingFor, completionMinutesFor, computeDashboardMetrics, safetyFlagFor, SUBSCORE_DEFINITIONS, type AnalyticsRow, type CaseTimingExclusion, type SavedComment } from './analyticsMetrics';

const timingStatus = (row: AnalyticsRow): string => {
  const timing = caseTimingFor(row);
  if (!timing) return 'Not completed';
  return 'minutes' in timing ? 'Valid' : CASE_TIMING_EXCLUSION_LABELS[timing.excluded];
};

function domainSamples(row: AnalyticsRow): string {
  if (row.status !== 'completed') return 'Excluded · incomplete attempt';
  if (!isAssessed(row)) return 'Excluded · feedback ' + (row.feedbackStatus || 'missing');
  const communication = Number.isFinite(row.communicationScore);
  const reasoning = Number.isFinite(row.mdmScore);
  if (communication && reasoning) return 'Both domains';
  if (communication) return 'Communication only';
  return reasoning ? 'Clinical reasoning only' : 'Excluded · no domain scores';
}

type ReviewLink = (id: string, panel?: 'evidence' | 'feedback') => string;

type ExportSheet = { sheet: string; data: SheetData };
const table = (headers: string[], rows: unknown[][]): SheetData => [
  headers.map((value) => ({ value, fontWeight: 'bold' as const })),
  ...rows.map((row) => row.map((value) => typeof value === 'number' && Number.isFinite(value)
    ? { type: Number, value } : { type: String, value: value == null ? '' : String(value) })),
];

const learnerOverviewSheet = (rows: AnalyticsRow[], link: ReviewLink): ExportSheet[] => {
  const learners = new Set(rows.map((row) => row.studentId).filter(Boolean));
  if (learners.size !== 1) return [];
  const overview = buildLearnerOverview(rows);
  const summary = [
    `${overview.evaluatedCases} evaluated case${overview.basedOnOneEvaluation ? ' (based on one evaluation)' : 's'}`,
    overview.unscoredCases ? `${overview.unscoredCases} unscored attempt${overview.unscoredCases === 1 ? '' : 's'} excluded` : '',
    overview.firstDate && overview.lastDate ? `${overview.firstDate} to ${overview.lastDate}` : '',
  ].filter(Boolean).join(' · ');
  const comment = (section: string) => (c: SavedComment) => [section, c.text, c.caseLabel, c.at, c.evidenceIds.join(', '), c.componentKeys.join(', ') || 'Evaluation feedback', link(c.assignmentId), link(c.assignmentId, 'feedback')];
  return [{ sheet: 'Learner overview', data: table(['Section', 'Text', 'Case', 'Date', 'Evidence IDs', 'Component tag', 'Case link', 'Evaluation link'], [
    ['Summary', summary, '', '', '', '', '', ''],
    ...overview.strengths.map(comment('Supported strength')), ...overview.nextPractice.map(comment('Next practice goal')), ...overview.unsupported.map(comment('Other evaluation feedback (no linked evidence)')),
    ...overview.components.flatMap((component) => component.entries.map((e) => ['Component explanation: ' + component.label, e.explanation ?? 'No saved explanation', e.caseLabel, '', e.evidenceIds.join(', '), component.key, link(e.assignmentId), link(e.assignmentId, 'feedback')])),
  ]) }];
};

export function buildAnalyticsWorkbook(rows: AnalyticsRow[], origin: string, scope: string, returnTo?: string): ExportSheet[] {
  // Use the dashboard's same-app review path and carry its exact filters back.
  const link: ReviewLink = (id, panel = 'evidence') => `${origin}${buildAttemptReviewPath(id, panel, returnTo)}`;
  const uniqueRows = [...new Map(rows.map((row) => [row.id, row])).values()];
  const counts = reviewCounts(uniqueRows);
  const metrics = computeDashboardMetrics(uniqueRows, new Set(uniqueRows.map((row) => row.studentId)).size);
  return [
    { sheet: 'Case performance', data: table(['Case ID', 'Case', 'School', 'Specialty', 'Attempts', 'Completed', 'With feedback', 'Communication average (0-5)', 'Communication samples', 'Clinical Reasoning average (0-5)', 'Clinical Reasoning samples', 'Average minutes (Start to Complete)', 'Median minutes (Start to Complete)', 'Valid timing n', 'Completed n'],
      metrics.caseHeatmap.map((row) => [row.roomId, row.caseLabel, row.schoolName, row.specialty, row.attempts, row.completed, row.assessed, row.communicationAverage, row.communicationSamples, row.reasoningAverage, row.reasoningSamples, row.averageCompletionMinutes, row.medianCompletionMinutes, row.completionTimeSampleSize, row.completed])) },
    { sheet: 'Learner attempts', data: table(['Assignment ID', 'Learner', 'School', 'Case ID', 'Case', 'Status', 'Feedback', 'Communication (0-5)', 'Clinical Reasoning (0-5)', ...SUBSCORE_DEFINITIONS.map((item) => `${item.label} (${item.min} to ${item.max})`), 'Start (first case open)', 'First nurse page (scoring boundary)', 'Completed at', 'Elapsed minutes (Complete − Case Start)', 'Timing status', 'Safety flag', 'Safety rationale', 'Reason not scored', 'Assignment evidence link'], uniqueRows.map((row) => [
      row.id, row.studentName, row.schoolName, row.roomId, row.roomNumber, row.status, row.feedbackStatus, row.communicationScore, row.mdmScore,
      ...SUBSCORE_DEFINITIONS.map((item) => componentScoreFor(row, item)),
      row.caseStartedAt, row.scoringStartAt, row.completedAt, completionMinutesFor(row), timingStatus(row), row.status === 'completed' ? safetyFlagFor(row)?.level : null, row.status === 'completed' ? safetyFlagFor(row)?.rationale : null, unscoredFeedbackReason(row), link(row.id),
    ])) },
    { sheet: 'Timing summary', data: table(['Item', 'Value'], [
      ['Average minutes (Complete − Start, pauses included)', metrics.caseTiming.averageMinutes], ['Median minutes', metrics.caseTiming.medianMinutes],
      ['Valid n', metrics.caseTiming.validSamples], ['Completed n', metrics.caseTiming.completedAttempts],
      ...(Object.keys(metrics.caseTiming.exclusions) as CaseTimingExclusion[]).map((key) => [`Excluded: ${CASE_TIMING_EXCLUSION_LABELS[key]}`, metrics.caseTiming.exclusions[key]]),
    ]) },
    { sheet: 'Timing by attempt', data: table(['Assignment ID', 'Learner', 'Case', 'Start (first case open)', 'Complete', 'Duration (minutes)', 'Exclusion reason'],
      metrics.caseTiming.attempts.map((item) => [item.assignmentId, item.studentName, item.caseLabel, item.start, item.complete, item.minutes, item.exclusionReason])) },
    ...learnerOverviewSheet(uniqueRows, link),
    { sheet: 'Domain subscores', data: table(['Domain', 'Component', 'Minimum', 'Maximum', 'Average', 'Scored attempts (n)', 'Assessed attempts', 'Unavailable attempts', 'Unavailable reason'], metrics.subscorePerformance.map((item) => [item.domain, item.label, item.min, item.max, item.average, item.scored, item.assessed, item.unavailable, item.unavailableReason ?? ''])) },
    { sheet: 'Review summary', data: table(['Item', 'Value', 'Definition'], [
      ['Attempts in scope', uniqueRows.length, scope],
      ['Assigned', metrics.eligibleAssignments, 'Excludes cancelled assignments.'],
      ['Completed', metrics.completedAssignments, 'Includes completed cases awaiting feedback.'],
      ['Completed with feedback', metrics.assessedAssignments, 'Includes unscored explanations.'],
      ...reviewKeys.flatMap(key => key === 'all' ? [] : [[reviewLabels[key], counts[key], {
        scored: 'At least one saved numeric score or grade, including zero.',
        unscored: 'A saved technical or no-activity explanation without a grade.',
        other: 'Saved feedback without a numeric score or an explicit unscored explanation.',
        waiting: 'A completed attempt with pending, missing or failed feedback.',
        critical: 'Completed attempts with an explicit critical safety flag. Flags can overlap feedback categories.',
        concern: 'Completed attempts with an explicit concern flag. Flags can overlap feedback categories.',
        noTime: 'Completed attempts excluded from elapsed time because timestamps were unavailable or invalid.',
      }[key]]]),
      ['Timed completions', metrics.caseTiming.validSamples, 'Both start and completion timestamps were usable.'],
      ['Median minutes', metrics.caseTiming.medianMinutes, 'Elapsed minutes from start to completion, including pauses.'],
    ]) },
    { sheet: 'Definitions', data: table(['Item', 'Definition'], [
      ['Scope', scope], ['Exported at', new Date().toISOString()],
      ['Completed cases with feedback', 'Completed attempts whose saved feedback status is completed, divided by all completed attempts.'],
      ['Filter date (UTC)', 'Uses completion when recorded and assignment creation otherwise. Assignment creation does not count as a start or completion time.'],
      ['Score samples', 'Each domain average includes only completed attempts with completed feedback and a numeric score in that domain. The Domain averages column identifies which saved values count.'],
      ['Elapsed minutes (Complete − Case Start)', 'Complete minus Start (first case open), including pauses. Start (first case open) is a different field from First nurse page (scoring boundary), which only marks where scoring begins and is never used for elapsed time; same calculation as the dashboard. Attempts without a recorded Case Start, or with missing, invalid, or reversed timestamps, are excluded from averages and medians; see Timing status.'],
      ['Unavailable components', 'Components with no valid structured subscore are reported as unavailable, not zero, and are excluded from component averages.'],
      ['Cohort themes', 'Recurring behavior themes and component evidence are shown on the dashboard only and are not exported. The Learner overview sheet appears when the filtered scope is a single learner.'],
      ['Safety flags', 'Explicit saved concern/critical simulation assessment flags, not inferred real-world patient harm.'],
    ]) },
  ];
}

// Only link application-generated review destinations for attempts in this export.
// Names, comments and other user-entered values always remain plain text.
export async function buildAnalyticsXlsx(rows: AnalyticsRow[], origin: string, scope: string, returnTo?: string) {
  const { default: ExcelJS } = await import('exceljs');
  if (!/^https?:$/.test(new URL(origin).protocol) || new URL(origin).origin !== origin) {
    throw new Error('Invalid report origin');
  }
  const book = new ExcelJS.Workbook();
  const reviews = new Map(rows.map(row => [row.id, row]));
  const destinations = new Map<string, string>();
  const includeClinicalTags = rows.some(row => row.clinicalTags?.length);
  const currentTags = (tags: string[]) => {
    const labels = new Map<string, string>();
    for (const tag of tags) {
      const key = clinicalTagKey(tag);
      if (key && !labels.has(key)) labels.set(key, normalizeClinicalTag(tag));
    }
    return [...labels.values()].join(' · ') || null;
  };
  for (const row of reviews.values()) {
    destinations.set(origin + buildAttemptReviewPath(row.id, 'evidence', returnTo), 'Open evidence');
    if (isAssessed(row)) destinations.set(origin + buildAttemptReviewPath(row.id, 'feedback', returnTo), 'Review feedback');
  }
  for (const {sheet, data} of buildAnalyticsWorkbook(rows, origin, scope, returnTo)) {
    const worksheet = book.addWorksheet(sheet, {views: [{state: 'frozen', ySplit: 1}]});
    const attempts = sheet === 'Learner attempts';
    const linkColumns = new Set(attempts ? ['Assignment evidence link', 'Evaluation link']
      : sheet === 'Learner overview' ? ['Case link', 'Evaluation link'] : []);
    const headers: string[] = [];
    data.forEach((cells, index) => {
      const values = cells.map(cell => {
        const value = cell && typeof cell === 'object' && 'value' in cell ? cell.value : cell;
        return value == null || value === '' ? null : typeof value === 'number' ? value : String(value);
      });
      if (attempts) {
        const record = reviews.get(String(values[0]));
        values.push(!index ? 'Evaluation link' : record && isAssessed(record)
          ? origin + buildAttemptReviewPath(record.id, 'feedback', returnTo) : null);
        if (includeClinicalTags) values.push(index ? currentTags(record?.clinicalTags ?? []) : 'Current clinical tags');
        // Append after all legacy columns so existing Excel formulas and review links stay in place.
        if (!index) values.push('Filter date (UTC)', 'Date source', 'Domain averages');
        else if (record) {
          const { day, source } = analyticsFilterDate(record);
          values.push(day, source, domainSamples(record));
        }
      }
      const line = worksheet.addRow(values);
      if (!index) {
        headers.push(...values.map(String));
        line.height = 46;
        line.eachCell((cell, col) => {
          cell.font = {bold: true, color: {argb: 'FFFFFFFF'}};
          cell.fill = {type:'pattern', pattern:'solid', fgColor:{argb:'FF163958'}};
          cell.alignment = {vertical:'middle', wrapText:true};
          worksheet.getColumn(col).width = /^(Definition|Text|Safety rationale|Current clinical tags)$/.test(cell.text)
            ? 68 : /^(Assignment ID|School|Case|Learner|Domain averages|Reason not scored|Item)$/.test(cell.text)
              ? 40 : Math.max(22, Math.min(34, cell.text.length + 5));
        });
        return;
      }
      line.eachCell((cell, col) => {
        if (!linkColumns.has(headers[col - 1])) {
          if (cell.type === ExcelJS.ValueType.String) cell.alignment = {wrapText:true, vertical:'top'};
          return;
        }
        const hyperlink = cell.text;
        const text = destinations.get(hyperlink);
        if (!text) { cell.value = null; return; }
        cell.value = {text, hyperlink};
        cell.font = {underline:true, color:{argb:'FF005AA3'}};
      });
    });
    if (data.length > 1) worksheet.autoFilter = {from: {row:1, column:1}, to: {row:data.length, column:headers.length}};
  }
  return book.xlsx.writeBuffer();
}

export async function downloadAnalyticsWorkbook(rows: AnalyticsRow[], scope: string, returnTo?: string, signal?: AbortSignal) {
  if (signal?.aborted) return;
  const bytes = await buildAnalyticsXlsx(rows, window.location.origin, scope, returnTo);
  if (signal?.aborted) return;
  const url = URL.createObjectURL(new Blob([bytes], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `nurse-althea-analytics-${new Date().toISOString().slice(0, 10)}.xlsx`;
  document.body.appendChild(anchor);
  try { anchor.click(); }
  finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
