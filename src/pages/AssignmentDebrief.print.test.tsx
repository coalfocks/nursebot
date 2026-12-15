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
  const r = render(<MemoryRouter initialEntries={['/assignment/as-1/feedback']}><Routes><Route path="/assignment/:assignmentId/feedback" element={<AssignmentDebrief />} /><Route path="*" element={<div>ELSEWHERE</div>} /></Routes></MemoryRouter>);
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
