import { describe, expect, it } from 'vitest';
import { ungradedExplanation } from './feedbackDisplay';

describe('ungradedExplanation (shared by sidebar, review page and print sheet)', () => {
  it('explains a no-learner-activity attempt', () => {
    expect(ungradedExplanation({ technical_incomplete: true, feedback_debrief: { reason: 'no_learner_activity' } })).toMatch(/No learner actions were recorded after the first nurse page/);
  });
  it('explains a missing first nurse page', () => {
    expect(ungradedExplanation({ technical_incomplete: true, feedback_debrief: {} })).toMatch(/first nurse page was not recorded/);
    expect(ungradedExplanation({ technical_incomplete: true, feedback_debrief: null })).toMatch(/first nurse page was not recorded/);
  });
  it('a genuine 0/5 (technical_incomplete false) is graded: no explanation', () => {
    expect(ungradedExplanation({ technical_incomplete: false, feedback_debrief: { reason: 'no_learner_activity' } })).toBeNull();
    expect(ungradedExplanation({ technical_incomplete: null })).toBeNull();
    expect(ungradedExplanation(null)).toBeNull();
  });
});
