import { expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { FeedbackSheet, mapFeedbackSheet, renderFeedbackSheetHtml, type FeedbackSheetAssignment } from './feedbackSheet';
import { FOCUSED_CASE_KEY_VERSION } from './savedReviewHeader';

const focused = {
  case_key_version: FOCUSED_CASE_KEY_VERSION,
  case_goals: [
    'Recognize Training scenario <b>sample</b>.',
    'MDM — Required orders. Request a repeat <em>test</em>. Verify the result.',
    'Communication — Gather the key history.',
    'Communication — Check understanding.',
    'MDM — Confirm the next step.',
  ],
};
const saved = {
  status: 'completed', feedback_status: 'completed',
  communication_score: 0, mdm_score: 4,
  feedback_debrief: focused, clinicalTags: ['Sample topic'],
  room: { room_number: 'T', case_goals: ['New live room answer must stay private.'] },
};
function both(item: FeedbackSheetAssignment) {
  const model = mapFeedbackSheet(item);
  return [renderToStaticMarkup(<FeedbackSheet model={model} />), renderFeedbackSheetHtml(model)].map(html => {
    const doc = document.createElement('div');
    doc.innerHTML = html;
    return doc;
  });
}

it('shows the saved diagnosis and required orders once before clinical tags on both faculty sheets', () => {
  for (const doc of both(saved)) {
    const text = doc.textContent!;
    expect(text).toContain('Target diagnosis');
    expect(text).toContain('Training scenario <b>sample</b>');
    expect(text).toContain('Request a repeat <em>test</em>. Verify the result.');
    expect(doc.querySelector('em')).toBeNull();
    expect(text.split('Request a repeat')).toHaveLength(2);
    expect(text.indexOf('Target diagnosis')).toBeLessThan(text.indexOf('Required orders'));
    expect(text.indexOf('Required orders')).toBeLessThan(text.indexOf('Sample topic'));
    expect(text).not.toContain('New live room');
    expect(text).toContain('0/5');
    expect(text).toContain('4/5');
  }
});

it('distinguishes guidance from required orders and keeps all three remaining goals', () => {
  const goals = [...focused.case_goals];
  goals[1] = 'MDM — No routine new tests. Confirm prior results first.';
  for (const doc of both({ ...saved, feedback_debrief: { ...focused, case_goals: goals } })) {
    expect(doc).toHaveTextContent('Order guidance');
    expect(doc).not.toHaveTextContent('Required orders');
    for (const item of goals.slice(2)) expect(doc).toHaveTextContent(item);
  }
});

it('does not invent a focused diagnosis or orders from the current room for an incomplete historical key', () => {
  for (const doc of both({ ...saved, feedback_debrief: { case_key_version: FOCUSED_CASE_KEY_VERSION } })) {
    expect(doc).not.toHaveTextContent('New live room');
    expect(doc).not.toHaveTextContent('Required orders');
  }
});

it('keeps an opener-only review ungraded and omits answers, tags and rubric defaults', () => {
  const empty = { ...saved, technical_incomplete: true, communication_score: null, mdm_score: null,
    feedback_debrief: { ...focused, reason: 'no_learner_activity' } };
  for (const doc of both(empty)) {
    expect(doc).toHaveTextContent('No score assigned');
    expect(doc).toHaveTextContent('No learner actions');
    expect(doc).not.toHaveTextContent(/Training scenario|Sample topic|New live room|Required orders|Safety deduction|0\/5/);
  }
  for (const doc of both({ ...empty, communication_score: 0 })) {
    expect(doc).toHaveTextContent('0/5');
    expect(doc).not.toHaveTextContent('No score assigned');
  }
});
