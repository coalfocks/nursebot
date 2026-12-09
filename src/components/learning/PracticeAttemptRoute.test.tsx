import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const state = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('../../lib/supabase', () => ({ supabase: { rpc: (...args: unknown[]) => state.rpc(...args) } }));

import PracticeAttemptRoute from './PracticeAttemptRoute';

function renderAt(path: string) {
  render(<MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/practice/:assignmentId" element={<PracticeAttemptRoute><p>ungated practice view</p></PracticeAttemptRoute>} />
    <Route path="/assignment/:assignmentId" element={<p>gated assignment route</p>} />
  </Routes></MemoryRouter>);
}

describe('PracticeAttemptRoute (/practice/:assignmentId)', () => {
  beforeEach(() => { state.rpc.mockReset(); });

  it('opens the learner\'s own practice attempt without the onboarding gate', async () => {
    state.rpc.mockResolvedValue({ data: true, error: null });
    renderAt('/practice/p1');
    await waitFor(() => expect(screen.getByText('ungated practice view')).toBeInTheDocument());
    expect(state.rpc).toHaveBeenCalledWith('learning_library_practice_attempt', { p_assignment_id: 'p1' });
  });

  it.each([
    ['a formal assignment / another learner\'s id', { data: false, error: null }],
    ['an RPC error', { data: null, error: { message: 'boom' } }],
    ['the function not deployed yet', { data: null, error: { message: 'Could not find the function', code: 'PGRST202' } }],
  ])('sends %s to the gated /assignment/:id route', async (_label, result) => {
    state.rpc.mockResolvedValue(result);
    renderAt('/practice/f1');
    await waitFor(() => expect(screen.getByText('gated assignment route')).toBeInTheDocument());
    expect(screen.queryByText('ungated practice view')).toBeNull();
  });

  it('a thrown request also falls back to the gated route', async () => {
    state.rpc.mockRejectedValue(new Error('network'));
    renderAt('/practice/f2');
    await waitFor(() => expect(screen.getByText('gated assignment route')).toBeInTheDocument());
  });

  it('shows a checking state before the server answers (never renders the case early)', () => {
    state.rpc.mockReturnValue(new Promise(() => {}));
    renderAt('/practice/p2');
    expect(screen.getByRole('status')).toHaveTextContent('Opening practice case');
    expect(screen.queryByText('ungated practice view')).toBeNull();
  });
});
