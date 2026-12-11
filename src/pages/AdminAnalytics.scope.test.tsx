import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { analyticsFixture, rawAnalyticsRecord } from '../test/analyticsFixture';
import { safeAnalyticsReturnPath } from '../lib/analyticsScope';

type Result = { data: unknown; error: unknown };
const mocks = vi.hoisted(() => ({
  responses: [] as Array<Promise<Result>>,
  fallback: { data: [], error: null } as Result,
  download: vi.fn(),
  auth: { user: { id: 'synthetic-admin' }, profile: { role: 'school_admin', school_id: 'synthetic-school' }, activeSchoolId: null, setActiveSchoolId: vi.fn() },
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => <span>Synthetic Training School</span> }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/analyticsExport', () => ({ downloadAnalyticsWorkbook: mocks.download }));
vi.mock('../lib/supabase', () => ({ supabase: { from: () => {
  const query = { select: () => query, order: () => query, range: () => query, eq: () => query, in: () => query, or: () => query, limit: () => query,
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => (mocks.responses.shift() ?? Promise.resolve(mocks.fallback))
      // PostgREST reports the exact total when asked; these fixtures are single-page, so it is the page length.
      .then((result) => ({ count: Array.isArray(result.data) ? result.data.length : null, ...result })).then(resolve, reject) };
  return query;
} } }));
import AdminAnalytics from './AdminAnalytics';

const rows = [0, 1, 2, 3].map((i) => rawAnalyticsRecord(analyticsFixture(i)));
const deferred = () => { let resolve!: (value: Result) => void; const promise = new Promise<Result>((r) => { resolve = r; }); return { promise, resolve }; };

/** Stand-in for the admin review page: proves where the link went and offers the same Back link the real page renders. */
function ReviewStub() {
  const [params] = useSearchParams();
  const back = safeAnalyticsReturnPath(params.get('returnTo'));
  return <div><p>Reviewing {params.get('attempt')} ({params.get('panel')})</p>{back && <Link to={back}>Back to Analytics</Link>}</div>;
}
function LocationProbe() { const location = useLocation(); return <output aria-label="location">{location.pathname}{location.search}</output>; }
const renderAt = (entry: string) => render(<MemoryRouter initialEntries={[entry]}><Routes>
  <Route path="/admin/analytics" element={<AdminAnalytics />} />
  <Route path="/admin/assignments" element={<ReviewStub />} />
</Routes><LocationProbe /></MemoryRouter>);
const scopeText = () => screen.getByRole('region', { name: 'Current analytics scope' }).textContent ?? '';
const exportButton = () => screen.getByRole('button', { name: /Download Excel|Preparing Excel/ });

beforeEach(() => { mocks.responses = []; mocks.fallback = { data: rows, error: null }; mocks.download.mockReset(); });

describe('Analytics load states', () => {
  it('loading never renders as zero or empty, and export is blocked until the scope loads', async () => {
    const pending = deferred();
    mocks.responses.push(pending.promise);
    renderAt('/admin/analytics');
    expect(screen.getByText('Loading authorized analytics…')).toBeInTheDocument();
    expect(screen.queryByText('Completed / assigned')).not.toBeInTheDocument();
    expect(screen.queryByText(/No authorized attempts/)).not.toBeInTheDocument();
    expect(screen.queryByText(/0 \/ 0/)).not.toBeInTheDocument();
    expect(exportButton()).toBeDisabled();
    expect(screen.getByText('Excel is available once this scope has finished loading.')).toBeInTheDocument();
    await act(async () => { pending.resolve({ data: rows, error: null }); });
    expect(await screen.findByText('Completed / assigned')).toBeInTheDocument();
    expect(exportButton()).toBeEnabled();
  });

  it('an incomplete retrieval (unique attempts != server count, after one retry) fails visibly instead of showing partial totals', async () => {
    // Server says 10 attempts are in scope but only 4 distinct ones can be retrieved: two passes of (first page, cursor page).
    for (let i = 0; i < 4; i += 1) mocks.responses.push(Promise.resolve({ data: rows, error: null, count: 10 } as Result));
    renderAt('/admin/analytics');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Analytics could not be loaded: Could not retrieve all attempts: retrieved 4 of 10 attempts in scope.');
    expect(screen.queryByText('Completed / assigned')).not.toBeInTheDocument();
    expect(exportButton()).toBeDisabled();
  });

  it('a failed load shows the error with Retry (not an empty state), blocks export, and Retry reloads', async () => {
    mocks.responses.push(Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }));
    renderAt('/admin/analytics');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Analytics could not be loaded: canceling statement due to statement timeout [57014].');
    expect(screen.queryByText(/No authorized attempts/)).not.toBeInTheDocument();
    expect(screen.queryByText('Completed / assigned')).not.toBeInTheDocument();
    expect(exportButton()).toBeDisabled();
    fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Completed / assigned')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the empty state only after a successful empty response, and export stays blocked', async () => {
    mocks.fallback = { data: [], error: null };
    renderAt('/admin/analytics');
    expect(await screen.findByText('No authorized attempts in this school scope yet')).toBeInTheDocument();
    expect(screen.getByText(/Analytics loaded successfully and returned no attempts/)).toBeInTheDocument();
    expect(exportButton()).toBeDisabled();
  });
});

describe('Analytics scope persistence and evidence routing', () => {
  it('restores case, learner, and date scope from the URL, opens the exact attempt in admin review, and comes back with the same scope', async () => {
    const entry = '/admin/analytics?time=custom&from=2026-09-01&to=2026-12-31&case=2&learner=synthetic-learner-3';
    renderAt(entry);
    await screen.findByText('Completed / assigned');
    expect(scopeText()).toContain('Case: Room 305');
    expect(scopeText()).toContain('Learner: Synthetic Learner 4');
    expect(scopeText()).toContain('Dates: 2026-09-01 to 2026-12-31');
    expect(screen.getByLabelText('Case')).toHaveValue('2');
    expect(screen.getByLabelText('Learner')).toHaveValue('synthetic-learner-3');
    expect(screen.getByText('Learner attempts and evidence links (1)')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Open evidence/ }));
    expect(await screen.findByText('Reviewing synthetic-attempt-3 (evidence)')).toBeInTheDocument();
    expect(screen.getByLabelText('location').textContent).toMatch(/^\/admin\/assignments\?/);
    expect(screen.getByLabelText('location').textContent).not.toContain('/assignment/');

    fireEvent.click(screen.getByRole('link', { name: 'Back to Analytics' }));
    await screen.findByText('Completed / assigned');
    expect(screen.getByLabelText('location')).toHaveTextContent(entry);
    expect(scopeText()).toContain('Case: Room 305');
    expect(scopeText()).toContain('Learner: Synthetic Learner 4');
    expect(screen.getByText('Learner attempts and evidence links (1)')).toBeInTheDocument();
  });

  it('writes filter changes to the URL so refresh keeps them', async () => {
    renderAt('/admin/analytics');
    await screen.findByText('Completed / assigned');
    fireEvent.change(screen.getByLabelText('Case'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Last 6 months' }));
    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'in_progress' } });
    const search = new URLSearchParams(screen.getByLabelText('location').textContent!.split('?')[1]);
    expect(search.get('case')).toBe('1');
    expect(search.get('time')).toBe('6m');
    expect(search.get('status')).toBe('in_progress');
  });

  it('exports exactly the on-screen scope, with a readable scope description', async () => {
    renderAt('/admin/analytics?case=1&learner=synthetic-learner-2');
    await screen.findByText('Completed / assigned');
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [exported, scope] = mocks.download.mock.calls[0];
    expect(exported.map((row: { id: string }) => row.id)).toEqual(['synthetic-attempt-2']);
    expect(scope).toContain('Case: Room 202');
    expect(scope).toContain('Learner: Synthetic Learner 3');
    expect(scope).toContain('School: Synthetic Training School');
    expect(screen.getAllByRole('button', { name: /Download/ })).toHaveLength(1);
  });

  it('cohort themes follow the screen scope and use the cohort threshold when no learner is selected', async () => {
    renderAt('/admin/analytics?min=5');
    await screen.findByText('Completed / assigned');
    expect(screen.getByLabelText('Theme scope')).toHaveTextContent('Cohort themes for the scope shown above: 4 assessed attempts from 4 learners');
    expect(screen.getByLabelText('Minimum learners per theme')).toHaveValue('5');
  });

  it('keeps named safety and feedback review within one click, and routes feedback review to the exact attempt', async () => {
    mocks.fallback = { data: [
      rawAnalyticsRecord(analyticsFixture(0, { safetyResult: { level: 'critical', rationale: 'Synthetic unsafe dose' } })),
      rawAnalyticsRecord(analyticsFixture(1, { feedbackStatus: 'failed' })),
    ], error: null };
    renderAt('/admin/analytics?learner=synthetic-learner-1');
    await screen.findByText('Completed / assigned');
    expect(scopeText()).toContain('Learner: Synthetic Learner 2');
    const shortcuts = screen.getByRole('navigation', { name: 'Review shortcuts' });
    expect(within(shortcuts).getByRole('button', { name: 'Safety flags (0)' })).toBeInTheDocument();
    expect(within(shortcuts).getByRole('button', { name: 'Feedback needing review (1)' })).toBeInTheDocument();
    const attemptsDetails = screen.getByText('Learner attempts and evidence links (1)').closest('details')!;
    expect(attemptsDetails).not.toHaveAttribute('open');
    fireEvent.click(within(shortcuts).getByRole('button', { name: 'Learner attempts and evidence (1)' }));
    expect(attemptsDetails).toHaveAttribute('open');
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Learner 2 · Room 305 · Feedback failed/ }));
    expect(await screen.findByText('Reviewing synthetic-attempt-1 (feedback)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Analytics' }));
    await screen.findByText('Completed / assigned');
    expect(scopeText()).toContain('Learner: Synthetic Learner 2');
  });

  it('keeps the headline metrics verifiable for the selected scope: completion, feedback coverage, timing n, both domains and all six subscores', async () => {
    mocks.fallback = { data: [
      rawAnalyticsRecord(analyticsFixture(0)),
      rawAnalyticsRecord(analyticsFixture(1, { feedbackStatus: 'failed' })),
      rawAnalyticsRecord(analyticsFixture(2, { status: 'assigned', completedAt: null, caseStartedAt: null })),
      rawAnalyticsRecord(analyticsFixture(3, { caseStartedAt: '2026-10-03T09:30:00Z' })),
    ], error: null };
    renderAt('/admin/analytics');
    await screen.findByText('Completed / assigned');
    const card = (name: string) => screen.getByText(name).parentElement!;
    expect(card('Completed / assigned')).toHaveTextContent('3 / 4');
    expect(card('Completed with feedback')).toHaveTextContent('2 / 3');
    // Start-to-Complete (20, 20, 50 min) includes pauses; valid n counts attempts with both timestamps, completed n counts every completed attempt.
    expect(screen.getByText(/Average 30 min · median 20 min · valid n = 3 · completed n = 3/)).toBeInTheDocument();
    const domains = screen.getByRole('heading', { name: 'Domain performance and subscores' }).closest('section')!;
    expect(within(domains).getByRole('heading', { name: /Communication/ })).toBeInTheDocument();
    expect(within(domains).getByRole('heading', { name: /Clinical Reasoning/ })).toBeInTheDocument();
    ['Focused information gathering', 'Closed-loop team communication', 'Efficiency deduction', 'Orders / monitoring quality', 'Reasoning / documentation', 'Safety deduction']
      .forEach((label) => expect(within(domains).getByText(label)).toBeInTheDocument());
  });
});
