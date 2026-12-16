import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Synthetic only. Chat evidence (chat_messages) is a SECONDARY lookup: its failure must not hide assignments or read
// as "no chat". Primary assignment and scope failures stay fail-closed (error + retry, no rows).
type Result = { data: unknown; error: unknown };
const mocks = vi.hoisted(() => ({
  auth: {
    user: { id: 'syn-admin-a' },
    profile: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' } as Record<string, unknown>,
    activeSchoolId: null as string | null,
    setActiveSchoolId: () => undefined,
  },
  assignmentsBySchool: {} as Record<string, unknown[]>,
  assignmentsError: null as unknown,
  roomsError: null as unknown,
  chatError: null as unknown,
  chatRows: [] as Array<{ assignment_id: string }>,
  invoke: vi.fn(),
  chatCalls: 0,
  assignmentCalls: 0,
  // When set, the assignment list for that school waits for an explicit release (stale-response tests).
  deferred: {} as Record<string, { release: () => void }>,
  deferSchools: new Set<string>(),
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/supabase', () => ({ supabase: {
  rpc: () => Promise.resolve({ data: null, error: null }),
  functions: { invoke: mocks.invoke },
  from: (table: string) => {
    let selected = '';
    let school: string | null = null;
    const query: Record<string, unknown> = {};
    ['order', 'or', 'in', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = () => query; });
    query.eq = (column: string, value: string) => { if (column === 'school_id') school = value; return query; };
    query.select = (cols?: string) => { selected = cols ?? ''; return query; };
    query.maybeSingle = () => Promise.resolve({ data: null, error: null });
    query.then = (resolve: (value: Result) => unknown, reject?: (reason: unknown) => unknown) => {
      let result: Result = { data: [], error: null };
      if (table === 'student_room_assignments' && selected.includes('student:')) {
        mocks.assignmentCalls += 1;
        result = mocks.assignmentsError
          ? { data: null, error: mocks.assignmentsError }
          : { data: mocks.assignmentsBySchool[school ?? 'all'] ?? [], error: null };
        const key = school ?? 'all';
        if (mocks.deferSchools.has(key)) {
          return new Promise<Result>((release) => { mocks.deferred[key] = { release: () => release(result) }; }).then(resolve, reject);
        }
      }
      if (table === 'rooms' && mocks.roomsError) result = { data: null, error: mocks.roomsError };
      if (table === 'chat_messages') {
        mocks.chatCalls += 1;
        result = mocks.chatError ? { data: null, error: mocks.chatError } : { data: mocks.chatRows, error: null };
      }
      return Promise.resolve({...result,count:Array.isArray(result.data)?result.data.length:0}).then(resolve, reject);
    };
    return query;
  },
} }));
import AssignmentManager from './AssignmentManager';

const row = (id: string, roomNumber: string, studentName: string, school: string) => ({
  id, room_id: 7, student_id: `stu-${id}`, school_id: school, status: 'assigned', is_sandbox: false,
  effective_date: '2020-01-01T00:00:00Z', window_start: '2020-01-01T00:00:00Z', window_end: '2031-01-01T00:00:00Z',
  nurse_feedback: null, created_at: '2026-12-14T00:00:00Z',
  student: { id: `stu-${id}`, full_name: studentName, email: `${id}@example.test`, study_year: 1, school_id: school },
  room: { id: 7, room_number: roomNumber, specialty_id: null, difficulty_level: 'beginner', school_id: 'syn-school-c' },
});

const renderPage = () => render(<MemoryRouter><AssignmentManager /></MemoryRouter>);

beforeEach(() => {
  window.localStorage.clear();
  mocks.auth.profile = { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' };
  mocks.auth.activeSchoolId = null;
  mocks.assignmentsBySchool = {
    'syn-school-a': [row('asg-a', 'L&D 04 A', 'Synthetic Student A', 'syn-school-a')],
    'syn-school-b': [row('asg-b', 'B-ROOM', 'Synthetic Student B', 'syn-school-b')],
    all: [row('asg-a', 'L&D 04 A', 'Synthetic Student A', 'syn-school-a')],
  };
  mocks.assignmentsError = null;
  mocks.roomsError = null;
  mocks.chatError = null;
  mocks.chatRows = [];
  mocks.chatCalls = 0;
  mocks.assignmentCalls = 0;
  mocks.deferred = {};
  mocks.deferSchools = new Set();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('Assessment rerun outcomes', () => {
  it.each([
    [{ success: true, assignments_queued: 0, assignments_kept: 1 }, 'Existing feedback was kept. No new review was created.'],
    [{ success: true, assignments_queued: 0, assignments_reused: 1 }, 'Saved scores were reused. No new assessment was generated.'],
    [{ success: true, assignments_queued: 1, assignments_unscored: 1 }, 'Review saved without a score. Open the feedback for details.'],
    [{ success: true, assignments_queued: 0 }, 'No completed assignment was available to review.'],
    [{ success: true, assignments_queued: 1 }, 'Assessment updated.'],
    [{ success: false, errors: ['internal details'] }, 'The assessment could not be confirmed. Check the saved feedback before trying again.'],
    [{ success: false, refusal_codes: { 'asg-a': 'saved_scores_no_activity' } }, 'No learner activity was recorded. The saved scores were kept.'],
    [{ success: false, refusal_codes: { 'asg-a': 'missing_nurse_page' } }, 'No first nurse page was recorded. Existing feedback and grades are unchanged.'],
  ] as const)('reports the actual outcome for %s', async (data, expected) => {
    mocks.assignmentsBySchool['syn-school-a'] = [{
      ...row('asg-a', '210', 'Synthetic Student A', 'syn-school-a'), status: 'completed',
    }];
    const confirm = vi.fn<(message: string) => boolean>().mockReturnValue(true);
    vi.stubGlobal('confirm', confirm);
    const alert = vi.fn();
    vi.stubGlobal('alert', alert);
    mocks.invoke.mockResolvedValueOnce({ data, error: null });
    try {
      renderPage();
      fireEvent.click(await screen.findByRole('button', { name: 'Rerun Assessment' }));
      await waitFor(() => expect(alert).toHaveBeenCalledWith(expected));
      expect(confirm.mock.calls[0][0]).not.toContain('will regenerate');
      expect(mocks.invoke).toHaveBeenCalledWith('rerun-assessments', { body: { assignment_ids: ['asg-a'] } });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('Saved feedback in the assignment list', () => {
  it.each([
    ['failed', 0, 0, 0, false, 'Feedback unavailable', 'Communication 0/5 · MDM 0/5'],
    ['failed', 5, 4, null, false, 'Feedback unavailable', 'Communication 5/5 · MDM 4/5'],
    ['completed', 4, 4, 77, false, 'Feedback provided', 'Communication 4/5 · MDM 4/5'],
    ['completed', 0, null, null, true, 'Feedback provided', 'Communication 0/5'],
    ['completed', null, null, null, true, 'No score assigned', null],
    ['processing', 3, 2, null, false, 'Feedback pending', 'Communication 3/5 · MDM 2/5'],
    ['pending', null, null, null, false, 'Feedback pending', null],
    [null, null, null, 0, false, 'Saved feedback', null],
  ] as const)('shows %s with saved %s and %s, legacy %s', async (feedback_status,communication_score,mdm_score,legacy,technical_incomplete,label,scores) => {
    mocks.assignmentsBySchool['syn-school-a'] = [{
      ...row('assigned', '204', 'Synthetic Student A', 'syn-school-a'), status:'completed',
      feedback_status,communication_score,mdm_score,technical_incomplete,
      nurse_feedback: legacy == null ? null : {overall_score:legacy},
    }];
    renderPage();
    await screen.findByText('Synthetic Student A');
    expect(screen.getByText(label)).toBeInTheDocument();
    if (label !== 'Feedback provided') expect(screen.queryByText('Feedback provided')).toBeNull();
    if (scores) expect(screen.getByText(scores)).toBeInTheDocument();
    else expect(screen.queryByText(/Communication [0-9]/)).toBeNull();
    if (legacy != null) expect(screen.getByText(new RegExp('Legacy score: '+legacy+' '))).toBeInTheDocument();
    expect(screen.getByText('View timeline / Export')).toBeInTheDocument();
  });
});

describe('Assignment list chat evidence', () => {
  it('chat evidence failure: assignments are still listed, evidence shows unavailable (never "no chat")', async () => {
    mocks.chatError = { code: '42P01', message: 'relation "public.chat_messages" does not exist' };
    renderPage();
    expect(await screen.findByText('Synthetic Student A')).toBeInTheDocument();
    expect(screen.getAllByText(/L&D 04 A/).length).toBeGreaterThan(0);
    expect(screen.queryByText('Case Assignments could not be loaded')).not.toBeInTheDocument();
    expect(await screen.findByText('Chat evidence unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry chat evidence' })).toBeInTheDocument();
    expect(screen.queryByText('No persisted chat evidence')).not.toBeInTheDocument();
  });

  it('retry re-fetches chat evidence only and recovers', async () => {
    mocks.chatError = { code: '42P01', message: 'missing' };
    renderPage();
    const retry = await screen.findByRole('button', { name: 'Retry chat evidence' });
    const assignmentCallsBefore = mocks.assignmentCalls;
    const chatCallsBefore = mocks.chatCalls;
    mocks.chatError = null;
    mocks.chatRows = [{ assignment_id: 'asg-a' }];
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText('Chat evidence unavailable')).not.toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Retry chat evidence' })).not.toBeInTheDocument();
    expect(screen.queryByText('No persisted chat evidence')).not.toBeInTheDocument();
    expect(mocks.chatCalls).toBe(chatCallsBefore + 1);
    expect(mocks.assignmentCalls).toBe(assignmentCallsBefore);
    expect(screen.getByText('Synthetic Student A')).toBeInTheDocument();
  });

  it('confirmed empty chat shows the "No persisted chat evidence" label', async () => {
    mocks.chatRows = [];
    renderPage();
    expect(await screen.findByText('No persisted chat evidence')).toBeInTheDocument();
    expect(screen.queryByText('Chat evidence unavailable')).not.toBeInTheDocument();
  });

  it('super admin behaves the same on a chat evidence failure', async () => {
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    mocks.chatError = { code: '42P01', message: 'missing' };
    renderPage();
    expect(await screen.findByText('Synthetic Student A')).toBeInTheDocument();
    expect(await screen.findByText('Chat evidence unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No persisted chat evidence')).not.toBeInTheDocument();
  });
});

describe('Assignment list fail-closed paths', () => {
  it('primary assignment query failure: error + retry, no rows', async () => {
    mocks.assignmentsError = { code: 'PGRST000', message: 'assignment list unavailable' };
    renderPage();
    expect(await screen.findByText('Case Assignments could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('Synthetic Student A')).not.toBeInTheDocument();
    expect(mocks.chatCalls).toBe(0);
    mocks.assignmentsError = null;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Synthetic Student A')).toBeInTheDocument();
  });

  it('scope/visibility query failure: closed, no rows', async () => {
    mocks.roomsError = { code: '42501', message: 'permission denied for rooms' };
    renderPage();
    expect(await screen.findByText('Case Assignments could not be loaded')).toBeInTheDocument();
    expect(screen.queryByText('Synthetic Student A')).not.toBeInTheDocument();
  });

  it('school admin without a school is refused before any assignment read', async () => {
    mocks.auth.profile = { id: 'syn-admin-x', role: 'school_admin', school_id: null };
    renderPage();
    expect(await screen.findByText('Case Assignments could not be loaded')).toBeInTheDocument();
    expect(mocks.assignmentCalls).toBe(0);
    expect(screen.queryByText('Synthetic Student A')).not.toBeInTheDocument();
  });

  it('stale response on school switch: the older school list never renders', async () => {
    mocks.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    mocks.auth.activeSchoolId = 'syn-school-a';
    mocks.deferSchools = new Set(['syn-school-a']);
    const view = renderPage();
    await waitFor(() => expect(mocks.deferred['syn-school-a']).toBeDefined());
    // Switch to school B before school A's response arrives.
    mocks.auth.activeSchoolId = 'syn-school-b';
    view.rerender(<MemoryRouter><AssignmentManager /></MemoryRouter>);
    expect(await screen.findByText('Synthetic Student B')).toBeInTheDocument();
    await act(async () => { mocks.deferred['syn-school-a'].release(); await Promise.resolve(); });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Synthetic Student A')).not.toBeInTheDocument();
    expect(screen.getByText('Synthetic Student B')).toBeInTheDocument();
  });
});
