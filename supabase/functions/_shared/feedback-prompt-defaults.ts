// Code text of the four editable feedback prompts, exactly as generate-feedback sent them before
// prompts became editable. Used when a key has no saved revision (and as the seed text).
// The JSON/evidence output contract that surrounds these in the request stays in generate-feedback.
import { EVALUATION_SYSTEM_PROMPT } from './evaluation-prompts.ts';
import { FEEDBACK_COMMENT_PROMPT } from './feedback-comments.ts';

export const COMMUNICATION_SECTION_INSTRUCTIONS = "COMMUNICATION SECTION: Return communication_breakdown containing focused_information_gathering (0-2), closed_loop_team_communication (0-3), and efficiency_deduction (-2..0). Apply the Communication anchors from the rubric. Return no scores or fields for Medical Decision-Making.";
export const MDM_SECTION_INSTRUCTIONS = "MEDICAL DECISION-MAKING SECTION: Return clinical_reasoning_breakdown containing orders_monitoring_quality (0-3), clinical_reasoning_documentation (0-2), and safety_deduction (0/-1/-2), plus safety_result {level: none|concern|critical|not_assessed, action: string|null, rationale: string|null, evidence_event_ids: string[]}. Also return learning_objectives, strengths, improvements, recommendations, and action_review. Apply the Medical Decision-Making anchors from the rubric. Do not return communication scores or components.";

export const FEEDBACK_PROMPT_DEFAULTS = {
  shared_evaluation: EVALUATION_SYSTEM_PROMPT,
  communication: COMMUNICATION_SECTION_INSTRUCTIONS,
  medical_decision_making: MDM_SECTION_INSTRUCTIONS,
  written_feedback: FEEDBACK_COMMENT_PROMPT,
} as const;
