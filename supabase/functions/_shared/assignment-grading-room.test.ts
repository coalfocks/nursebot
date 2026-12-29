import { EVALUATION_SYSTEM_PROMPT } from './evaluation-prompts';
import { describe, expect, it } from 'vitest';
import { assignmentGradingRoom } from './assignment-grading-room';
import { readRoomLeniencyMultiplier, applyLeniencyToEvaluation } from './feedback-leniency';
import { resolveCaseEvaluationKey } from './feedback-contract';
import { canonicalizeEvaluation, safetyConsistencyErrors } from './evaluation-scoring';

describe('frozen grading configuration', () => {
  it.each([['beginner', 1.5], ['intermediate', 1.4], ['advanced', 1.2]])('pins %s at %s after room edits', (difficulty, multiplier) => {
    const snapshot = { difficulty_level: difficulty, emr_context: JSON.stringify({ evaluation: { leniencyMultiplier: multiplier, noteElements: ['Authored criterion'] } }) };
    const room = { nurse_context: 'Live prompt', progress_note: 'Live chart', difficulty_level: 'advanced', emr_context: JSON.stringify({ evaluation: { leniencyMultiplier: 0.75, noteElements: ['Changed later'] } }) };
    const frozen = assignmentGradingRoom(room, snapshot);
    expect(frozen.nurse_context).toBe('Live prompt');
    expect(frozen.progress_note).toBe('Live chart');
    expect(frozen.difficulty_level).toBe(difficulty);
    expect(readRoomLeniencyMultiplier(frozen)).toBe(multiplier);
    expect(resolveCaseEvaluationKey(frozen).note_elements).toEqual(['Authored criterion']);
    expect(JSON.parse(room.emr_context).evaluation.leniencyMultiplier).toBe(0.75);
  });
  it('does not adopt grading settings added after a snapshot without settings', () => {
    const result = assignmentGradingRoom({ emr_context: JSON.stringify({ evaluation: { leniencyMultiplier: 1.5, noteElements: ['new'], must: ['live goal'] }, context: 'live chart' }) }, { emr_context: 'old plain text' });
    expect(readRoomLeniencyMultiplier(result)).toBe(1);
    expect(resolveCaseEvaluationKey(result).note_elements).toEqual([]);
    expect(resolveCaseEvaluationKey(result).must).toEqual(['live goal']);
    expect(JSON.parse(String(result.emr_context)).context).toBe('live chart');
  });
  it('preserves legacy fallback without inventing settings', () => {
    const room = { emr_context: 'legacy' };
    for (const value of [undefined, null, 'bad', []]) expect(assignmentGradingRoom(room, value)).toBe(room);
  });
});

describe('requested multipliers on a short observable exchange', () => {
  it.each([[1.5, 2, 3], [1.4, 1, 3], [1.2, 1, 2]])('multiplier %s retains evidence and bounded scores', (multiplier, focused, loop) => {
    const component = (score: number) => ({ score, feedback: 'Observed in one short exchange.', evidence_event_ids: ['learner-1'] });
    const raw = canonicalizeEvaluation({
      communication_breakdown: { focused_information_gathering: component(1), closed_loop_team_communication: component(2), efficiency_deduction: component(0) },
      clinical_reasoning_breakdown: { orders_monitoring_quality: component(2), clinical_reasoning_documentation: component(1), safety_deduction: component(-2) },
      safety_result: { level: 'critical', action: 'Unsafe action', rationale: 'Observed risk', evidence_event_ids: ['learner-1'] },
    });
    const result = applyLeniencyToEvaluation(raw, multiplier);
    expect(result.communication_breakdown.focused_information_gathering.score).toBe(focused);
    expect(result.communication_breakdown.closed_loop_team_communication.score).toBe(loop);
    expect(result.clinical_reasoning_breakdown.safety_deduction.score).toBe(-2);
    expect(safetyConsistencyErrors(result)).toEqual([]);
    expect(result.mdm_score).toBe(focused + loop - 2);
    expect(result.safety_result.level).toBe('critical');
    expect(result.safety_result.evidence_event_ids).toEqual(['learner-1']);
    expect(result.communication_breakdown.efficiency_deduction.score).toBe(0);
  });
});

describe('proportionate cross-cover grading', () => {
  it('allows a one-message plan and concise documentation without waiving urgent follow-up', () => {
    expect(EVALUATION_SYSTEM_PROMPT).toContain('A single clear reply can earn full communication credit');
    expect(EVALUATION_SYSTEM_PROMPT).toContain('Do not require narration of chart review');
    expect(EVALUATION_SYSTEM_PROMPT).toContain('A single sentence can earn full documentation credit');
    expect(EVALUATION_SYSTEM_PROMPT).toContain('Preserve required escalation and time-sensitive follow-up');
  });
});
