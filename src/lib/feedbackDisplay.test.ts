import { beforeEach, describe, expect, it } from 'vitest';
import { clearDeniedRetry, isDeniedRetryCurrent, recordDeniedRetry, ungradedExplanation } from './feedbackDisplay';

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

describe('denied retry record (browser-only, survives reload, tied to the exact saved row)', () => {
  const failed = { id: 'a1', feedback_status: 'failed', updated_at: '2026-12-12T10:00:00.000Z' };
  beforeEach(() => window.sessionStorage.clear());

  it('applies after a reload while the saved row is unchanged', () => {
    recordDeniedRetry('u1', failed);
    // "reload": nothing in memory, only the same saved row read back
    expect(isDeniedRetryCurrent('u1', { ...failed })).toBe(true);
  });
  it('is per owner and per attempt', () => {
    recordDeniedRetry('u1', failed);
    expect(isDeniedRetryCurrent('u2', failed)).toBe(false);
    expect(isDeniedRetryCurrent('u1', { ...failed, id: 'a2' })).toBe(false);
    expect(isDeniedRetryCurrent(null, failed)).toBe(false);
  });
  it('stops applying (and is dropped) once the saved row changes', () => {
    recordDeniedRetry('u1', failed);
    expect(isDeniedRetryCurrent('u1', { ...failed, updated_at: '2026-12-12T10:05:00.000Z' })).toBe(false);
    expect(isDeniedRetryCurrent('u1', failed)).toBe(false); // dropped
    recordDeniedRetry('u1', failed);
    expect(isDeniedRetryCurrent('u1', { ...failed, feedback_status: 'completed' })).toBe(false);
  });
  it('is cleared by a new retry', () => {
    recordDeniedRetry('u1', failed);
    clearDeniedRetry('u1', 'a1');
    expect(isDeniedRetryCurrent('u1', failed)).toBe(false);
  });
  it('ignores malformed storage', () => {
    window.sessionStorage.setItem('feedback-retry-denied:v1:u1:a1', '{not json');
    expect(isDeniedRetryCurrent('u1', failed)).toBe(false);
  });
});
