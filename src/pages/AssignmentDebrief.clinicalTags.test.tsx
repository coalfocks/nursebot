import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AssignmentDebrief from './AssignmentDebrief';

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), single: vi.fn() }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => {
  const state = { user: { id: 'learner' } };
  return { useAuthStore: () => state };
});
vi.mock('../lib/supabase', () => ({
  supabase: {
    from: () => ({
      select() { return this; },
      eq() { return this; },
      single: mocks.single,
    }),
    rpc: mocks.rpc,
  },
}));

const open = () => render(<MemoryRouter initialEntries={['/assignment/a-1/feedback']}><Routes>
  <Route path="/assignment/:assignmentId/feedback" element={<AssignmentDebrief />} />
  <Route path="/assignments" element={<h1>Assignments</h1>} />
</Routes></MemoryRouter>);

describe('Clinical tags on learner feedback', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.rpc.mockResolvedValue({ data: ['Pulmonary', 'COPD', ' pulmonary ', '  '], error: null });
  });

  it('includes the saved tags in both completed feedback and the printable sheet', async () => {
    mocks.single.mockResolvedValue({ data: {
      id: 'a-1', status: 'completed', student_id: 'learner', room: { room_number: '209' },
      communication_score: 3, mdm_score: 4,
    }, error: null });
    const { container } = open();
    const tagLists = await screen.findAllByRole('list', { name: 'Clinical tags' });
    expect(tagLists).toHaveLength(2);
    for (const list of tagLists) expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    for (const list of tagLists) expect(within(list).getByText('COPD')).toBeInTheDocument();
    expect(container.querySelector('#feedback-print-sheet')).toHaveTextContent('Pulmonary');
    expect(screen.getAllByText('3/5')).toHaveLength(2);
    expect(mocks.rpc).toHaveBeenCalledWith('get_completed_assignment_clinical_tags', { p_assignment_id: 'a-1' });
  });

  it('does not open the debrief or expose tags on the active route', async () => {
    mocks.rpc.mockResolvedValue({ data: [], error: null });
    mocks.single.mockResolvedValue({ data: {
      id: 'a-1', status: 'in_progress', student_id: 'learner',
      room: { room_number: '209', expected_diagnosis: 'COPD' },
    }, error: null });
    open();
    expect(await screen.findByRole('heading', { name: 'Assignments' })).toBeInTheDocument();
    expect(screen.queryByText('COPD')).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('shows saved scores while the tag service is pending, then puts its response on both sheets', async () => {
    let respond!: (value: { data: string[]; error: null }) => void;
    mocks.rpc.mockReturnValue(new Promise((resolve) => { respond = resolve; }));
    mocks.single.mockResolvedValue({ data: {
      id: 'a-1', status: 'completed', student_id: 'learner', room: { room_number: '209' },
      communication_score: 3, mdm_score: 4,
    }, error: null });
    open();
    expect(await screen.findAllByText('3/5')).toHaveLength(2);
    expect(screen.queryByText('COPD')).toBeNull();
    expect(screen.getByRole('button', { name: 'Print feedback' })).toBeDisabled();

    await act(async () => respond({ data: ['COPD'], error: null }));
    expect(await screen.findAllByText('COPD')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Print feedback' })).toBeEnabled();
  });

  it('keeps the saved feedback printable when the tag service is unavailable', async () => {
    mocks.rpc.mockRejectedValue(new Error('Clinical metadata service unavailable'));
    mocks.single.mockResolvedValue({ data: {
      id: 'a-1', status: 'completed', student_id: 'learner', room: { room_number: '209' },
      communication_score: 3, mdm_score: 4, feedback_debrief: { strengths: ['Preserved saved assessment.'] },
    }, error: null });
    open();
    expect(await screen.findAllByText('3/5')).toHaveLength(2);
    expect(screen.getAllByText('Preserved saved assessment.')).toHaveLength(2);
    // The review can render before the optional tag request settles.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Print feedback' })).toBeEnabled());
  });

  it('keeps an unscored no-activity attempt free of diagnosis tags', async () => {
    mocks.single.mockResolvedValue({ data: {
      id: 'a-1', status: 'completed', student_id: 'learner', feedback_status: 'completed',
      feedback_debrief: { reason: 'no_learner_activity' }, technical_incomplete: true,
      communication_score: null, mdm_score: null,
    }, error: null });
    open();
    expect(await screen.findAllByText(/Not scored/i)).not.toHaveLength(0);
    expect(screen.queryByText('COPD')).toBeNull();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
