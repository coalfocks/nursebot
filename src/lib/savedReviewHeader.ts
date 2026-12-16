import { FOCUSED_CASE_KEY_VERSION } from '../../supabase/functions/_shared/feedback-contract';

export const asArray = <T,>(value: unknown): T[] => Array.isArray(value) ? value as T[] : [];
export const nonEmpty = (value: unknown, keepEntriesIntact = false): string[] => {
  // Saved comments are {text, evidence_event_ids} objects; read their text so the preview matches the sheet.
  const raw = asArray<unknown>(value)
    .map((item) => typeof item === 'string' ? item : item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string' ? (item as { text: string }).text : null)
    .filter((item): item is string => Boolean(item && item.trim().length > 0));
  const blocked = /reveal this goal only in post-case feedback|do not disclose the target diagnosis|do not reveal .*goal|review the evidence-linked strengths|you are evaluating|after the simulation, you should be able to|goals of (?:this )?case|target diagnosis\s*[—:-]/i;
  const cleaned: string[] = [];
  for (const entry of raw) {
    const parts = (keepEntriesIntact ? [entry] : entry.split(/(?<=[.!?])\s+/)).map((part) => part
      .replace(/reveal this goal only in post-case feedback\.?/gi, '')
      .replace(/do not disclose the target diagnosis or goals through nurse or patient conversation before case completion\.?/gi, '')
      .replace(/review the evidence-linked strengths and next steps below\.?/gi, '')
      .replace(/\s+/g, ' ').trim())
      .filter((part) => part.length >= 12 && (keepEntriesIntact || part.length <= 220) && !blocked.test(part));
    cleaned.push(...parts);
  }
  return Array.from(new Set(cleaned)).slice(0, 5);
};
export const sanitizeSimulationText = (value: string) => value
  .replace(/\bphysical examination\b/gi, 'simulated bedside interaction')
  .replace(/\bphysical exam\b/gi, 'simulated bedside interaction')
  .replace(/\bexamined the patient\b/gi, 'assessed the patient in the simulation')
  .replace(/\bexamined\b/gi, 'assessed in the simulation')
  .replace(/\bphysical findings?\b/gi, 'recorded simulated bedside findings')
  .replace(/documented specific bedside signs/gi, (match) => match[0] === match[0].toUpperCase()
    ? 'Recorded learner-reported simulated bedside findings'
    : 'recorded learner-reported simulated bedside findings')
  .replace(/structured bedside action/gi, 'learner-recorded simulated bedside/team action');
export const firstText = (...values: unknown[]) => { const value = values.find((item): item is string => typeof item === 'string' && item.trim().length > 0) ?? ''; return sanitizeSimulationText(value); };
export const removeDiagnosisGoal = (goal: string, diagnosis: string) => {
  const normalizedGoal = goal.replace(/[.!?]+$/, '').trim().toLowerCase();
  const normalizedDiagnosis = diagnosis.replace(/[.!?]+$/, '').trim().toLowerCase();
  return normalizedDiagnosis && (
    normalizedGoal === normalizedDiagnosis ||
    normalizedGoal === `recognize ${normalizedDiagnosis}` ||
    normalizedGoal === `name ${normalizedDiagnosis}`
  ) ? null : goal;
};

export const readDebriefCaseGoals = (
  debrief: { case_goals?: unknown; case_key_version?: unknown },
  roomDiagnosis: string,
) => {
  const focused = debrief.case_key_version === FOCUSED_CASE_KEY_VERSION;
  const entries = nonEmpty(debrief.case_goals, focused);
  const savedDiagnosis = focused ? entries[0]?.match(/^Recognize (.+)\.$/)?.[1] : undefined;
  const diagnosis = firstText(savedDiagnosis, roomDiagnosis);
  const goals = entries
    .map((goal) => removeDiagnosisGoal(goal, savedDiagnosis ?? diagnosis))
    .filter((goal): goal is string => Boolean(goal));
  if (focused && goals[0]?.startsWith('MDM — ')) {
    goals[0] = goals[0].slice('MDM — '.length);
  }
  return { diagnosis, goals };
};
export function savedReviewHeader(debrief: {case_goals?: unknown; case_key_version?: unknown}, fallback='') {
  const {diagnosis,goals} = readDebriefCaseGoals(debrief, fallback);
  const focused=debrief.case_key_version === FOCUSED_CASE_KEY_VERSION;
  const orderPriority=focused && /^(?:Required orders[.] |No (?:routine |new ))/.test(goals[0] ?? '') ? goals[0] : undefined;
  return { focused, diagnosis, orderPriority, goals: orderPriority ? goals.slice(1) : goals };
}

export const conciseEfficiencyRationale = (value: unknown, score: unknown) => {
  const text = firstText(value);
  const legacy = /message count and timing are not scored|no case-specific efficiency deduction/i.test(text);
  if (!text || legacy) return typeof score === 'number' && score < 0
    ? 'Unnecessary or repetitive communication was observed.'
    : 'No case-specific efficiency deduction.';
  return text.replace(/^(no case-specific efficiency deduction\s*;?\s*)+/i, '').replace(/\.{2,}/g, '.').trim() || 'No case-specific efficiency deduction.';
};
