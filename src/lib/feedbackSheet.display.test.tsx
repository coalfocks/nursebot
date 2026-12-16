import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FeedbackSheet, mapFeedbackSheet, renderFeedbackSheetHtml } from './feedbackSheet';

const assignment = {
  communication_score: 3,
  mdm_score: 3,
  communication_breakdown: {
    focused_information_gathering: { score: 1, feedback: 'You asked about oxygen.', evidence_event_ids: ['message-10'] },
    closed_loop_team_communication: { score: 2, feedback: 'You acknowledged the nurse reply.' },
    efficiency_deduction: { score: 0, feedback: 'No interference.' },
  },
  mdm_breakdown: {
    orders_monitoring_quality: { score: 2, feedback: 'You used the active PRN.' },
    clinical_reasoning_documentation: { score: 1, feedback: 'Partial note.' },
    safety_deduction: { score: 0, feedback: 'No unsafe action.' },
  },
  safety_result: { level: 'none', action: null, rationale: null },
  feedback_debrief: {
    action_review: { items: [{ label: 'Order: Lorazepam', explanation: 'Placed by learner', evidence_event_ids: ['order:o1'] }] },
    strengths: ['You asked the nurse about oxygen and vitals.', 'You ordered the PRN with a clear dose.'],
    improvements: ['Repeat vitals sooner after the PRN.', 'Name the reassessment time in your note.'],
  },
};

describe('learner-facing feedback sheet', () => {
  it('omits the Observed actions and orders section from the preview', () => {
    const model = mapFeedbackSheet(assignment);
    const preview = renderToStaticMarkup(createElement(FeedbackSheet, { model }));
    expect(preview).not.toContain('Observed actions and orders');
    expect(preview).toContain('You asked the nurse about oxygen and vitals.');
    expect(preview).toContain('Repeat vitals sooner after the PRN.');
  });

  it('omits the same section from the downloaded sheet and keeps scores and both comment lists', () => {
    const model = mapFeedbackSheet(assignment);
    const html = renderFeedbackSheetHtml(model);
    expect(html).not.toContain('Observed actions and orders');
    expect(html).toContain('Specific strengths');
    expect(html).toContain('Actionable improvements');
    expect(html).toContain('Name the reassessment time in your note.');
  });

  it('keeps the underlying action evidence in the model for internal use', () => {
    const model = mapFeedbackSheet(assignment);
    expect(model.actions).toEqual([{ label: 'Order: Lorazepam', detail: 'Placed by learner' }]);
  });
});

describe('saved two-plus-two comments (object shape)', () => {
  it('shows both saved strengths and both improvements from {text, evidence_event_ids} objects', () => {
    const model = mapFeedbackSheet({
      ...assignment,
      feedback_debrief: {
        ...assignment.feedback_debrief,
        strengths: [
          { text: 'You asked for the NRB settings and oxygen saturation before acting.', evidence_event_ids: ['chat:84b4e108'] },
          { text: 'You placed the stat ABG order, which tested the hypoxia you had identified.', evidence_event_ids: ['order:df5b6a30'] },
        ],
        improvements: [
          { text: 'Go to the bedside as soon as the nurse reports 83% on the mask.', evidence_event_ids: ['chat:ea246d21'] },
          { text: 'Confirm critical-care review aloud before you finish the case.', evidence_event_ids: ['chat:5b2d37c0'] },
        ],
      },
    });
    expect(model.strengths).toHaveLength(2);
    expect(model.strengths[1]).toContain('stat ABG');
    expect(model.improvements).toHaveLength(2);
    const html = renderFeedbackSheetHtml(model);
    expect(html).toContain('Go to the bedside');
    expect(html).not.toContain('[object Object]');
  });
});

describe('Feedback processing on the faculty sheet', () => {
  it.each([
    ['failed', 'Feedback processing failed.'],
    ['pending', 'Feedback is pending.'],
    ['processing', 'Feedback is still processing.'],
  ])('labels %s results before any saved scores in the review and printable HTML', (status, warning) => {
    const source = Object.freeze({ ...assignment, feedback_status: status, communication_score: 0, mdm_score: 2 });
    const model = mapFeedbackSheet(source);
    const preview = renderToStaticMarkup(createElement(FeedbackSheet, {model}));
    for (const html of [preview, renderFeedbackSheetHtml(model)]) {
      expect(html).toContain(warning);
      expect(html).toContain('0/5');
      expect(html).toContain('2/5');
      expect(html.indexOf(warning)).toBeLessThan(html.indexOf('0/5'));
    }
  });

  it.each(['completed', undefined, null])('does not invent a failure for %s feedback', feedback_status => {
    const model = mapFeedbackSheet({...assignment, feedback_status});
    expect(model.processingNotice).toBeNull();
    expect(renderFeedbackSheetHtml(model)).not.toContain('Feedback processing failed.');
  });
});
