import { completeRoster } from './completeRoster';
import { supabase } from './supabase';
import { assignmentStatusLabel } from './assignmentStatus';
import { mapFeedbackSheet } from './feedbackSheet';

type Person = { id: string; full_name: string | null; school_id: string | null; role: string | null };
export type ReportSelection = { profile: Person; assignments: { id: string; school_id: string | null }[] };
type Attempt = {
  id: string; school_id: string | null; student_id: string; status: string | null;
  created_at: string | null; completed_at: string | null; is_sandbox: boolean;
  feedback_status: string | null; technical_incomplete: boolean | null;
  communication_score: number | null; mdm_score: number | null;
  saved_number?: string | null;
  feedback_debrief: unknown; nurse_feedback?: unknown; room: { room_number: string | null } | null;
};
export const isReportScore = (v: number | null): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 5;
function average(values: (number | null)[]) {
  const scores = values.filter((v): v is number => v != null);
  return { n: scores.length, mean: scores.length ? scores.reduce((a,b) => a+b, 0) / scores.length : null };
}

export function reportFor(profile: Person, rows: Attempt[]) {
  const cases = rows.map(row => {
    const done = row.status === 'completed';
    const finalized = done && row.feedback_status === 'completed';
    const communication = done && isReportScore(row.communication_score) ? row.communication_score : null;
    const reasoning = done && isReportScore(row.mdm_score) ? row.mdm_score : null;
    const scored = communication !== null || reasoning !== null;
    const unscored = finalized && row.technical_incomplete && !scored;
    const label = !done ? assignmentStatusLabel(row.status)
      : finalized ? (scored ? 'Completed' : 'No score assigned')
      : row.feedback_status === 'failed' ? 'Feedback unavailable' : 'Feedback pending';
    const date = row.completed_at;
    const sheet = finalized && !unscored ? mapFeedbackSheet(row) : null;
    const number = row.saved_number?.trim() || row.room?.room_number?.trim();
    return {
      id: row.id, room: number ? 'Room ' + number : 'Case unavailable',
      date, done, finalized, label, communication, reasoning,
      strengths: sheet?.strengths ?? [], improvements: sheet?.improvements ?? [],
    };
  });
  // Keep saved scores visible while a review is pending, as in the learner export.
  const reviewed = cases.filter(c=>c.finalized);
  // Prefer repeated observations from different attempts, then the most recent.
  function highlights(field: 'strengths' | 'improvements') {
    const notes = new Map<string,{ text: string; room: string; count: number }>();
    for (const item of cases) {
      const seen = new Set<string>();
      for (const text of item[field]) {
        const key = text.toLowerCase().replace(/\s+/g, ' ');
        if (seen.has(key)) continue;
        seen.add(key);
        const prev = notes.get(key);
        if (prev) prev.count += 1;
        else notes.set(key,{ text, room:item.room, count:1 });
      }
    }
    return Array.from(notes.values()).sort((a,b)=>b.count-a.count).slice(0,3);
  }
  return {
    id:profile.id, name:profile.full_name?.trim() || 'Student', cases,
    completed:cases.filter(c=>c.done).length,
    communication:average(reviewed.map(c=>c.communication)),
    reasoning:average(reviewed.map(c=>c.reasoning)),
    strengths:highlights('strengths'), improvements:highlights('improvements'),
  };
}

export async function readReports(selection: ReportSelection[], signal: AbortSignal) {
  const reports: ReturnType<typeof reportFor>[] = [];
  // Keep each request within one campus. Verify the full set, even when the server caps a page.
  const groups = new Map<string,ReportSelection[]>();
  for (const entry of selection) {
    const { school_id, role } = entry.profile;
    if (!school_id || role !== 'student') throw new Error('Invalid student selection');
    const group = groups.get(school_id) ?? [];
    group.push(entry);
    groups.set(school_id,group);
  }
  for (const [school, group] of groups) {
    for (let i=0; i<group.length; i+=25) {
      const batch = group.slice(i,i+25);
      const ids = batch.map(s=>s.profile.id);
      const rows = await completeRoster<Attempt>((from,through) => supabase.from('student_room_assignments')
        .select('id,student_id,school_id,created_at,completed_at,status,is_sandbox,feedback_status,technical_incomplete,communication_score,mdm_score,feedback_debrief,nurse_feedback,saved_number:scenario_baseline->>room_number,room:room_id(room_number)', { count:'exact' })
        .eq('school_id',school).eq('is_sandbox',false).in('student_id',ids)
        .order('completed_at',{ascending:false,nullsFirst:false}).order('created_at',{ascending:false}).order('id')
        .range(from,through).abortSignal(signal),school,r=>ids.includes(r.student_id) && r.is_sandbox === false,signal);
      for (const { profile, assignments } of batch) {
        const mine = rows.filter(r=>r.student_id===profile.id);
        const expected = new Set(assignments.filter(a=>a.school_id===school).map(a=>a.id));
        if (mine.length!==expected.size || mine.some(a=>!expected.has(a.id))) throw new Error('Assignments changed');
        reports.push(reportFor(profile,mine));
      }
    }
  }
  return reports;
}
