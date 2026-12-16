import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import AdminDashboard from './AdminDashboard';

const state = vi.hoisted(() => ({
  auth: { user: { id: 'staff' }, profile: { id: 'staff', role: 'school_admin', school_id: 'A' as string | null }, activeSchoolId: null as string | null },
  fetch: vi.fn<typeof fetch>(),
}));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => state.auth }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('./StudentDashboard', () => ({ default: () => null }));
vi.mock('./TestRooms', () => ({ default: () => null }));
vi.mock('../lib/supabase', async () => {
  const { createClient } = await import('@supabase/supabase-js');
  return { supabase: createClient('https://simulation.invalid', 'fixture', {
    auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: state.fetch },
  }) };
});

const record = (id: string, role = 'student') => ({
  id, student_id: id, student: { id, role }, school_id: 'A', is_sandbox: false, created_at: null,
  status: 'completed', feedback_status: 'completed', communication_score: 0, mdm_score: 4, grade: null,
});
const answer = (items: unknown[], count: number) => new Response(JSON.stringify(items), {
  headers: { 'Content-Range': '*/' + count, 'Content-Type': 'application/json' },
});
const app = () => <MemoryRouter><AdminDashboard /></MemoryRouter>;
const card = (name: string) => within(screen.getByText(name).closest('article')!);
let unavailable = false;
let incomplete = false;

beforeEach(() => {
  unavailable = false;
  incomplete = false;
  state.auth.profile = { id: 'staff', role: 'school_admin', school_id: 'A' };
  state.auth.activeSchoolId = null;
  state.fetch.mockReset().mockImplementation(async (input, options) => {
    const url = new URL(String(input));
    const params = url.searchParams;
    if (url.pathname.endsWith('/profiles')) return answer([], params.has('role') ? 4 : 0);
    if (url.pathname.endsWith('/rooms')) {
      if (unavailable) return new Response('{}', { status: 503 });
      return answer([], params.get('or')?.includes('available_school_ids.eq.{}') ? 11 : 12);
    }
    if (options?.method === 'HEAD') return answer([], 5);
    const page = params.has('or') ? [
      { ...record('b'), feedback_status: null }, { ...record('a'), status: 'cancelled' },
    ] : [record('d'), record('c', 'test_user')];
    const school = params.get('school_id')?.slice(3) ?? 'A';
    return answer(page.map(row => ({ ...row, school_id: school })), incomplete ? 6 : 4);
  });
});

it('matches Analytics across short pages, dropping test users and counting every outstanding review', async () => {
  render(app());
  await screen.findByText('Cohort analytics');
  expect(card('Case Assignments').getByText('2 completed')).toBeVisible();
  expect(card('Average Score').getByText('2')).toBeVisible();
  expect(card('Active Rooms').getByText('11')).toBeVisible();
  expect(screen.getByText('2/3 learners')).toBeVisible();
  expect(screen.getByText('1/2 completed')).toBeVisible();
  expect(screen.getByRole('link', { name: /Review outstanding feedback/ })).toHaveAttribute('href', '/admin/analytics?focus=waiting');
});

it('shows neither zero totals nor the last school on an error and lets the admin retry', async () => {
  state.auth.profile.role = 'super_admin';
  state.auth.activeSchoolId = 'A';
  const view = render(app());
  await screen.findByText('Cohort analytics');
  unavailable = true;
  state.auth.activeSchoolId = 'B';
  view.rerender(app());
  await screen.findByRole('alert');
  expect(screen.queryByText('Case Assignments')).toBeNull();
  expect(screen.queryByText(/Total active rooms/)).toBeNull();
  unavailable = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry dashboard' }));
  await screen.findByText('Cohort analytics');
  expect(screen.getByRole('link', { name: /Review outstanding feedback/ })).toHaveAttribute('href', '/admin/analytics?school=B&focus=waiting');
});

it('withholds partially retrieved results until a complete retry', async () => {
  incomplete = true;
  render(app());
  await screen.findByRole('alert');
  expect(screen.queryByText('Cohort analytics')).toBeNull();
  incomplete = false;
  fireEvent.click(screen.getByRole('button', { name: 'Retry dashboard' }));
  await waitFor(() => expect(screen.getByText('Cohort analytics')).toBeVisible());
});

it('does not request global data if a school administrator has no school', async () => {
  state.auth.profile.school_id = null;
  render(app());
  expect(await screen.findByRole('alert')).toHaveTextContent(/school/i);
  expect(state.fetch).not.toHaveBeenCalled();
});

