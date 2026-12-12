import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach } from 'vitest';
import AdminFeedbackPrompts from './AdminFeedbackPrompts';

const h = vi.hoisted(() => ({
  profile: { id: 'u1', role: 'super_admin', full_name: 'Connor Super' } as { id: string; role: string; full_name: string },
  loadPrompts: vi.fn(), savePrompt: vi.fn(), loadRevisionList: vi.fn(), loadRevision: vi.fn(),
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ profile: h.profile }) }));
vi.mock('../lib/feedbackPrompts', async () => {
  const real = await vi.importActual<typeof import('../lib/feedbackPrompts')>('../lib/feedbackPrompts');
  return { ...real, loadPrompts: h.loadPrompts, savePrompt: h.savePrompt, loadRevisionList: h.loadRevisionList, loadRevision: h.loadRevision };
});

const COMM = 'Return communication_breakdown with focused_information_gathering, closed_loop_team_communication, efficiency_deduction.';
const records = () => [
  { key: 'shared_evaluation', revision: 1, body: 'SHARED LIVE TEXT', content_hash: 'h1', note: null, created_at: '2026-12-11T10:00:00Z', created_by_name: null },
  { key: 'communication', revision: 3, body: COMM, content_hash: 'h2', note: 'tighten', created_at: '2026-12-11T11:00:00Z', created_by_name: 'Connor Super' },
  { key: 'medical_decision_making', revision: 1, body: 'MDM clinical_reasoning_breakdown orders_monitoring_quality clinical_reasoning_documentation safety_deduction safety_result', content_hash: 'h3', note: null, created_at: '2026-12-11T10:00:00Z', created_by_name: null },
  { key: 'written_feedback', revision: 1, body: 'WRITTEN strengths improvements evidence_event_ids insufficient_evidence', content_hash: 'h4', note: null, created_at: '2026-12-11T10:00:00Z', created_by_name: null },
];
const renderAt = (path = '/superadmin/feedback-prompts') => render(
  <MemoryRouter initialEntries={[path]}><Routes>
    <Route path="/superadmin/feedback-prompts" element={<AdminFeedbackPrompts />} />
    <Route path="/dashboard" element={<p>dashboard home</p>} />
  </Routes></MemoryRouter>,
);

afterEach(cleanup);
beforeEach(() => {
  h.profile = { id: 'u1', role: 'super_admin', full_name: 'Connor Super' };
  h.loadPrompts.mockReset().mockResolvedValue(records());
  h.savePrompt.mockReset(); h.loadRevisionList.mockReset(); h.loadRevision.mockReset();
});

describe('Super Admin Feedback Prompts', () => {
  it('shows the four prompts in separate boxes with the saved text and revision', async () => {
    renderAt();
    expect(await screen.findByLabelText('Shared evaluation instructions text')).toHaveValue('SHARED LIVE TEXT');
    expect(screen.getByLabelText('Communication text')).toHaveValue(COMM);
    expect(screen.getByLabelText('Medical Decision-Making text')).toHaveValue(records()[2].body);
    expect(screen.getByLabelText('Written feedback text')).toHaveValue(records()[3].body);
    expect(screen.getByTestId('communication-meta')).toHaveTextContent('Revision 3 · saved by Connor Super');
    expect(screen.getByTestId('shared_evaluation-meta')).toHaveTextContent('seeded from the live text');
  });

  it('a school admin is redirected and nothing is read', async () => {
    h.profile = { id: 'u2', role: 'school_admin', full_name: 'Pat' };
    renderAt();
    expect(await screen.findByText('dashboard home')).toBeInTheDocument();
    expect(h.loadPrompts).not.toHaveBeenCalled();
  });

  it.each(['student', 'test_user'])('a %s is redirected and nothing is read', async (role) => {
    h.profile = { id: 'u3', role, full_name: 'X' };
    renderAt();
    expect(await screen.findByText('dashboard home')).toBeInTheDocument();
    expect(h.loadPrompts).not.toHaveBeenCalled();
  });

  it('saves one prompt with the expected revision, then shows the new revision', async () => {
    h.savePrompt.mockResolvedValue({ revision: 4, content_hash: 'h9', reused: false });
    renderAt();
    const box = await screen.findByLabelText('Communication text');
    const edited = `${COMM} Weigh closed-loop confirmation more.`;
    fireEvent.change(box, { target: { value: edited } });
    fireEvent.change(screen.getByLabelText('Note for this revision (optional)', { selector: '#communication-note' }), { target: { value: 'weight closed loop' } });
    h.loadPrompts.mockResolvedValue(records().map((r) => (r.key === 'communication' ? { ...r, revision: 4, body: edited } : r)));
    fireEvent.click(screen.getByRole('button', { name: 'Save Communication' }));
    await waitFor(() => expect(h.savePrompt).toHaveBeenCalledOnce());
    expect(h.savePrompt.mock.calls[0][0]).toMatchObject({ key: 'communication', expectedRevision: 3, body: edited, note: 'weight closed loop' });
    expect(h.savePrompt.mock.calls[0][0].requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await screen.findByText(/Saved as revision 4/)).toBeInTheDocument();
    expect(screen.getByTestId('communication-meta')).toHaveTextContent('Revision 4');
    // the other boxes were not touched
    expect(h.savePrompt).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Shared evaluation instructions text')).toHaveValue('SHARED LIVE TEXT');
  });

  it('keeps Save disabled until a box changes, and blocks text that drops a required output field', async () => {
    renderAt();
    const save = await screen.findByRole('button', { name: 'Save Communication' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Communication text'), { target: { value: 'Just be nice.' } });
    expect(save).toBeDisabled();
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('must still name: communication_breakdown');
    fireEvent.change(screen.getByLabelText('Communication text'), { target: { value: '' } });
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('cannot be empty');
    expect(h.savePrompt).not.toHaveBeenCalled();
  });

  it('shows a conflict message when someone else saved first', async () => {
    h.savePrompt.mockRejectedValue(new Error('Someone saved a newer revision of this prompt. Reload to see it before saving again.'));
    renderAt();
    fireEvent.change(await screen.findByLabelText('Communication text'), { target: { value: `${COMM} edit` } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Communication' }));
    expect(await screen.findByText(/Someone saved a newer revision/)).toBeInTheDocument();
  });

  it('history loads an older revision into the editor as an unsaved draft', async () => {
    h.loadRevisionList.mockResolvedValue([{ revision: 3, content_hash: 'h2', note: 'tighten', length: 10, created_at: '2026-12-11T11:00:00Z', created_by_name: 'Connor Super' }, { revision: 1, content_hash: 'h0', note: null, length: 9, created_at: '2026-12-11T10:00:00Z', created_by_name: null }]);
    h.loadRevision.mockResolvedValue({ revision: 1, body: `OLD ${COMM}` });
    renderAt();
    await screen.findByLabelText('Communication text');
    fireEvent.click(screen.getAllByRole('button', { name: /History/ })[1]);
    const list = await screen.findByLabelText('Communication revisions');
    fireEvent.click(list.querySelectorAll('button')[1]);
    await waitFor(() => expect(screen.getByLabelText('Communication text')).toHaveValue(`OLD ${COMM}`));
    expect(screen.getByText(/unsaved changes/)).toBeInTheDocument();
    expect(h.savePrompt).not.toHaveBeenCalled();
  });

  it('an unseeded prompt is shown read-only with a notice', async () => {
    h.loadPrompts.mockResolvedValue(records().map((r) => (r.key === 'written_feedback' ? { ...r, revision: null, body: null, content_hash: null, created_at: null } : r)));
    renderAt();
    expect(await screen.findByLabelText('Written feedback text')).toBeDisabled();
    expect(screen.getByText(/has not been seeded yet/)).toBeInTheDocument();
  });
});
