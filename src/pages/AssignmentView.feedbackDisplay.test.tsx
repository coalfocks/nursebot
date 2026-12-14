import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const state = vi.hoisted(() => ({ row: {} as Record<string, unknown>, retry: null as null | (() => Promise<void>) }));

vi.mock('../lib/supabase', () => {
  const builder = () => {
    const api: Record<string, unknown> = {
      select: () => api, eq: () => api, update: () => api, insert: () => api,
      single: async () => ({ data: { ...state.row, room: { id: 5, room_number: '210', difficulty_level: 'Standard' }, student: { id: 'u1' } }, error: null }),
      maybeSingle: async () => ({ data: { ...state.row }, error: null }),
    };
    return api;
  };
  return { supabase: { from: () => builder(), channel: () => { const ch = { on: () => ch, subscribe: () => ch, unsubscribe: () => undefined }; return ch; } } };
});
vi.mock('../stores/authStore', () => { const auth = { user: { id: 'u1' } }; return { useAuthStore: () => auth }; });
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/ChatInterface', () => ({ ChatInterface: () => <div data-testid="chat" /> }));
vi.mock('../components/ConsultantPortal', () => ({ ConsultantPortal: () => null }));
vi.mock('../components/CasePatientBanner', () => ({ CasePatientBanner: () => null }));
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [] }));
vi.mock('../lib/feedbackService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/feedbackService')>();
  return { ...actual, generateFeedback: vi.fn(async () => state.retry?.()) };
});

import AssignmentView from './AssignmentView';
import { FeedbackRequestError } from '../lib/feedbackService';

const base = { id: 'as-1', student_id: 'u1', room_id: 5, status: 'completed', scenario_baseline: null, window_start: null, is_sandbox: false, updated_at: '2026-12-12T10:00:00Z' };
const failedRow = { ...base, feedback_status: 'failed', feedback_error: 'Edge Function returned a non-2xx status code', communication_score: null, mdm_score: null, technical_incomplete: false };
const mount = async () => {
  const r = render(<MemoryRouter initialEntries={['/assignment/as-1']}><Routes><Route path="/assignment/:assignmentId" element={<AssignmentView />} /><Route path="*" element={<div>ELSEWHERE</div>} /></Routes></MemoryRouter>);
  await act(async () => { await Promise.resolve(); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  return r;
};
const reviewButtons = () => screen.queryAllByRole('button', { name: /review your feedback|view full review/i });

describe('AssignmentView feedback display', () => {
  beforeEach(() => { window.sessionStorage.clear(); state.retry = null; vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('graded result (including a genuine 0/5): exactly one review button on the page', async () => {
    state.row = { ...base, feedback_status: 'completed', communication_score: 0, mdm_score: 0, technical_incomplete: false };
    await mount();
    expect(screen.getByText('Feedback ready')).toBeInTheDocument();
    expect(reviewButtons()).toHaveLength(1);
    expect(screen.queryByText('No score assigned')).toBeNull();
  });

  it('ungraded result: exactly one review button, the explanation, and no "feedback ready" wording', async () => {
    state.row = { ...base, feedback_status: 'completed', communication_score: null, mdm_score: null, technical_incomplete: true, feedback_debrief: { reason: 'no_learner_activity' } };
    await mount();
    expect(screen.getByText('No score assigned')).toBeInTheDocument();
    expect(screen.getByText(/No learner actions were recorded after the first nurse page/)).toBeInTheDocument();
    expect(reviewButtons()).toHaveLength(1);
    expect(screen.queryByText(/feedback is ready|Feedback ready/)).toBeNull();
  });

  it('print: the feedback card is kept (explanation prints), its buttons are not', async () => {
    state.row = { ...base, feedback_status: 'completed', communication_score: null, mdm_score: null, technical_incomplete: true, feedback_debrief: { reason: 'no_learner_activity' } };
    const { container } = await mount();
    const aside = container.querySelector('aside[aria-label="Case feedback"]') as HTMLElement;
    expect(aside.getAttribute('data-print')).toBe('keep');
    expect(aside.textContent).toContain('No learner actions were recorded after the first nurse page');
    for (const button of Array.from(aside.querySelectorAll('button'))) expect(button.className).toContain('print:hidden');
    // the global print rule that keeps it (nav/aside are otherwise hidden in print)
    const css = (await import('node:fs')).readFileSync(`${process.cwd()}/src/index.css`, 'utf8');
    expect(css).toMatch(/@media print[\s\S]*aside\[data-print="keep"\]\s*\{\s*display:\s*block !important;/);
  });

  it('a refused retry (403) shows the specific message, and still does after a reload', async () => {
    state.row = { ...failedRow };
    state.retry = async () => { throw new FeedbackRequestError('You are not authorized to generate feedback for this assignment.', 403); };
    const first = await mount();
    expect(screen.getByText('Something went wrong generating feedback')).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry feedback generation' })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.getByText('Feedback retry not allowed')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong generating feedback')).toBeNull();

    first.unmount(); // reload: in-memory state gone, same saved row read back
    await mount();
    expect(screen.getByText('Feedback retry not allowed')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong generating feedback')).toBeNull();
  });

  it('after a reload the denial no longer applies once the saved row changed (e.g. a later server failure)', async () => {
    state.row = { ...failedRow };
    state.retry = async () => { throw new FeedbackRequestError('denied', 403); };
    const first = await mount();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry feedback generation' })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    first.unmount();
    state.row = { ...failedRow, updated_at: '2026-12-12T11:00:00Z' };
    await mount();
    expect(screen.getByText('Something went wrong generating feedback')).toBeInTheDocument();
    expect(screen.queryByText('Feedback retry not allowed')).toBeNull();
  });

  it('a non-403 retry failure is not reported as a denial', async () => {
    state.row = { ...failedRow };
    state.retry = async () => { throw new FeedbackRequestError('boom', 500); };
    await mount();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry feedback generation' })); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.getByText('Something went wrong generating feedback')).toBeInTheDocument();
    expect(screen.queryByText('Feedback retry not allowed')).toBeNull();
  });
});
