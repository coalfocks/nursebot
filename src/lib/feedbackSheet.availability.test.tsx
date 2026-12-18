import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { FeedbackSheet, mapFeedbackSheet, renderFeedbackSheetHtml, type FeedbackSheetAssignment } from './feedbackSheet';

const noReview = {
  status: 'completed', feedback_status: 'failed', technical_incomplete: null,
  communication_score: null, mdm_score: null, grade: null, feedback_debrief: null,
  nurse_feedback: null, communication_breakdown: null, mdm_breakdown: null,
  room: { room_number: '210', case_goals: ['Answer from the current room.'] },
  clinicalTags: ['Current topic'],
};

function sheets(row: FeedbackSheetAssignment) {
  const model = mapFeedbackSheet(Object.freeze(row));
  return [renderToStaticMarkup(<FeedbackSheet model={model} />), renderFeedbackSheetHtml(model)].map(html => {
    const article = document.createElement('div');
    article.innerHTML = html;
    return article;
  });
}

it.each([
  ['failed', 'Feedback processing failed'],
  ['pending', 'Feedback is pending'],
  ['processing', 'Feedback is still processing'],
  ['completed', 'No detailed feedback is saved'],
  [null, 'No detailed feedback is saved'],
])('shows only an accurate attempt status on both empty %s faculty sheets', (feedback_status, message) => {
  for (const doc of sheets({ ...noReview, feedback_status })) {
    expect(doc).toHaveTextContent('Room 210');
    expect(doc).toHaveTextContent(message!);
    expect(doc).not.toHaveTextContent(/two-and-two|Current topic|Answer from|0\/5|No learner actions|No score assigned/);
    expect(doc).not.toHaveTextContent(/Efficiency deduction|Safety deduction|Review any saved scores|Case goals|date not recorded/);
  }
});

it('retains an overall grade of zero without inventing a category score or losing the failure notice', () => {
  for (const doc of sheets({ ...noReview, grade: 0 })) {
    expect(doc).toHaveTextContent('Saved grade');
    expect(doc).toHaveTextContent('0');
    expect(doc).toHaveTextContent('Feedback processing failed');
    expect(doc).not.toHaveTextContent(/0\/5|Current topic|two-and-two/);
  }
});

it('distinguishes a failed job from the completed no-activity outcome', () => {
  for (const doc of sheets({ ...noReview, feedback_status: 'completed', technical_incomplete: true,
    feedback_debrief: { reason: 'no_learner_activity' } })) {
    expect(doc).toHaveTextContent('No learner actions');
    expect(doc).toHaveTextContent('No score assigned');
    expect(doc).not.toHaveTextContent(/two-and-two|Current topic|Feedback processing failed/);
  }
});

it.each([
  [{ communication_score: 0 }, '0/5'],
  [{ mdm_score: 4 }, '4/5'],
  [{ feedback_debrief: { strengths: ['Earlier saved observation.'] } }, 'Earlier saved observation.'],
  [{ communication_breakdown: { focused_information_gathering: { score: 0, feedback: 'Saved review detail.' } } }, 'Saved review detail.'],
  [{ nurse_feedback: { clinical_reasoning: { strengths: ['Earlier clinical observation.'] } } }, 'Earlier clinical observation.'],
  [{ safety_result: { level: 'concern', rationale: 'Saved safety detail.' } }, 'Saved safety detail.'],
] as const)('preserves partial or historic results on a later failure %#', (partial, text) => {
  for (const doc of sheets({ ...noReview, ...partial })) {
    expect(doc).toHaveTextContent('Feedback processing failed');
    expect(doc).toHaveTextContent(text);
    expect(doc).not.toHaveTextContent('No detailed feedback is saved');
  }
});

it('labels a historical overall score separately and escapes the learner identity', () => {
  const row = { ...noReview, student_name: '<b>Sample</b>', grade: 0, nurse_feedback: { overall_score: 85 } };
  for (const doc of sheets(row)) {
    expect(doc).toHaveTextContent('Saved grade 0');
    expect(doc).toHaveTextContent('Historical overall score 85');
    expect(doc).toHaveTextContent('<b>Sample</b>');
    expect(doc.querySelector('b')).toBeNull();
    expect(doc).not.toHaveTextContent(/85\/5|Current topic|two-and-two/);
  }
});

it.each([null, 'invalid'])('omits unavailable dates on ungraded reviews without hiding the version', feedback_generated_at => {
  const item = { ...noReview, feedback_status: 'completed', technical_incomplete: true, feedback_generated_at,
    feedback_version: 'saved-3', feedback_debrief: { reason: 'no_learner_activity' } };
  for (const doc of sheets(item)) {
    expect(doc).not.toHaveTextContent(/Recorded date not recorded|Invalid Date|· Version/);
    expect(doc).toHaveTextContent('Version saved-3');
  }
});

it('shows a valid saved date and escapes the version on both reviews', () => {
  const item = { ...noReview, feedback_status: 'completed', communication_score: 0,
    feedback_generated_at: '2026-11-18T09:33:00Z', feedback_version: '<i>v2</i>' };
  for (const doc of sheets(item)) {
    expect(doc).toHaveTextContent('Recorded ' + new Date(item.feedback_generated_at).toLocaleString());
    expect(doc).toHaveTextContent('· Version <i>v2</i>');
    expect(doc.querySelector('i')).toBeNull();
  }
});
