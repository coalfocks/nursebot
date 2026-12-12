// Shared by the edge function, the Super Admin page and tests. The SQL save RPC enforces the same
// required fields (feedback_prompt_required_tokens in 20261211170000); a test keeps them identical.
export const FEEDBACK_PROMPT_KEYS = ['shared_evaluation', 'communication', 'medical_decision_making', 'written_feedback'] as const;
export type FeedbackPromptKey = (typeof FEEDBACK_PROMPT_KEYS)[number];

export const FEEDBACK_PROMPT_LABELS: Record<FeedbackPromptKey, { title: string; help: string }> = {
  shared_evaluation: { title: 'Shared evaluation instructions', help: 'System instructions sent with both scoring sections (simulation evidence rules and the rubric anchors).' },
  communication: { title: 'Communication', help: 'Instructions for the Communication scoring section.' },
  medical_decision_making: { title: 'Medical Decision-Making', help: 'Instructions for the Medical Decision-Making scoring section, including the safety result.' },
  written_feedback: { title: 'Written feedback', help: 'Instructions for the learner-facing strengths and improvements.' },
};

export const FEEDBACK_PROMPT_REQUIRED_FIELDS: Record<FeedbackPromptKey, string[]> = {
  shared_evaluation: [],
  communication: ['communication_breakdown', 'focused_information_gathering', 'closed_loop_team_communication', 'efficiency_deduction'],
  medical_decision_making: ['clinical_reasoning_breakdown', 'orders_monitoring_quality', 'clinical_reasoning_documentation', 'safety_deduction', 'safety_result'],
  written_feedback: ['strengths', 'improvements', 'evidence_event_ids', 'insufficient_evidence'],
};

export const FEEDBACK_PROMPT_MAX_CHARS = 60000;

export const missingRequiredFields = (key: FeedbackPromptKey, body: string): string[] =>
  FEEDBACK_PROMPT_REQUIRED_FIELDS[key].filter((field) => !body.includes(field));
