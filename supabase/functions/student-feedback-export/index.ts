import {eligibleRows} from '../_shared/study-report.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.50.0';
import { corsHeaders } from '../_shared/cors.ts';

type FeedbackSectionKey =
  | 'informationSharing'
  | 'responsiveCommunication'
  | 'efficiencyDeduction'
  | 'labsOrdersQuality'
  | 'noteThoughtProcess'
  | 'safetyDeduction';

type AssignmentRow = {
  id: string;
  completed_at: string | null;
  saved_number: string | null;
  technical_incomplete: boolean | null;
  status: string | null;
  feedback_status: string | null;
  communication_score: number | null;
  mdm_score: number | null;
  communication_breakdown: unknown;
  mdm_breakdown: unknown;
  room: {
    room_number: string | null;
  } | null;
};

type MetricDefinition = {
  key: FeedbackSectionKey;
  label: string;
  anchors: number[];
  extract: (assignment: AssignmentRow) => number | null;
};

type AggregateMetric = {
  key: FeedbackSectionKey;
  label: string;
  count: number;
  average: number | null;
  roundedScore: number | null;
  feedback: string;
};

const allowedRoles = new Set(['student', 'test_user']);

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const formatDate = (value: string | null) => {
  if (!value) return '--';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '--';
  return date.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
};

const parseObject = (value: unknown): Record<string, unknown> | null => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
};

const parseNumber = (value: unknown): number | null => {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  return null;
};

const getNestedScore = (
  source: unknown,
  ...sectionKeys: string[]
): number | null => {
  const root = parseObject(source);
  if (!root) return null;
  for (const sectionKey of sectionKeys) {
    const section = parseObject(root[sectionKey]);
    if (section && 'score' in section) return parseNumber(section.score);
  }
  return null;
};

const roundToAnchor = (value: number, anchors: number[]) => {
  return anchors.reduce((best, current) => {
    const currentDistance = Math.abs(current - value);
    const bestDistance = Math.abs(best - value);
    if (currentDistance < bestDistance) return current;
    if (currentDistance === bestDistance && current > best) return current;
    return best;
  }, anchors[0]);
};

// The per-anchor rubric text lived in the retired evaluation-prompts exports
// (COMMUNICATION_SCORING / MDM_SCORING), which no longer exist. The aggregate
// reports the rounded average; per-component feedback is in Review Feedback.
const getRubricFeedback = (_key: FeedbackSectionKey, score: number | null) => {
  if (score == null) return 'No rubric feedback available (insufficient data).';
  return `Rounded average ${score}. Per-component feedback is in Review Feedback.`;
};

const metricDefinitions: MetricDefinition[] = [
  {
    key: 'informationSharing',
    label: 'Avg Focused Information Gathering',
    anchors: [0, 1, 2],
    extract: (assignment) => getNestedScore(assignment.communication_breakdown, 'focused_information_gathering', 'information_sharing'),
  },
  {
    key: 'responsiveCommunication',
    label: 'Avg Closed-Loop Team Communication',
    anchors: [0, 1, 2, 3],
    extract: (assignment) => getNestedScore(assignment.communication_breakdown, 'closed_loop_team_communication', 'responsive_communication'),
  },
  {
    key: 'efficiencyDeduction',
    label: 'Avg Efficiency Deduction',
    anchors: [-2, -1, 0],
    extract: (assignment) => getNestedScore(assignment.communication_breakdown, 'efficiency_deduction'),
  },
  {
    key: 'labsOrdersQuality',
    label: 'Avg Orders/Monitoring Quality',
    anchors: [0, 1, 2, 3],
    extract: (assignment) => getNestedScore(assignment.mdm_breakdown, 'orders_monitoring_quality', 'labs_orders_quality'),
  },
  {
    key: 'noteThoughtProcess',
    label: 'Avg Clinical Reasoning/Documentation',
    anchors: [0, 1, 2],
    extract: (assignment) => getNestedScore(assignment.mdm_breakdown, 'clinical_reasoning_documentation', 'note_thought_process'),
  },
  {
    key: 'safetyDeduction',
    label: 'Avg Safety Deduction',
    anchors: [-2, -1, 0],
    extract: (assignment) => getNestedScore(assignment.mdm_breakdown, 'safety_deduction'),
  },
];

const buildAggregateMetrics = (assignments: AssignmentRow[]): AggregateMetric[] => {
  return metricDefinitions.map((metric) => {
    const scores = assignments
      .map(metric.extract)
      .filter((value): value is number => value != null);

    const average = scores.length > 0
      ? scores.reduce((sum, value) => sum + value, 0) / scores.length
      : null;

    const roundedScore = average == null
      ? null
      : roundToAnchor(average, metric.anchors);

    return {
      key: metric.key,
      label: metric.label,
      count: scores.length,
      average,
      roundedScore,
      feedback: getRubricFeedback(metric.key, roundedScore),
    };
  });
};

const scoreText = (value: number | null) => (value == null ? '--' : String(value));

// A persisted domain score still belongs to the attempt after a failed retry.
// Keep these rows separate from the completed-feedback population used for averages.
const hasScore = (row: AssignmentRow) =>
  Number.isFinite(row.communication_score) || Number.isFinite(row.mdm_score);
const unscored = (row: AssignmentRow) => row.technical_incomplete === true && !hasScore(row);
const identityCells = (row: AssignmentRow) => {
  const room = row.saved_number?.trim() || row.room?.room_number || '--';
  return `<td>${escapeHtml(formatDate(row.completed_at))}</td><td>${escapeHtml(room)}</td>`;
};

const buildHtml = (
  studentName: string,
  assignments: AssignmentRow[],
  aggregates: AggregateMetric[],
  saved: AssignmentRow[],
) => {
  const completedCaseCount = assignments.length;
  const observed = aggregates.filter(metric => metric.count > 0);

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Student Aggregate Feedback Export</title>
    <style>
      :root {
        --bg: #f8fafc;
        --card: #ffffff;
        --text: #0f172a;
        --muted: #475569;
        --line: #dbe2ea;
        --accent: #1d4ed8;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        padding: 32px;
        background: linear-gradient(180deg, #eff6ff, var(--bg));
        color: var(--text);
        font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
      }
      .wrap { max-width: 1100px; margin: 0 auto; }
      .hero {
        background: linear-gradient(135deg, #0f172a, #1e40af);
        color: white;
        border-radius: 20px;
        padding: 24px;
        margin-bottom: 18px;
      }
      .hero h1 { margin: 0; font-size: 28px; }
      .hero p { margin: 8px 0 0; color: rgba(255, 255, 255, 0.88); }
      .card {
        background: var(--card);
        border: 1px solid var(--line);
        border-radius: 16px;
        padding: 18px;
        margin-bottom: 16px;
      }
      h2 {
        font-size: 18px;
        margin: 0 0 12px;
      }
      .metric {
        border: 1px solid var(--line);
        border-radius: 12px;
        padding: 12px;
      }
      .metric h3 {
        margin: 0;
        font-size: 15px;
      }
      .metric-meta {
        margin-top: 6px;
        color: var(--muted);
        font-size: 13px;
      }
      .metric p {
        margin: 8px 0 0;
        font-size: 14px;
        line-height: 1.45;
      }
      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 13px;
      }
      thead {
        background: #eff6ff;
      }
      th, td {
        border: 1px solid var(--line);
        padding: 8px;
        text-align: left;
        vertical-align: top;
      }
      th {
        font-size: 12px;
        letter-spacing: 0.02em;
        text-transform: uppercase;
        color: #334155;
      }
      .muted { color: var(--muted); }
      .wrap { overflow-wrap: anywhere; }
      .metrics { display: grid; gap: 10px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); }
      @media screen and (max-width: 960px) {
        body { padding: 12px; }
        .hero, .card { padding: 14px; }
        .hero h1 { font-size: 22px; }
        .hero p { font-size: 14px; line-height: 1.45; }
        .card p { font-size: 14px; line-height: 1.45; }
        table, tbody { display: block; }
        thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
        tr { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
        tr + tr { margin-top: 12px; }
        td { display: block; border: none; font-size: 15px; font-weight: 600; }
        td:nth-child(-n+2) { background: #eff6ff; }
        td:nth-child(n+5) { border-top: 1px solid var(--line); }
        td::before { display: block; font-size: 12px; font-weight: 500; color: var(--muted); margin-bottom: 4px; }
        td:nth-child(1)::before { content: "Completed"; }
        td:nth-child(2)::before { content: "Room"; }
        td:nth-child(3):not([colspan])::before { content: "Communication"; }
        td:nth-child(4)::before { content: "Medical decision making"; }
        td:nth-child(5)::before { content: "Information gathering"; }
        td:nth-child(6)::before { content: "Closed-loop communication"; }
        td:nth-child(7)::before { content: "Efficiency deduction"; }
        td:nth-child(8)::before { content: "Orders and monitoring"; }
        td:nth-child(9)::before { content: "Clinical reasoning"; }
        td:nth-child(10)::before { content: "Safety deduction"; }
        td[colspan] { grid-column: 1 / -1; }
      }
      @media print {
        body { padding: 0; background: white; }
        .hero, .card { color: black; background: white; padding: 8px; }
        .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        .metric, tr { break-inside: avoid; }
        h2 { break-after: avoid; }
        th, td { padding: 4px; font-size: 10px; }
      }
    </style>
  </head>
  <body>
    <div class="wrap">
      <section class="hero">
        <h1>Aggregate Student Feedback</h1>
        <p>${escapeHtml(studentName)} · Cases with completed feedback: ${completedCaseCount}</p>
        ${assignments.length || saved.length ? '<p>Communication and medical decision making (MDM) are each scored out of 5. A dash means no score was recorded.</p>' : ''}
      </section>

      <section class="card">
        <h2>Aggregate Subsection Averages</h2>
        ${observed.length ? `<div class="metrics">${observed
          .map(
            (metric) => `<article class="metric">
              <h3>${escapeHtml(metric.label)}</h3>
              <div class="metric-meta">
                Raw average: ${metric.average == null ? '--' : metric.average.toFixed(2)} · Rounded rubric score: ${scoreText(metric.roundedScore)} · Cases used: ${metric.count}
              </div>
              <p>${escapeHtml(metric.feedback)}</p>
            </article>`,
          )
          .join('')}</div>` : '<p class="muted">No subsection scores are available yet.</p>'}
      </section>

      ${completedCaseCount ? `<section class="card">
        <h2>Individual Case Scores</h2>
        <table>
          <thead>
            <tr>
              <th>Completed</th>
              <th>Room</th>
              <th>Comm</th>
              <th>MDM</th>
              <th>Info</th>
              <th>Responsive</th>
              <th>Efficiency</th>
              <th>Labs/Orders</th>
              <th>Thought Process</th>
              <th>Safety</th>
            </tr>
          </thead>
          <tbody>
            ${assignments
              .map((assignment) => {
                const identity = identityCells(assignment);
                if (unscored(assignment)) {
                  return `<tr>${identity}<td colspan="8">Not scored</td></tr>`;
                }
                const info = getNestedScore(assignment.communication_breakdown, 'focused_information_gathering', 'information_sharing');
                const responsive = getNestedScore(assignment.communication_breakdown, 'closed_loop_team_communication', 'responsive_communication');
                const efficiency = getNestedScore(assignment.communication_breakdown, 'efficiency_deduction');
                const labs = getNestedScore(assignment.mdm_breakdown, 'orders_monitoring_quality', 'labs_orders_quality');
                const thought = getNestedScore(assignment.mdm_breakdown, 'clinical_reasoning_documentation', 'note_thought_process');
                const safety = getNestedScore(assignment.mdm_breakdown, 'safety_deduction');

                return `<tr>
                  ${identity}
                  <td>${scoreText(assignment.communication_score)}</td>
                  <td>${scoreText(assignment.mdm_score)}</td>
                  <td>${scoreText(info)}</td>
                  <td>${scoreText(responsive)}</td>
                  <td>${scoreText(efficiency)}</td>
                  <td>${scoreText(labs)}</td>
                  <td>${scoreText(thought)}</td>
                  <td>${scoreText(safety)}</td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
        <p class="muted">Includes released classroom cases with completed feedback. Unscored attempts are excluded from averages.</p>
      </section>` : ''}
      ${saved.length ? `<section class="card">
        <h2>Other saved scores</h2>
        <p>These cases have saved scores, but feedback is incomplete. The averages above exclude them.</p>
        <table>
          <thead><tr><th>Completed</th><th>Room</th><th>Comm</th><th>MDM</th></tr></thead>
          <tbody>${saved.map(row => `<tr>${identityCells(row)}
            <td>${scoreText(row.communication_score)}</td>
            <td>${scoreText(row.mdm_score)}</td></tr>`).join('')}</tbody>
        </table>
      </section>` : ''}
    </div>
  </body>
</html>`;
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'Method not allowed' }), {
      status: 405,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const authHeader = req.headers.get('Authorization');

    if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
      throw new Error('Missing required Supabase environment variables');
    }

    if (!authHeader) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: {
        headers: {
          Authorization: authHeader,
        },
      },
    });

    const {
      data: { user },
      error: userError,
    } = await userClient.auth.getUser();

    if (userError || !user) {
      return new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey);

    const { data: profile, error: profileError } = await serviceClient
      .from('profiles')
      .select('full_name, role')
      .eq('id', user.id)
      .single();

    if (profileError || !profile || !allowedRoles.has(profile.role)) {
      return new Response(JSON.stringify({ error: 'Forbidden' }), {
        status: 403,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const assignments: AssignmentRow[] = [];
    const seen = new Set<string>();
    const now = new Date().toISOString();
    let total: number | undefined;
    do {
      const { data, count, error } = await serviceClient
        .from('student_room_assignments')
        .select(`
          id, completed_at, status, feedback_status, technical_incomplete,
          communication_score, mdm_score, communication_breakdown, mdm_breakdown,
          saved_number:scenario_baseline->>room_number, room:room_id(room_number)
        `, { count: 'exact' })
        .eq('student_id', user.id)
        .eq('status', 'completed')
        .or('feedback_status.eq.completed,communication_score.not.is.null,mdm_score.not.is.null')
        .eq('is_sandbox', false)
        .or('effective_date.is.null,effective_date.lte.' + now)
        .order('completed_at', { ascending: false })
        .order('id', { ascending: false })
        .range(assignments.length, assignments.length + 249);

      if (error || !data || count == null) throw new Error('Feedback unavailable');
      total ??= count;
      if (count !== total || assignments.length + data.length > total || (!data.length && assignments.length < total)) {
        throw new Error('Feedback list changed');
      }
      for (const row of data as unknown as AssignmentRow[]) {
        if (seen.has(row.id)) throw new Error('Duplicate feedback row');
        seen.add(row.id);
        assignments.push(row);
      }
    } while (assignments.length < total);
    const permitted = await eligibleRows(assignments,ids=>serviceClient.rpc('study_report_ids',{p_ids:ids}));
    const completed = permitted.filter(row => row.feedback_status === 'completed');
    const saved = permitted.filter(row => row.feedback_status !== 'completed' && hasScore(row));
    const aggregates = buildAggregateMetrics(completed.filter(row => !unscored(row)));
    const studentName = profile.full_name?.trim() || user.email || 'Student';

    const html = buildHtml(studentName, completed, aggregates, saved);
    const fileSafeName = studentName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'student';

    return new Response(html, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="${fileSafeName}-aggregate-feedback.html"`,
      },
    });
  } catch (error) {
    console.error('student-feedback-export error', error);
    return new Response(
      JSON.stringify({ error: 'Unable to export feedback. Please retry.' }),
      {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      },
    );
  }
});
