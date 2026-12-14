import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { buildAttemptReviewPath } from '../lib/analyticsScope';

const mocks = vi.hoisted(() => ({
  listed: [] as Array<Record<string, unknown>>,
  byId: null as Record<string, unknown> | null,
  calls: [] as Array<[string, ...unknown[]]>,
  rpc: vi.fn(),
  auth: { user: { id: 'synthetic-admin' }, profile: { id: 'synthetic-admin', role: 'school_admin', school_id: 'synthetic-school' }, activeSchoolId: null, setActiveSchoolId: vi.fn() },
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => <span>Synthetic Training School</span> }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/supabase', () => ({ supabase: {
  rpc: (...args: unknown[]) => { mocks.rpc(...args); return Promise.resolve({ data: { manifest_version: 1, assignment_id: 'synthetic-attempt-7', generated_at: '2026-10-03T10:30:00Z', events: [], gaps: [] }, error: null }); },
  functions: { invoke: vi.fn() },
  from: (table: string) => {
    const query: Record<string, unknown> = {};
    const chain = (name: string) => (...args: unknown[]) => { mocks.calls.push([`${table}.${name}`, ...args]); return query; };
    ['select', 'eq', 'order', 'or', 'in', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = chain(name); });
    query.maybeSingle = () => { mocks.calls.push([`${table}.maybeSingle`]); return Promise.resolve({ data: mocks.byId, error: null }); };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === 'student_room_assignments' ? mocks.listed : [], error: null }).then(resolve);
    return query;
  },
} }));
import AssignmentManager from './AssignmentManager';

const attempt = (id: string) => ({
  id, student_id: 'synthetic-learner-7', room_id: 2, school_id: 'synthetic-school', status: 'completed', feedback_status: 'completed', is_sandbox: false,
  created_at: '2026-10-01T00:00:00Z', completed_at: '2026-10-03T10:20:00Z', window_start: null, window_end: null, due_date: null,
  nurse_feedback: null, feedback_debrief: null, communication_score: 4, mdm_score: 3,
  student: { id: 'synthetic-learner-7', full_name: 'Synthetic Learner 8', study_year: 1, email: 'learner8@example.invalid', school_id: 'synthetic-school', specialization_interest: null },
  room: { id: 2, room_number: '305', specialty_id: null, difficulty_level: 'intermediate', school_id: 'synthetic-school' },
});
function LocationProbe() { const location = useLocation(); return <output aria-label="location">{location.pathname}{location.search}</output>; }
const renderAt = (entry: string) => render(<MemoryRouter initialEntries={[entry]}><Routes>
  <Route path="/admin/assignments" element={<AssignmentManager />} />
  <Route path="/admin/analytics" element={<p>Analytics page</p>} />
</Routes><LocationProbe /></MemoryRouter>);
const returnTo = '/admin/analytics?case=2&learner=synthetic-learner-7&time=6m';

beforeEach(() => { mocks.listed = [attempt('synthetic-attempt-7'), attempt('synthetic-attempt-8')]; mocks.byId = null; mocks.calls = []; mocks.rpc.mockReset(); });

describe('Analytics evidence deep link into the admin review flow', () => {
  it('opens the evidence timeline for the exact attempt and returns to Analytics with the same scope', async () => {
    renderAt(buildAttemptReviewPath('synthetic-attempt-7', 'evidence', returnTo));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('get_assignment_event_manifest', { p_assignment_id: 'synthetic-attempt-7' }));
    expect(await screen.findByRole('dialog', { name: /Assignment timeline — Synthetic Learner 8, Room 305/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: '← Back to Analytics' }));
    expect(await screen.findByText('Analytics page')).toBeInTheDocument();
    expect(screen.getByLabelText('location')).toHaveTextContent(returnTo);
  });

  it('opens saved feedback review for the exact attempt', async () => {
    renderAt(buildAttemptReviewPath('synthetic-attempt-8', 'feedback', returnTo));
    const dialog = await screen.findByRole('dialog', { name: 'Review feedback' });
    expect(dialog).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalledWith('get_assignment_event_manifest', expect.anything());
    fireEvent.click(screen.getAllByRole('link', { name: 'Back to Analytics' })[0]);
    expect(screen.getByLabelText('location')).toHaveTextContent(returnTo);
  });

  it('reads an unlisted attempt by id within the same school scope, and reports it when not authorized', async () => {
    renderAt(buildAttemptReviewPath('synthetic-attempt-unlisted', 'evidence', returnTo));
    expect(await screen.findByRole('alert')).toHaveTextContent('The linked attempt is not available to you in the current school scope.');
    expect(mocks.calls).toEqual(expect.arrayContaining([
      ['student_room_assignments.eq', 'id', 'synthetic-attempt-unlisted'],
      ['student_room_assignments.eq', 'school_id', 'synthetic-school'],
      ['student_room_assignments.maybeSingle'],
    ]));
    expect(mocks.rpc).not.toHaveBeenCalledWith('get_assignment_event_manifest', expect.anything());
  });

  it('ignores a non-Analytics returnTo (no open redirect)', async () => {
    renderAt('/admin/assignments?attempt=synthetic-attempt-7&panel=evidence&returnTo=https%3A%2F%2Fevil.example');
    await screen.findByRole('dialog', { name: /Assignment timeline/ });
    expect(screen.queryByRole('link', { name: /Back to Analytics/ })).not.toBeInTheDocument();
  });
});
