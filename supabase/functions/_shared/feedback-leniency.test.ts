import { describe, expect, it } from 'vitest';
import { applyLeniencyToEvaluation, normalizeLeniencyMultiplier, readRoomLeniencyMultiplier } from './feedback-leniency';
import { canonicalizeEvaluation } from './evaluation-scoring';

const base = (overrides: Record<string, unknown> = {}) => canonicalizeEvaluation({
  communication_breakdown: {
    focused_information_gathering: { score: 1, feedback: 'Some gathering.', evidence_event_ids: ['s-1'] },
    closed_loop_team_communication: { score: 2, feedback: 'Loop initiated.', evidence_event_ids: ['s-2'] },
    efficiency_deduction: { score: -1, feedback: 'Minor interference.', evidence_event_ids: ['s-3'] },
  },
  clinical_reasoning_breakdown: {
    orders_monitoring_quality: { score: 2, feedback: 'Main direction.', evidence_event_ids: ['o-1'] },
    clinical_reasoning_documentation: { score: 1, feedback: 'Partial reasoning.', evidence_event_ids: ['n-1'] },
    safety_deduction: { score: -2, feedback: 'Critical action.', evidence_event_ids: ['o-2'] },
  },
  safety_result: { level: 'critical', action: 'Ordered X', rationale: 'Severe risk.', evidence_event_ids: ['o-2'] },
  ...overrides,
});

describe('room leniency modifier on the scoring path', () => {
  it('leaves scores untouched at the default multiplier of 1', () => {
    const evaluation = base();
    expect(applyLeniencyToEvaluation(evaluation, 1)).toBe(evaluation);
    expect(applyLeniencyToEvaluation(evaluation, undefined)).toBe(evaluation);
  });

  it.each([
    [0.8, 2, 1], [1.2, 2, 1], [1.4, 3, 2], [1.5, 4, 3],
  ])('applies %s only to earned components, retaining both deductions', (factor, communication, mdm) => {
    const input = base();
    const result = applyLeniencyToEvaluation(input, factor);
    expect(result.communication_breakdown.efficiency_deduction).toEqual(input.communication_breakdown.efficiency_deduction);
    expect(result.mdm_breakdown.safety_deduction).toEqual(input.mdm_breakdown.safety_deduction);
    expect(result.safety_result).toEqual(input.safety_result);
    expect(result.communication_score).toBe(communication);
    expect(result.mdm_score).toBe(mdm);
    expect(result.clinical_reasoning_score).toBe(mdm);
  });

  it('keeps unassessable components null and their totals null', () => {
    const evaluation = base({
      communication_breakdown: {
        focused_information_gathering: { score: null, feedback: 'Not scored.', evidence_event_ids: [], not_scored_reason: 'Nurse channel unavailable.' },
        closed_loop_team_communication: { score: 3, feedback: 'Loop complete.', evidence_event_ids: ['s-2'] },
        efficiency_deduction: { score: 0, feedback: 'None.', evidence_event_ids: [] },
      },
    });
    const result = applyLeniencyToEvaluation(evaluation, 1.5);
    expect(result.communication_breakdown.focused_information_gathering.score).toBeNull();
    expect(result.communication_breakdown.focused_information_gathering.not_scored_reason).toBe('Nurse channel unavailable.');
    expect(result.communication_score).toBeNull();
    expect(result.communication_breakdown.closed_loop_team_communication.score).toBe(3);
  });

  it('clamps totals to the 0-5 band', () => {
    const result = applyLeniencyToEvaluation(base({
      communication_breakdown: {
        focused_information_gathering: { score: 2, feedback: 'x', evidence_event_ids: [] },
        closed_loop_team_communication: { score: 3, feedback: 'x', evidence_event_ids: [] },
        efficiency_deduction: { score: 0, feedback: 'x', evidence_event_ids: [] },
      },
    }), 1.5);
    expect(result.communication_score).toBe(5);
  });
});

describe('reading the room multiplier', () => {
  it('normalizes into the supported 0.75-1.5 band', () => {
    expect(normalizeLeniencyMultiplier(undefined)).toBe(1);
    expect(normalizeLeniencyMultiplier(Number.NaN)).toBe(1);
    expect(normalizeLeniencyMultiplier(10)).toBe(1.5);
    expect(normalizeLeniencyMultiplier(0.2)).toBe(0.75);
    expect(normalizeLeniencyMultiplier('1.2')).toBe(1.2);
  });

  it('reads evaluation.leniencyMultiplier from a JSON string or object emr_context', () => {
    expect(readRoomLeniencyMultiplier({ emr_context: JSON.stringify({ evaluation: { leniencyMultiplier: 1.2 } }) })).toBe(1.2);
    expect(readRoomLeniencyMultiplier({ emr_context: { evaluation: { leniencyMultiplier: 0.9 } } })).toBe(0.9);
    expect(readRoomLeniencyMultiplier({ emr_context: JSON.stringify({ context: 'no evaluation key' }) })).toBe(1);
    expect(readRoomLeniencyMultiplier({ emr_context: 'not json' })).toBe(1);
    expect(readRoomLeniencyMultiplier({})).toBe(1);
  });
});

describe('1.2 room score mapping across components and safety levels', () => {
  const component = (score: number | null) => ({ score, feedback: 'x', evidence_event_ids: [] as string[] });
  const evaluationWith = (positives: { gather: number; loop: number; orders: number; reasoning: number }, efficiency: number, safety: { level: 'none' | 'concern' | 'critical' | 'not_assessed'; score: number | null }) =>
    canonicalizeEvaluation({
      communication_breakdown: {
        focused_information_gathering: component(positives.gather),
        closed_loop_team_communication: component(positives.loop),
        efficiency_deduction: component(efficiency),
      },
      clinical_reasoning_breakdown: {
        orders_monitoring_quality: component(positives.orders),
        clinical_reasoning_documentation: component(positives.reasoning),
        safety_deduction: component(safety.score),
      },
      safety_result: { level: safety.level, action: null, rationale: null, evidence_event_ids: [] },
    });

  it.each([
    // [raw positive score, max, expected at 1.2, expected at 1.5]
    [0, 2, 0, 0],
    [1, 2, 1, 2],
    [2, 2, 2, 2],
    [0, 3, 0, 0],
    [1, 3, 1, 2],
    [2, 3, 2, 3],
    [3, 3, 3, 3],
  ])('positive score %i (max %i) maps to %i at 1.2 and %i at 1.5', (raw, max, at12, at15) => {
    const input = evaluationWith(
      { gather: max === 2 ? raw : 0, loop: max === 3 ? raw : 0, orders: 0, reasoning: 0 },
      0,
      { level: 'none', score: 0 },
    );
    const at = (multiplier: number) => {
      const out = applyLeniencyToEvaluation(input, multiplier);
      return max === 2 ? out.communication_breakdown.focused_information_gathering.score : out.communication_breakdown.closed_loop_team_communication.score;
    };
    expect(at(1.2)).toBe(at12);
    expect(at(1.5)).toBe(at15);
  });

  it.each([
    // efficiency deduction unchanged at 1.2
    [0, 0],
    [-1, -1],
    [-2, -2],
  ])('efficiency deduction %i maps to %i at 1.2', (raw, expected) => {
    const out = applyLeniencyToEvaluation(evaluationWith({ gather: 1, loop: 1, orders: 1, reasoning: 1 }, raw, { level: 'none', score: 0 }), 1.2);
    expect(out.communication_breakdown.efficiency_deduction.score).toBe(expected);
  });

  it.each([
    // [safety level, raw safety deduction, expected deduction at 1.2, expected level]
    ['none', 0, 0, 'none'],
    ['concern', -1, -1, 'concern'],
    ['concern', -2, -2, 'concern'],
    ['critical', -2, -2, 'critical'],
    ['critical', -1, -1, 'critical'],
    ['not_assessed', null, null, 'not_assessed'],
  ] as const)('safety level %s with deduction %s maps to %s at 1.2 (level kept as %s)', (level, raw, expected, expectedLevel) => {
    const out = applyLeniencyToEvaluation(evaluationWith({ gather: 1, loop: 1, orders: 1, reasoning: 1 }, 0, { level, score: raw }), 1.2);
    expect(out.mdm_breakdown.safety_deduction.score).toBe(expected);
    expect(out.safety_result.level).toBe(expectedLevel);
  });

  it('retains the -1 safety deduction even at 0.8', () => {
    const out = applyLeniencyToEvaluation(evaluationWith({ gather: 1, loop: 1, orders: 1, reasoning: 1 }, 0, { level: 'concern', score: -1 }), 0.8);
    expect(out.mdm_breakdown.safety_deduction.score).toBe(-1);
  });
});

