import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import AssignmentDebrief from './AssignmentDebrief';

const api = vi.hoisted(() => ({ single: vi.fn(), rpc: vi.fn(), teaching: vi.fn() }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ user: { id: 'learner' } }) }));
vi.mock('../lib/supabase', () => ({
  supabase: {
    from: () => ({
      select() { return this; },
      eq() { return this; },
      single: api.single,
    }),
    rpc: api.rpc,
  },
}));

const ok = (data: unknown) => ({ data, error: null });
const saved = (id = 'first') => ({
  id, student_id: 'learner', status: 'completed', feedback_status: 'completed',
  communication_score: 0,
  feedback_debrief: {
    case_key_version: 'case-key-v3-focused-goals',
    case_goals: ['Recognize Previous label.', 'MDM — Required orders. Previous priority.', 'Previous goal.'],
    strengths: ['Saved observation.'],
  },
});
const teaching = {
  assignment_id: 'first', title: 'Assigned topic',
  paragraphs: ['First point. Second point. Third point.', 'Fourth point. Fifth point. Last point.'],
};
const previous = /Previous label|Previous priority|Previous goal/;

function openReview(print = false) {
  return render(<MemoryRouter initialEntries={['/assignment/first/feedback' + (print ? '?print=1' : '')]}>
    <Link to="/assignment/second/feedback">Next review</Link>
    <Routes>
      <Route path="/assignment/:assignmentId/feedback" element={<AssignmentDebrief />} />
      <Route path="/assignments" element={<p>Assignments</p>} />
    </Routes>
  </MemoryRouter>);
}

describe('Assigned post-case teaching', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.single.mockResolvedValue(ok(saved()));
    api.rpc.mockImplementation((name, args) => name === 'get_completed_assignment_teaching'
      ? api.teaching(args) : Promise.resolve(ok(['Saved tag'])));
  });

  it.each([false, true])('shows all assigned text instead of the focused header and priority (print=%s)', async print => {
    let resolve!: (value: unknown) => void;
    api.teaching.mockReturnValue(new Promise(done => { resolve = done; }));
    const { container } = openReview(print);
    const button = await screen.findByRole('button', { name: print ? 'Print / Save as PDF' : 'Print feedback' });
    expect(button).toBeDisabled();
    expect(container).not.toHaveTextContent(previous);
    expect(container).toHaveTextContent('0/5');
    expect(api.teaching).toHaveBeenCalledWith({ p_assignment_id: 'first' });

    await act(async () => { resolve(ok([teaching])); });
    const sections = container.querySelectorAll('[data-post-case]');
    expect(sections).toHaveLength(print ? 1 : 2);
    for (const section of sections) {
      expect(Array.from(section.querySelectorAll('p'), p => p.textContent))
        .toEqual([teaching.title, ...teaching.paragraphs]);
    }
    const sheet = container.querySelector('#feedback-print-sheet');
    expect(sheet).toHaveTextContent(teaching.title);
    expect(sheet).toHaveTextContent('Saved observation.');
    expect(sheet).toHaveTextContent('Saved tag');
    expect(sheet).toHaveTextContent('0/5');
    expect(container).not.toHaveTextContent(previous);
    expect(button).toBeEnabled();
  });

  it.each([
    { reason: 'no release', reply: ok([]) },
    { reason: 'different assignment', reply: ok([{ ...teaching, assignment_id: 'other' }]) },
    { reason: 'ambiguous rows', reply: ok([teaching, teaching]) },
    { reason: 'blank title', reply: ok([{ ...teaching, title: ' ' }]) },
    { reason: 'bad paragraph', reply: ok([{ ...teaching, paragraphs: ['Valid.', null] }]) },
    { reason: 'service error', reply: { data: [teaching], error: { message: 'Unavailable' } } },
    { reason: 'rejected request', reply: null },
  ])('restores printable saved goals and priority on $reason', async ({ reply }) => {
    if (reply) api.teaching.mockResolvedValue(reply);
    else api.teaching.mockRejectedValue(new Error('Offline'));
    const { container } = openReview();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Print feedback' })).toBeEnabled());
    expect(api.teaching).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-post-case]')).toBeNull();
    for (const text of ['Previous label', 'Previous priority.', 'Previous goal.']) {
      expect(container.querySelector('#feedback-print-sheet')).toHaveTextContent(text);
      expect(screen.getAllByText(new RegExp(text))).toHaveLength(2);
    }
  });

  it('ignores a late reply after changing assignments', async () => {
    let resolve!: (value: unknown) => void;
    api.single.mockResolvedValueOnce(ok(saved())).mockResolvedValueOnce(ok(saved('second')));
    api.teaching.mockReturnValueOnce(new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce(ok([{ ...teaching, assignment_id: 'second', title: 'Next topic' }]));
    const { container } = openReview();
    await waitFor(() => expect(api.teaching).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole('link', { name: 'Next review' }));
    await screen.findAllByText('Next topic');
    await act(async () => { resolve(ok([teaching])); });
    expect(container).not.toHaveTextContent(teaching.title);
    expect(screen.getAllByText('Next topic')).toHaveLength(2);
  });

  it.each([
    { status: 'in_progress', student_id: 'learner' },
    { status: 'completed', student_id: 'other' },
  ])('never requests teaching for $status with owner $student_id', async fields => {
    api.single.mockResolvedValue(ok({ ...saved(), ...fields }));
    openReview();
    await screen.findByText('Assignments');
    expect(api.rpc).not.toHaveBeenCalled();
  });

  it('keeps a technically incomplete attempt unscored and free of teaching', async () => {
    api.single.mockResolvedValue(ok({
      ...saved(), technical_incomplete: true, communication_score: null,
      feedback_debrief: { reason: 'no_learner_activity' },
    }));
    const { container } = openReview();
    await screen.findAllByText(/No score assigned/i);
    expect(api.rpc).not.toHaveBeenCalled();
    expect(container.querySelector('[data-post-case]')).toBeNull();
  });
});
