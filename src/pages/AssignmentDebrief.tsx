import { ClinicalTags } from '../components/ClinicalTags';
import { withTimeout } from '../lib/asyncTimeout';
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Printer, ShieldAlert } from 'lucide-react';
import Navbar from '../components/Navbar';
import { supabase } from '../lib/supabase';
import { useAuthStore } from '../stores/authStore';
import { UNGRADED_TITLE, savedFeedbackState } from '../lib/feedbackDisplay';

import { mapFeedbackSheet, FEEDBACK_SHEET_LABELS, type FeedbackSheetModel } from '../lib/feedbackSheet';
import { asArray, firstText, sanitizeSimulationText, savedReviewHeader, FOCUSED_CASE_KEY_VERSION } from '../lib/savedReviewHeader';

type Evidence = { event_id?: string; id?: string; label?: string; occurred_at?: string };
type GrowthArea = { title?: string; case_goal?: string; practice_example?: string; example?: string; evidence?: Evidence[] };

// Historical JSON may contain partial entries. Keep good observations even if a sibling is unusable.
function readGrowthAreas(value: unknown): GrowthArea[] {
  return asArray<GrowthArea | null>(value).flatMap(area => {
    if (!area || !firstText(area.title, area.practice_example, area.example)) return [];
    const evidence = asArray<Evidence | null>(area.evidence).flatMap(item => {
      if (!item) return [];
      const label = firstText(item.label);
      const time = typeof item.occurred_at === 'string' ? Date.parse(item.occurred_at) : NaN;
      if (!label && !Number.isFinite(time)) return [];
      return [{
        event_id: firstText(item.event_id, item.id),
        label: label || 'Observed post-page evidence',
        occurred_at: Number.isFinite(time) ? item.occurred_at : undefined,
      }];
    });
    return [{ ...area, case_goal: firstText(area.case_goal), evidence }];
  });
}

const formatEvidence = (item: Evidence) => item.occurred_at
  ? `${item.label} — ${new Date(item.occurred_at).toLocaleString()}` : item.label;

type Comments = Pick<FeedbackSheetModel, 'strengths' | 'improvements' | 'commentError'>;

function SavedComments({ comments, print = false }: { comments: Comments; print?: boolean }) {
  const section = (title: string, items: string[]) => items.length > 0 && (
    <section className={print ? 'print-strengths' : 'mt-6 rounded-lg border bg-white p-5 shadow-sm'}>
      <h2 className="font-semibold">{title}</h2>
      <ul className={print ? undefined : 'mt-2 list-disc space-y-1 pl-5 text-sm'}>
        {items.map((item, index) => <li key={index}>{sanitizeSimulationText(item)}</li>)}
      </ul>
    </section>
  );
  return <>
    {comments.commentError && <p className="mt-3 text-sm">{FEEDBACK_SHEET_LABELS.commentError}. Your saved scores are unchanged.</p>}
    {section('Most important strengths', comments.strengths)}
    {section(FEEDBACK_SHEET_LABELS.improvements, comments.improvements)}
  </>;
}

const scoreCard = (label: string, score: unknown, breakdown: Array<{ label: string; value: unknown; feedback: unknown }>) => (
  <section className="rounded-lg border bg-white p-5 shadow-sm" aria-labelledby={`${label}-heading`}>
    <div className="flex items-baseline justify-between"><h2 id={`${label}-heading`} className="font-semibold text-gray-900">{label}</h2><span className="text-3xl font-bold text-blue-700">{typeof score === 'number' ? `${score}/5` : '—'}</span></div>
    <div className="mt-4 space-y-3">{breakdown.map((item) => <div key={item.label}><div className="flex justify-between text-sm font-medium"><span>{item.label}</span><span>{typeof item.value === 'number' ? `${item.value}` : 'Not observed'}</span></div><p className="mt-1 text-sm text-gray-600">{sanitizeSimulationText(String(item.feedback || 'Insufficient evidence.'))}</p></div>)}</div>
  </section>
);

function OrderPriority({ text }: { text?: string }) {
  if (!text) return null;
  const required = text.startsWith('Required orders. ');
  return (
    <section className="order-priority break-words mt-3 rounded-md border-l-4 border-teal-600 bg-teal-50 px-4 py-3 text-teal-950">
      <h2 className="font-semibold">{required ? 'Required orders' : 'Order guidance'}</h2>
      <p className="mt-1 text-sm leading-6">{required ? text.slice('Required orders. '.length) : text}</p>
    </section>
  );
}

type Breakdown = Partial<Record<string, { score?: number | null; feedback?: string; not_scored_reason?: string }>>;
type ReviewRoom = { room_number?: string; expected_diagnosis?: string; target_diagnosis?: string };
type SavedReview = {
  id: string;
  student_id: string;
  completed_at?: string | null;
  grade?: number | null;
  scoring_start_at?: string;
  feedback_status?: string | null;
  technical_incomplete?: boolean;
  feedback_debrief?: { case_key_version?: string; case_goals?: unknown; growth_areas?: unknown; strengths?: unknown };
  room?: ReviewRoom;
  scenario_baseline?: ReviewRoom;
  communication_score?: number | null;
  clinical_reasoning_score?: number | null;
  mdm_score?: number | null;
  communication_breakdown?: Breakdown;
  clinical_reasoning_breakdown?: Breakdown;
  mdm_breakdown?: Breakdown;
  safety_result?: { level?: string; action?: string; rationale?: string };
};
type Teaching = { title: string; paragraphs: string[] };

async function readTeaching(id: string): Promise<Teaching | null> {
  try {
    const { data, error } = await withTimeout(supabase.rpc('get_completed_assignment_teaching', {
      p_assignment_id: id,
    }), 'Case goals', 5000);
    const row = !error && Array.isArray(data) && data.length === 1 ? data[0] : null;
    if (row && row.assignment_id === id && typeof row.title === 'string' && row.title.trim()
      && Array.isArray(row.paragraphs) && row.paragraphs.length > 0
      && row.paragraphs.every((s: unknown) => typeof s === 'string' && s.trim())) {
      return { title: row.title, paragraphs: row.paragraphs };
    }
  } catch {
    // Preserve access to the saved review if the additional teaching text is unavailable.
  }
  return null;
}

function TeachingText({ teaching }: { teaching: Teaching }) {
  return <div data-post-case="assigned" className="mt-2 space-y-2 text-sm text-gray-800">
    <p><strong>{teaching.title}</strong></p>
    {teaching.paragraphs.map((text, index) => <p key={index}>{text}</p>)}
  </div>;
}

type SheetProps = {
  teaching: Teaching | null;
  assignment: SavedReview;
  ungraded: string | null;
  orderPriority?: string;
  comm: Breakdown;
  mdm: Breakdown;
  growthAreas: GrowthArea[];
  goals: string[];
  comments: Comments;
  caseLabel: string;
  tags: string[];
  diagnosis: string;
};

function CompletionTime({ at }: { at?: string | null }) {
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  const formatted = new Date(at).toLocaleString(undefined, {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  return <time dateTime={at} className="mt-1 block text-sm text-gray-600 print:text-xs">Completed {formatted}</time>;
}

function PrintSheet({ teaching, tags, ungraded, orderPriority, assignment, comm, mdm, growthAreas, goals, comments, caseLabel, diagnosis }: SheetProps) {
  const growth = growthAreas[0];
  // The ungraded explanation must survive print: the on-screen alert sits in a print:hidden block, so the sheet carries its own copy.
  if (ungraded) return <article id="feedback-print-sheet" className="print-sheet">
    <header className="print-sheet-header"><h1>{caseLabel}</h1><CompletionTime at={assignment.completed_at} /></header>
    <section className="print-ungraded" data-feedback-state="ungraded">
      <h2>{UNGRADED_TITLE}</h2><p>{ungraded}</p><p>Not scored</p>
    </section>
  </article>;
  return <article id="feedback-print-sheet" className="print-sheet">
    <header className="print-sheet-header"><p className="print-kicker">Formative feedback · attempt-specific debrief</p><h1>{caseLabel || 'Formative feedback'}</h1><CompletionTime at={assignment.completed_at} />{diagnosis && <p><b>Target diagnosis:</b> {diagnosis}</p>}<ClinicalTags labels={tags} className="mt-2" /></header>
    <OrderPriority text={orderPriority} />
    <section className={teaching ? 'print-teaching' : 'print-goals'}><h2>Case goals</h2>{teaching ? <TeachingText teaching={teaching} /> : goals.length > 0 ? <ul>{goals.slice(0, 4).map((goal: string) => <li key={goal}>{goal}</li>)}</ul> : <p>No case-specific goals recorded.</p>}</section>
    <div className="print-score-grid"><div className="print-score"><h2>Communication <strong>{typeof assignment.communication_score === 'number' ? `${assignment.communication_score}/5` : 'Not scored'}</strong></h2><p><b>Focused information gathering (0–2):</b> {comm.focused_information_gathering?.score ?? 'Not scored'} — {firstText(comm.focused_information_gathering?.not_scored_reason, comm.focused_information_gathering?.feedback, 'Insufficient evidence.')}</p><p><b>Closed-loop team communication (0–3):</b> {comm.closed_loop_team_communication?.score ?? 'Not scored'} — {firstText(comm.closed_loop_team_communication?.not_scored_reason, comm.closed_loop_team_communication?.feedback, 'Insufficient evidence.')}</p><p><b>Efficiency deduction (−2–0):</b> {comm.efficiency_deduction?.score ?? 'Not scored'} — {firstText(comm.efficiency_deduction?.not_scored_reason, comm.efficiency_deduction?.feedback, 'Not assessed.')}</p></div><div className="print-score"><h2>Clinical Reasoning <strong>{typeof (assignment.clinical_reasoning_score ?? assignment.mdm_score) === 'number' ? `${assignment.clinical_reasoning_score ?? assignment.mdm_score}/5` : 'Not scored'}</strong></h2><p><b>Orders/monitoring quality (0–3):</b> {mdm.orders_monitoring_quality?.score ?? 'Not scored'} — {firstText(mdm.orders_monitoring_quality?.not_scored_reason, mdm.orders_monitoring_quality?.feedback, 'Insufficient evidence.')}</p><p><b>Clinical reasoning/documentation (0–2):</b> {mdm.clinical_reasoning_documentation?.score ?? 'Not scored'} — {firstText(mdm.clinical_reasoning_documentation?.not_scored_reason, mdm.clinical_reasoning_documentation?.feedback, 'Insufficient evidence.')}</p><p><b>Safety deduction (0, −1, −2):</b> {mdm.safety_deduction?.score ?? 'Not scored'} — {firstText(mdm.safety_deduction?.not_scored_reason, mdm.safety_deduction?.feedback, 'Safety review not assessed.')}</p></div></div>
    {assignment.safety_result?.level && assignment.safety_result.level !== 'none' && <section className="print-safety"><h2>Safety result: {assignment.safety_result.level}</h2><p>{assignment.safety_result.rationale || assignment.safety_result.action || 'Safety concern observed.'}</p></section>}

    <SavedComments comments={comments} print />
    {growth && <section className="print-growth"><h2>Priority growth target</h2><p><b>{firstText(growth.title, 'Next practice focus')}</b>{growth.case_goal ? ` — ${growth.case_goal}` : ''}</p><p>{firstText(growth.practice_example, growth.example) || 'No case-specific practice example recorded.'}</p>{asArray<Evidence>(growth.evidence).slice(0, 1).map((item) => <p key={item.event_id || formatEvidence(item)} className="print-evidence"><b>Observed evidence:</b> {formatEvidence(item)}</p>)}</section>}
  </article>;
}

export default function AssignmentDebrief() {
  const { assignmentId } = useParams<{ assignmentId: string }>(); const { user } = useAuthStore(); const navigate = useNavigate();
  const [assignment, setAssignment] = useState<SavedReview | null>(null); const [loading, setLoading] = useState(true); const [printStatus, setPrintStatus] = useState('');
  const printMode = new URLSearchParams(useLocation().search).get('print') === '1';
  const [readError, setReadError] = useState(false);
  const [reload, setReload] = useState(0);
  const ownerId = user?.id;
  const [topicResult, setTopicResult] = useState<{ review: SavedReview; labels: string[]; teaching: Teaching | null } | null>(null);
  // Tie optional labels to the exact loaded review. Never share them across a route or account change.
  const state = assignment ? savedFeedbackState(assignment) : null;
  const tagReview = assignment && assignmentId === assignment.id && ownerId === assignment.student_id
    && state?.review && !state.ungraded ? assignment : null;
  const teaching = topicResult && topicResult.review === tagReview ? topicResult.teaching : null;
  const tagsPending = !!tagReview && topicResult?.review !== tagReview;
  const tags = topicResult && topicResult.review === tagReview ? topicResult.labels : [];
  useEffect(() => {
    if (!tagReview) return;
    let current = true;
    const loadTags = async () => {
      let labels: string[] = [];
      try {
        const { data, error } = await withTimeout(supabase.rpc('get_completed_assignment_clinical_tags', {
          p_assignment_id: tagReview.id,
        }), 'Clinical tags', 5000);
        if (!error && Array.isArray(data) && data.every(label => typeof label === 'string')) labels = data;
      } catch {
        // A missing or delayed optional service must never hide a saved grade or block printing.
      }
      return labels;
    };
    void Promise.all([loadTags(), readTeaching(tagReview.id)]).then(([labels, teaching]) => {
      if (current) setTopicResult({ review: tagReview, labels, teaching });
    });
    return () => { current = false; };
  }, [tagReview]);
  useEffect(() => {
    if (!ownerId || !assignmentId) return;
    let current = true;
    setLoading(true);
    setReadError(false);
    setAssignment(null);
    setPrintStatus('');
    const failed = () => {
      if (!current) return;
      current = false;
      setReadError(true);
    };
    const timeout = window.setTimeout(failed, 15000);
    const load = async () => {
      try {
        const { data, error, status } = await supabase.from('student_room_assignments')
          .select('*, room:room_id (*)').eq('id', assignmentId).eq('student_id', ownerId).eq('status', 'completed').single();
        if (!current) return;
        if (error && error.code !== 'PGRST116' && status !== 401 && status !== 403) return failed();
        if (error || !data || data.id !== assignmentId || data.student_id !== ownerId || data.status !== 'completed') {
          navigate('/assignments', { replace: true });
          return;
        }
        setAssignment(data as unknown as SavedReview);
        setLoading(false);
      } catch { failed(); }
      finally { window.clearTimeout(timeout); }
    };
    void load();
    return () => { current = false; window.clearTimeout(timeout); };
  }, [assignmentId, ownerId, navigate, reload]);
  if (readError) return <><Navbar /><main className="mx-auto max-w-4xl p-8">
    <p role="alert">We couldn’t load your saved feedback. Your scores are unchanged.</p>
    <button type="button" className="mr-4 underline" onClick={() => setReload(n => n + 1)}>Reload saved feedback</button>
    <button type="button" onClick={() => navigate('/assignments')}>Back to assignments</button>
  </main></>;
  if (loading || !assignment || assignment.student_id !== ownerId || assignment.id !== assignmentId)
    return <><Navbar /><main className="mx-auto max-w-4xl p-8">Loading feedback…</main></>;
  const { review: hasReview, ungraded, gradeOnly } = savedFeedbackState(assignment);
  if (!hasReview) {
    const message = gradeOnly
      ? 'The saved grade has no detailed review.'
      : assignment.feedback_status === 'failed'
        ? 'Feedback is unavailable. Return to the case to check the retry status.'
        : assignment.feedback_status === 'completed'
          ? 'No detailed feedback is saved for this attempt.'
          : 'Your feedback is not ready yet.';
    return <main className="mx-auto max-w-4xl p-8">
      <p role="status">{message}</p>
      {gradeOnly && typeof assignment.grade === 'number' && <p>Saved grade: {assignment.grade}</p>}
      <button type="button" onClick={() => navigate('/assignment/' + assignmentId)}>Back to completed case</button>
    </main>;
  }
  const debrief = assignment.feedback_debrief ?? {}; const comm = assignment.communication_breakdown ?? {}; const mdm = assignment.clinical_reasoning_breakdown ?? assignment.mdm_breakdown ?? {};
  const room = assignment.room ?? {};
  const pinned = assignment.scenario_baseline;
  // Do not hide a real persisted score (including zero) if a later status flag is stale.
  // Prefer the saved key, then the scenario that was assigned. Never borrow
  // a new answer for an unscored attempt or a focused key without a diagnosis.
  const fallback = firstText(pinned?.expected_diagnosis, pinned?.target_diagnosis,
    !pinned && debrief.case_key_version !== FOCUSED_CASE_KEY_VERSION ? firstText(room.target_diagnosis, room.expected_diagnosis) : '');
  const { diagnosis: savedDiagnosis, goals, orderPriority: savedOrderPriority } = ungraded
    ? { diagnosis: '', goals: [] as string[], orderPriority: undefined }
    : savedReviewHeader(debrief, fallback);
  const diagnosis = teaching || tagsPending ? '' : savedDiagnosis;
  const orderPriority = teaching || tagsPending ? undefined : savedOrderPriority;
  // Use the same assignment snapshot as the case card and transcript.
  const savedNumber = typeof pinned?.room_number === 'string' ? pinned.room_number.trim() : '';
  const roomNumber = savedNumber || room.room_number;
  const caseLabel = roomNumber ? `Room ${roomNumber}` : 'Formative feedback';
  const comments = mapFeedbackSheet(assignment);
  const growthAreas = readGrowthAreas(debrief.growth_areas);

  const handlePrint = () => { const previousTitle = document.title; document.title = 'Formative feedback'; setPrintStatus('Print dialog requested. If it does not appear, use Open print-ready view.'); window.requestAnimationFrame(() => { window.print(); window.setTimeout(() => { document.title = previousTitle; }, 1000); }); };
  const openPrintReadyView = () => navigate({ search: '?print=1' });
  if (printMode) return <div className="print-mode min-h-screen bg-white"><main id="feedback-print-root" className="mx-auto max-w-5xl p-4"><div className="print-toolbar mb-3 flex items-center gap-3"><button type="button" disabled={tagsPending} onClick={() => window.print()} className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">Print / Save as PDF</button><a href={`/assignment/${assignmentId}/feedback`} className="text-sm text-gray-600">Back to feedback</a></div>{tagsPending && <p role="status">Loading case goals and clinical tags…</p>}<PrintSheet teaching={teaching} tags={tags} ungraded={ungraded} orderPriority={orderPriority} assignment={assignment} comm={comm} mdm={mdm} growthAreas={growthAreas} goals={tagsPending ? [] : goals} comments={comments} caseLabel={caseLabel} diagnosis={diagnosis} /></main><style>{printStyles}</style></div>;
  return <div className="min-h-screen bg-gray-50"><Navbar /><main id="feedback-print-root" className="mx-auto max-w-5xl space-y-6 p-6 print:p-0">
    <div className="print-toolbar flex items-center justify-between print:hidden"><button onClick={() => navigate(`/assignment/${assignmentId}`)} className="inline-flex items-center text-sm text-gray-600"><ArrowLeft className="mr-2 h-4 w-4" />Back to completed case</button><div className="flex items-center gap-2"><button type="button" aria-label="Print feedback" disabled={tagsPending} onClick={handlePrint} className="inline-flex items-center rounded border bg-white px-3 py-2 text-sm"><Printer className="mr-2 h-4 w-4" />Print feedback</button><button type="button" onClick={openPrintReadyView} className="rounded border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-800">Open print-ready view</button></div></div>
    {tagsPending && <p role="status" className="print:hidden">Loading case goals and clinical tags…</p>}
    {printStatus && <p role="status" aria-live="polite" className="print:hidden rounded border border-blue-200 bg-blue-50 px-3 py-2 text-sm text-blue-900">{printStatus}</p>}
    <div className="print:hidden"><header><p className="text-sm font-medium text-blue-700">Formative debrief</p><h1 className="mt-1 text-3xl font-bold text-gray-900">{caseLabel}</h1><CompletionTime at={assignment.completed_at} />{diagnosis && <p className="mt-1 text-lg text-gray-700"><b>Target diagnosis:</b> {diagnosis}</p>}<ClinicalTags labels={tags} className="mt-2" /></header>
    <OrderPriority text={orderPriority} />
    {ungraded ? <div role="alert" data-feedback-state="ungraded" className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-900"><p className="font-semibold">{UNGRADED_TITLE}</p><p className="mt-1">{ungraded}</p></div> : <>
    <section className="mt-6 rounded-lg border bg-white p-5 shadow-sm"><h2 className="font-semibold">Case goals</h2>{teaching ? <TeachingText teaching={teaching} /> : !tagsPending && goals.length > 0 && <ul className="mt-2 list-disc pl-5 text-sm text-gray-700">{goals.map((goal) => <li key={goal}>{goal}</li>)}</ul>}{assignment.scoring_start_at && <p className="mt-3 text-xs text-gray-500">Scoring begins with the first nurse page at {new Date(assignment.scoring_start_at).toLocaleString()}.</p>}</section><div className="mt-6 grid gap-6 md:grid-cols-2">{scoreCard('Communication', assignment.communication_score, [{ label: 'Focused Information Gathering (0–2)', value: comm.focused_information_gathering?.score, feedback: firstText(comm.focused_information_gathering?.not_scored_reason, comm.focused_information_gathering?.feedback) }, { label: 'Closed-Loop Team Communication (0–3)', value: comm.closed_loop_team_communication?.score, feedback: firstText(comm.closed_loop_team_communication?.not_scored_reason, comm.closed_loop_team_communication?.feedback) }, { label: 'Efficiency Deduction (−2–0)', value: comm.efficiency_deduction?.score, feedback: firstText(comm.efficiency_deduction?.not_scored_reason, comm.efficiency_deduction?.feedback) }])}{scoreCard('Clinical Reasoning', assignment.clinical_reasoning_score ?? assignment.mdm_score, [{ label: 'Orders/Monitoring Quality (0–3)', value: mdm.orders_monitoring_quality?.score, feedback: firstText(mdm.orders_monitoring_quality?.not_scored_reason, mdm.orders_monitoring_quality?.feedback) }, { label: 'Clinical Reasoning/Documentation (0–2)', value: mdm.clinical_reasoning_documentation?.score, feedback: firstText(mdm.clinical_reasoning_documentation?.not_scored_reason, mdm.clinical_reasoning_documentation?.feedback) }, { label: 'Safety Deduction (0, −1, −2)', value: mdm.safety_deduction?.score, feedback: firstText(mdm.safety_deduction?.not_scored_reason, mdm.safety_deduction?.feedback) }])}</div>{assignment.safety_result?.level && assignment.safety_result.level !== 'none' && <section className="mt-6 rounded-lg border bg-white p-5 shadow-sm"><h2 className="flex items-center font-semibold"><ShieldAlert className="mr-2 h-5 w-5 text-amber-600" />Separate safety result</h2><p className="mt-2 text-sm font-medium">{assignment.safety_result.level}</p><p className="mt-1 text-sm text-gray-700">{assignment.safety_result.rationale || assignment.safety_result.action}</p></section>}<SavedComments comments={comments} />{growthAreas.length > 0 && <section className="mt-6 rounded-lg border border-amber-200 bg-amber-50 p-5 shadow-sm"><h2 className="font-semibold text-amber-950">Priority growth target</h2>{(() => { const area = growthAreas[0]; return <div className="mt-3 text-sm text-amber-950"><p className="font-medium">{firstText(area.title, 'Case-specific practice focus')}</p>{area.case_goal && <p className="mt-1"><b>Case goal:</b> {area.case_goal}</p>}<p className="mt-1"><b>Try next time:</b> {firstText(area.practice_example, area.example)}</p>{asArray<Evidence>(area.evidence).length > 0 && <details className="mt-2"><summary className="cursor-pointer text-xs font-medium">Show observed evidence</summary><ul className="mt-1 list-disc pl-5 text-xs">{asArray<Evidence>(area.evidence).slice(0, 3).map((item) => <li key={item.event_id || formatEvidence(item)}>{formatEvidence(item)}</li>)}</ul></details>}</div>; })()}</section>}</>}</div>
    <PrintSheet teaching={teaching} tags={tags} ungraded={ungraded} orderPriority={orderPriority} assignment={assignment} comm={comm} mdm={mdm} growthAreas={growthAreas} goals={tagsPending ? [] : goals} comments={comments} caseLabel={caseLabel} diagnosis={diagnosis} />
  </main></div>;
}

const printStyles = `.order-priority{overflow-wrap:anywhere;break-inside:avoid;border-left:3px solid #0d766d;padding:3pt 6pt;margin:4pt 0;background:#f0fdfa;color:#134e4a}.order-priority p{margin:2pt 0}@page{size:Letter;margin:.35in}*{box-sizing:border-box}body{font-family:Arial,sans-serif;color:#111827;background:#fff;margin:0;font-size:9pt;line-height:1.2}.print-toolbar{display:flex;gap:10px;align-items:center;margin:0 0 8pt;color:#4b5563;font-size:8pt}.print-toolbar button{padding:5px 9px;background:#eff6ff;border:1px solid #93c5fd;border-radius:4px}.print-sheet{max-width:7.8in;margin:0 auto}.print-sheet-header{border-bottom:1px solid #9ca3af;padding-bottom:5pt}.print-kicker{text-transform:uppercase;letter-spacing:.06em;font-size:7pt;font-weight:bold;color:#1d4ed8;margin:0}.print-sheet h1{font-size:18pt;line-height:1.05;margin:2pt 0 4pt}.print-sheet h2{font-size:9.5pt;line-height:1.1;margin:0 0 3pt}.print-sheet p{margin:2pt 0}.print-sheet ul{margin:2pt 0;padding-left:14pt}.print-sheet section{border:1px solid #d1d5db;border-radius:4px;padding:5pt;margin-top:5pt;break-inside:avoid}.print-teaching [data-post-case]{font-size:9pt;line-height:1.3;overflow-wrap:anywhere}.print-goals{display:grid;grid-template-columns:1fr 1fr;gap:4pt}.print-goals h2{grid-column:1/-1}.print-goals small{font-size:7pt;color:#4b5563}.print-score-grid{display:grid;grid-template-columns:1fr 1fr;gap:5pt;margin-top:5pt}.print-score{border:1px solid #d1d5db;border-radius:4px;padding:5pt;break-inside:avoid}.print-score h2{display:flex;justify-content:space-between}.print-score h2 strong{font-size:11pt;color:#1d4ed8}.print-score p{font-size:8.5pt}.print-safety{border-color:#f59e0b!important}.print-ungraded{border-color:#f59e0b!important;background:#fffbeb}.print-actions{columns:2;column-gap:10pt}.print-actions h2{column-span:all}.print-actions p{break-inside:avoid}.print-strengths{columns:2}.print-growth{border-color:#f59e0b!important;background:#fffbeb}.print-evidence{font-size:8pt;color:#374151}.print-next-goal{margin-top:5pt;font-size:8pt}@media print{.print-toolbar{display:none}.print-sheet{max-width:none}.print-sheet section{box-shadow:none}}`;
