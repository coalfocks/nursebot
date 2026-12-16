import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const state = vi.hoisted(() => ({ row: {} as Record<string, unknown> }));
vi.mock('../lib/supabase', () => {
  const api: Record<string, unknown> = {};
  api.select = () => api; api.eq = () => api;
  api.single = () => Promise.resolve({ data: { ...state.row }, error: null });
  return { supabase: { from: () => api } };
});
vi.mock('../stores/authStore', () => { const auth = { user: { id: 'u1' } }; return { useAuthStore: () => auth }; });
vi.mock('../components/Navbar', () => ({ default: () => null }));

import AssignmentDebrief from './AssignmentDebrief';

const base = { id: 'as-1', student_id: 'u1', status: 'completed', feedback_status: 'completed', room: { room_number: '210' } };
const mount = async () => {
  const r = render(<MemoryRouter initialEntries={['/assignment/as-1/feedback' + window.location.search]}><Routes><Route path="/assignment/:assignmentId/feedback" element={<AssignmentDebrief />} /><Route path="*" element={<div>ELSEWHERE</div>} /></Routes></MemoryRouter>);
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return r;
};
const printSheet = (container: HTMLElement) => container.querySelector('#feedback-print-sheet') as HTMLElement;

describe('AssignmentDebrief print sheet', () => {
  afterEach(cleanup);

  it('an ungraded (no learner activity) attempt carries its explanation into the print sheet', async () => {
    state.row = { ...base, communication_score: null, mdm_score: null, technical_incomplete: true, feedback_debrief: { reason: 'no_learner_activity' } };
    const { container } = await mount();
    const sheet = printSheet(container);
    expect(sheet).not.toBeNull();
    expect(sheet.textContent).toContain('No score assigned');
    expect(sheet.textContent).toContain('No learner actions were recorded after the first nurse page');
    expect(sheet.textContent).toContain('Not scored');
    // The screen copy lives in a print:hidden block; the print copy must not be inside one.
    expect(sheet.closest('.print\\:hidden')).toBeNull();
  });

  it('a technically incomplete attempt (no first page) explains that in print too', async () => {
    state.row = { ...base, communication_score: null, mdm_score: null, technical_incomplete: true, feedback_debrief: {} };
    const { container } = await mount();
    expect(printSheet(container).textContent).toContain('first nurse page was not recorded');
  });

  it('a genuine 0/5 prints as a graded 0/5 with no "not scored" explanation', async () => {
    state.row = { ...base, communication_score: 0, mdm_score: 0, technical_incomplete: false, feedback_debrief: {}, communication_breakdown: {}, mdm_breakdown: {} };
    const { container } = await mount();
    const text = printSheet(container).textContent ?? '';
    expect(text).toContain('Communication 0/5');
    expect(text).toContain('Clinical Reasoning 0/5');
    expect(text).not.toContain('No score assigned');
    expect(text).not.toContain('No learner score was assigned');
  });
});

describe('Direct feedback route', () => {
  afterEach(() => { cleanup(); vi.restoreAllMocks(); window.history.replaceState(null, '', '/'); });
  it.each(['assigned', 'in_progress', 'bedside'])('hides post-case material during %s', async status => {
    state.row = { ...base, status, room: { target_diagnosis:'Unreleased' }, communication_score: 2 };
    const {container} = await mount();
    expect(container.textContent).toContain('ELSEWHERE');
    expect(printSheet(container)).toBeNull();
  });
  it('keeps a different learner’s review private', async () => {
    state.row = { ...base, student_id: 'other', communication_score:4 };
    expect((await mount()).container.textContent).toContain('ELSEWHERE');
  });
  for (const path of ['/', '/?print=1']) {
    it.each(['failed', 'pending', 'processing'])('does not manufacture a score sheet on '+path+' (%s)', async feedback_status => {
      window.history.replaceState(null,'',path);
      state.row = {...base,feedback_status,room:{target_diagnosis:'Unreleased'},mdm_breakdown:{safety_deduction:{score:0}}};
      const {container} = await mount();
      expect(printSheet(container)).toBeNull();
      expect(container.textContent).not.toContain('Unreleased');
      expect(container.textContent).toContain('Back to completed case');
    });
    it('keeps a grade-only attempt with placeholder deductions off '+path, async () => {
      window.history.replaceState(null,'',path);
      state.row = {...base, grade:0, communication_breakdown:{efficiency_deduction:{score:0,feedback:''}}, mdm_breakdown:{safety_deduction:{score:0,feedback:''}}};
      const {container} = await mount();
      expect(printSheet(container)).toBeNull();
      expect(container.textContent).toContain('saved grade');
    });
    it('keeps saved zero with a failed later attempt on '+path, async () => {
      window.history.replaceState(null,'',path);
      state.row = {...base,feedback_status:'failed', communication_score:0, mdm_score:0};
      expect(printSheet((await mount()).container).textContent).toContain('0/5');
    });
  }
  it('keeps the review in this tab when opening print mode', async () => {
    state.row = {...base, communication_score:4, mdm_score:3};
    const popup = vi.spyOn(window,'open').mockReturnValue(null);
    const {getByText,container}=await mount();
    await act(async () => { getByText('Open print-ready view').click(); });
    expect(popup).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Print / Save as PDF');
    expect(printSheet(container).textContent).toContain('Communication 4/5');
  });
});

describe('Saved learner comments and order guidance', () => {
  afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

  it.each(['/', '/?print=1'])('keeps complete saved comments and long required orders on %s', async path => {
    window.history.replaceState(null, '', path);
    const orders = 'Order ' + Array.from({ length: 24 }, (_, i) => 'synthetic panel ' + i).join(', ') + '.';
    state.row = {
      ...base, communication_score: 0, mdm_score: 4,
      nurse_feedback: { clinical_reasoning: { strengths: ['Old strength'], areas_for_improvement: ['Old advice'] } },
      feedback_debrief: {
        case_key_version: 'case-key-v3-focused-goals',
        case_goals: ['Recognize Synthetic cause.', 'MDM — Required orders. ' + orders, 'Confirm the plan with the nurse.'],
        strengths: [{ text: 'Good call.' }, { text: 'Clear request. Confirmed the order.' }],
        improvements: [{ text: 'Ask sooner.' }, { text: 'Name the reason for each order.' }],
      },
    };
    const { container } = await mount();
    const sheet = printSheet(container);
    for (const text of ['Required orders', orders, 'Good call.', 'Clear request. Confirmed the order.', 'Ask sooner.', 'Name the reason for each order.']) {
      expect(sheet.textContent).toContain(text);
      if (path === '/') expect(container.textContent?.split(text)).toHaveLength(3);
    }
    expect(container.textContent).not.toMatch(/Old advice|Old strength/);
    expect(sheet.textContent).toContain('Communication 0/5');
    expect(sheet.textContent).toContain('Clinical Reasoning 4/5');
  });

  it('ignores malformed optional growth entries without losing the review or valid evidence', async () => {
    state.row = { ...base, mdm_score: 4, feedback_debrief: {
      growth_areas: [null, { title: 'Review timing', case_goal: { invalid: true },
        evidence: [null, { label: {} }, { id: 'e1', label: 'Request sent to nurse' }] }],
    } };
    const { container } = await mount();
    expect(printSheet(container).textContent).toContain('Request sent to nurse');
    expect(printSheet(container).textContent).toContain('Clinical Reasoning 4/5');
  });

  it('respects explicitly empty comments and keeps service errors private', async () => {
    state.row = { ...base, communication_score: 3, strengths: ['Old strength'], improvements: ['Old advice'],
      feedback_debrief: { strengths: [], improvements: [], comment_error: 'private diagnostic' } };
    const { container } = await mount();
    expect(container.textContent).not.toMatch(/Old strength|Old advice|private diagnostic/);
    expect(printSheet(container).textContent).toContain('Commentary unavailable');
    expect(printSheet(container).textContent).toContain('Communication 3/5');
  });
});

describe('Repeated attempts and renumbered cases', () => {
  afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

  it.each(['/', '/?print=1'])('keeps the original case and completion time on %s', async path => {
    window.history.replaceState(null, '', path);
    const completedAt = '2026-12-09T17:01:00Z';
    state.row = { ...base, room: { room_number: '999' }, scenario_baseline: { room_number: ' 210 ' },
      completed_at: completedAt, communication_score: 0, mdm_score: 4 };
    const { container } = await mount();
    expect(container.textContent).not.toContain('Room 999');
    expect(printSheet(container).textContent).toContain('Room 210');
    expect(printSheet(container).querySelector('time')?.getAttribute('datetime')).toBe(completedAt);
    expect(container.querySelectorAll('time')).toHaveLength(path === '/' ? 2 : 1);
  });

  it('keeps the saved date on an unscored sheet without fabricating a score', async () => {
    state.row = { ...base, technical_incomplete: true, completed_at: '2026-12-09T17:01:00Z',
      feedback_debrief: { reason: 'no_learner_activity' } };
    const sheet = printSheet((await mount()).container);
    expect(sheet.querySelector('time')?.textContent).toMatch(/Completed/);
    expect(sheet.textContent).toContain('No score assigned');
    expect(sheet.textContent).not.toContain('/5');
  });

  it('skips a malformed completion timestamp and uses the available room when the snapshot is blank', async () => {
    state.row = { ...base, completed_at: 'invalid', scenario_baseline: { room_number: '  ' }, mdm_score: 3 };
    const { container } = await mount();
    expect(printSheet(container).textContent).toContain('Room 210');
    expect(container.querySelector('time')).toBeNull();
    expect(container.textContent).not.toContain('Invalid Date');
  });
});
