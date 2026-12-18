import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation, useSearchParams } from 'react-router-dom';
import { analyticsFixture, rawAnalyticsRecord } from '../test/analyticsFixture';
import { safeAnalyticsReturnPath } from '../lib/analyticsScope';

type Result = { data: unknown; error: unknown };
const mocks = vi.hoisted(() => ({
  signals: [] as AbortSignal[],
  reads: [] as Array<{ columns: string; filters: Record<string, unknown> }>,
  responses: [] as Array<Promise<Result>>,
  fallback: { data: [], error: null } as Result,
  download: vi.fn(),
  auth: { user: { id: 'synthetic-admin' }, profile: { id: 'synthetic-admin', role: 'school_admin', school_id: 'synthetic-school' as string | null }, activeSchoolId: null as string | null, setActiveSchoolId: vi.fn() },
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => <span>Synthetic Training School</span> }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/analyticsExport', () => ({ downloadAnalyticsWorkbook: mocks.download }));
vi.mock('../lib/supabase', () => ({ supabase: { from: () => {
  const read = { columns: '', filters: {} as Record<string, unknown> };
  const query = { abortSignal: (signal: AbortSignal) => { mocks.signals.push(signal); return query; }, select: (columns: string) => { read.columns = columns; mocks.reads.push(read); return query; }, order: () => query, range: () => query, eq: (column: string, value: unknown) => { read.filters[column] = value; return query; }, in: () => query, or: () => query, limit: () => query,
    then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => (mocks.responses.shift() ?? Promise.resolve(mocks.fallback))
      .then(result => {
        if (!Array.isArray(result.data) || !read.columns.includes('room_id')) return result;
        const data = result.data.filter(row => ['student_id', 'room_id'].every(key =>
          !(key in read.filters) || row[key] === read.filters[key]));
        // A directory response deliberately has no scores, comments or assessment status.
        const selected = data.map(row => read.columns.includes('feedback_debrief') ? row
          : Object.fromEntries(Object.entries(row).filter(([key]) =>
            ['id', 'school_id', 'is_sandbox', 'student_id', 'room_id', 'created_at', 'student', 'room', 'school'].includes(key))));
        return { ...result, data: selected };
      })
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
  return <div><p>Reviewing {params.get('attempt')} ({params.get('panel')})</p>{back && <Link to={back} state={{ reviewedAttempt: params.get('attempt') }}>Back to Analytics</Link>}</div>;
}
function LocationProbe() { const location = useLocation(); return <output aria-label="location">{location.pathname}{location.search}</output>; }
const renderAt = (entry: string) => render(<MemoryRouter initialEntries={[entry]}><Routes>
  <Route path="/admin/analytics" element={<AdminAnalytics />} />
  <Route path="/admin/assignments" element={<ReviewStub />} />
</Routes><LocationProbe /></MemoryRouter>);
const scopeText = () => screen.getByRole('region', { name: 'Current analytics scope' }).textContent ?? '';
const exportButton = () => screen.getByRole('button', { name: /Download Excel|Preparing Excel/ });

beforeEach(() => {
  mocks.responses = [];
  mocks.signals = [];
  mocks.reads = [];
  mocks.fallback = { data: rows, error: null };
  mocks.download.mockReset();
  mocks.auth.profile.id = 'synthetic-admin';
  mocks.auth.profile.school_id = 'synthetic-school';
  mocks.auth.profile.role = 'school_admin';
  mocks.auth.activeSchoolId = null;
  mocks.auth.setActiveSchoolId.mockReset().mockImplementation((value: string | null) => { mocks.auth.activeSchoolId = value; });
});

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

  it('cancels a pending page on scope change and ignores late results', async () => {
    const pending = deferred();
    mocks.responses.push(pending.promise);
    renderAt('/admin/analytics');
    await waitFor(() => expect(mocks.responses).toHaveLength(0));
    const first = mocks.signals[0];
    fireEvent.click(screen.getByRole('checkbox', { name: /Include test/ }));
    expect(await screen.findByText('Completed / assigned')).toBeInTheDocument();
    expect(first?.aborted).toBe(true);
    expect(mocks.signals[mocks.signals.length - 1]?.aborted).toBe(false);
    await act(async () => { pending.resolve({ data: [], error: null }); });
    expect(exportButton()).toBeEnabled();
  });

  it('a failed load shows the error with Retry (not an empty state), blocks export, and Retry reloads', async () => {
    for (let i = 0; i < 2; i += 1) mocks.responses.push(Promise.resolve({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }));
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

    fireEvent.click(screen.getByRole('button', { name: /^Open evidence$/ }));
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

  it('restores an explicit all-schools review scope after the active school changes', async () => {
    mocks.auth.profile.role = 'super_admin';
    const entry = '/admin/analytics?school=all&case=1&learner=synthetic-learner-0';
    renderAt(entry);
    await screen.findByText('Completed / assigned');
    fireEvent.click(screen.getByRole('button', { name: /^Open evidence$/ }));
    await screen.findByText('Reviewing synthetic-attempt-0 (evidence)');
    mocks.auth.activeSchoolId = 'another-school';
    fireEvent.click(screen.getByRole('link', { name: 'Back to Analytics' }));
    await screen.findByText('Completed / assigned');
    expect(scopeText()).toContain('School: All schools');
    expect(mocks.auth.setActiveSchoolId).toHaveBeenCalledWith(null);
    expect(screen.getByLabelText('location')).toHaveTextContent(entry);
  });

  it('allows a bedside-only download and carries the status into the return link', async () => {
    mocks.fallback = { data: [rows[0], {...rows[1],status:'bedside',completed_at:null,feedback_status:'pending'}],error:null };
    renderAt('/admin/analytics');
    await screen.findByText('Completed / assigned');
    fireEvent.change(screen.getByLabelText('Status'), {target:{value:'bedside'}});
    expect(screen.getByLabelText('location')).toHaveTextContent('status=bedside');
    fireEvent.click(exportButton());
    await waitFor(()=>expect(mocks.download).toHaveBeenCalledTimes(1));
    const [exported,summary,back]=mocks.download.mock.calls[0];
    expect(exported).toEqual([expect.objectContaining({id:rows[1].id,status:'bedside'})]);
    expect(summary).toContain('Status: bedside');
    expect(back).toContain('status=bedside');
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

  it('pins Excel review dates while the dashboard keeps the rolling filter', async () => {
    const stamp = new Date().toISOString();
    mocks.fallback = {data:[rawAnalyticsRecord(analyticsFixture(2, {roomId:1,completedAt:stamp}))],error:null};
    renderAt('/admin/analytics?time=6m&case=1&learner=synthetic-learner-2');
    await screen.findByText('Completed / assigned');
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [exported, summary, path] = mocks.download.mock.calls[0];
    const params = new URLSearchParams(path.split('?')[1]);
    expect(exported).toHaveLength(1);
    expect(params.get('time')).toBe('custom');
    expect(params.get('case')).toBe('1');
    expect(params.get('learner')).toBe('synthetic-learner-2');
    expect(params.get('to')).toBe(stamp.slice(0,10));
    expect(params.get('from')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(summary).toContain(params.get('from')+' to '+params.get('to')+' UTC');
    expect(screen.getByLabelText('location')).toHaveTextContent('time=6m');
  });

  it('exports exactly the on-screen scope, with a readable scope description', async () => {
    renderAt('/admin/analytics?case=1&learner=synthetic-learner-2');
    await screen.findByText('Completed / assigned');
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [exported, scope, returnTo] = mocks.download.mock.calls[0];
    expect(exported.map((row: { id: string }) => row.id)).toEqual(['synthetic-attempt-2']);
    expect(scope).toContain('Case: Room 202');
    expect(scope).toContain('Learner: Synthetic Learner 3');
    expect(scope).toContain('School: Synthetic Training School');
    expect(returnTo).toBe('/admin/analytics?case=1&learner=synthetic-learner-2');
    expect(screen.getAllByRole('button', { name: /Download/ })).toHaveLength(1);
  });

  it('offers separate specialty choices for one room with two specialties', async () => {
    const first = rawAnalyticsRecord(analyticsFixture(0));
    const second = rawAnalyticsRecord(analyticsFixture(1));
    const dual = { ...first, room: { ...first.room, specialty_ids: ['medicine', 'surgery', 'medicine'] } };
    const single = { ...second, room: { ...second.room, specialty_ids: ['medicine'] } };
    mocks.responses.push(
      Promise.resolve({ data: [dual, single], error: null }),
      Promise.resolve({ data: [{ id: 'medicine', name: 'Medicine' }, { id: 'surgery', name: 'Surgery' }], error: null }),
    );
    renderAt('/admin/analytics?specialty=Surgery');
    await screen.findByText('Completed / assigned');
    const select = screen.getByLabelText('Specialty');
    expect(within(select).getByRole('option', { name: 'Medicine' })).toBeInTheDocument();
    expect(within(select).getByRole('option', { name: 'Surgery' })).toBeInTheDocument();
    expect(select).toHaveValue('Surgery');
    expect(screen.getByText('Learner attempts and evidence links (1)')).toBeInTheDocument();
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

  it('shows the full scoped feedback review count and opens a record beyond the first twelve', async () => {
    mocks.fallback = { data: Array.from({ length: 13 }, (_, index) => rawAnalyticsRecord(analyticsFixture(index, { feedbackStatus: 'failed' }))), error: null };
    renderAt('/admin/analytics');
    const shortcut = await screen.findByRole('button', { name: 'Feedback needing review (13)' });
    fireEvent.click(shortcut);
    fireEvent.click(screen.getByRole('button', { name: 'Next feedback reviews' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next feedback reviews' }));
    fireEvent.click(screen.getByRole('button', { name: /Synthetic Learner 13 · Room 202 · Feedback failed/ }));
    expect(await screen.findByText('Reviewing synthetic-attempt-12 (feedback)')).toBeInTheDocument();
  });

  it('opens attempts for an activity date while retaining case and status filters', async () => {
    renderAt('/admin/analytics?case=2&status=completed');
    await screen.findByText('Completed / assigned');
    const trends = screen.getByText('Activity trends and cohort comparison').closest('details')!;
    trends.open = true;
    const dateLink = within(trends).getByRole('button', { name: 'Show attempts on 2026-10-03' });
    fireEvent.click(dateLink);
    expect(screen.getByLabelText('location')).toHaveTextContent('/admin/analytics?time=custom&from=2026-10-03&to=2026-10-03&case=2&status=completed');
    expect(screen.getByText('Learner attempts and evidence links (2)').closest('details')).toHaveAttribute('open');
  });

  it('opens a completed attempt’s saved feedback directly from the scoped learner list', async () => {
    const entry = '/admin/analytics?case=2&status=completed&learner=synthetic-learner-3';
    renderAt(entry);
    const shortcut = await screen.findByRole('button', { name: 'Learner attempts and evidence (1)' });
    fireEvent.click(shortcut);
    const list = screen.getByText('Learner attempts and evidence links (1)').closest('details')!;
    fireEvent.click(within(list).getByRole('button', { name: 'Open saved feedback' }));
    expect(await screen.findByText('Reviewing synthetic-attempt-3 (feedback)')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Back to Analytics' }));
    expect(screen.getByLabelText('location')).toHaveTextContent(entry);
  });
});

it('distinguishes the saved unscored outcome in the scoped learner list without sending it back to processing', async () => {
  const row = rawAnalyticsRecord(analyticsFixture(2, {
    communicationScore:null, mdmScore:null, overallScore:null, communicationBreakdown:null, mdmBreakdown:null,
    feedbackDebrief:{technical_incomplete:true,reason:'no_learner_activity'},
  }));
  mocks.fallback={data:[row], error:null};
  renderAt('/admin/analytics');
  fireEvent.click(await screen.findByRole('button',{name:'Learner attempts and evidence (1)'}));
  expect(screen.getByRole('button',{name:'Feedback needing review (0)'})).toBeVisible();
  const section=screen.getByText('Learner attempts and evidence links (1)').closest('details')!;
  expect(within(section).getByText('Not scored · No learner activity')).toBeVisible();
  fireEvent.click(within(section).getByRole('button',{name:'Open saved feedback'}));
  expect(await screen.findByText('Reviewing synthetic-attempt-2 (feedback)')).toBeVisible();
});

it('offers saved feedback only on completed attempts even with stale feedback flags', async () => {
  mocks.fallback = {data: [rawAnalyticsRecord(analyticsFixture(0, {status:'in_progress', feedbackStatus:'completed',completedAt:null})),
    rawAnalyticsRecord(analyticsFixture(1))], error:null};
  renderAt('/admin/analytics');
  await screen.findByText('Completed / assigned');
  expect(screen.getAllByRole('button', {name:'Open evidence'})).toHaveLength(2);
  expect(screen.getAllByRole('button', {name:'Open saved feedback'})).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', {name:'Open saved feedback'}));
  expect(await screen.findByText('Reviewing synthetic-attempt-1 (feedback)')).toBeInTheDocument();
});

it('distinguishes saved coverage from actual learner evaluations and theme samples', async () => {
  const row = rawAnalyticsRecord(analyticsFixture(2, {
    communicationScore:null, mdmScore:null, overallScore:null, communicationBreakdown:null, mdmBreakdown:null,
    feedbackDebrief:{technical_incomplete:true,reason:'no_learner_activity'},
  }));
  mocks.fallback={data:[row], error:null};
  renderAt('/admin/analytics?learner=synthetic-learner-2');
  await screen.findByRole('button',{name:'Learner attempts and evidence (1)'});
  expect(screen.getByLabelText('Theme scope')).toHaveTextContent('0 assessed attempts');
  expect(screen.getByText(/1 unscored attempt/)).toBeVisible();
  expect(screen.queryByText(/1 evaluated case/)).toBeNull();
  expect(screen.getByRole('button',{name:'Feedback needing review (0)'})).toBeVisible();
});

describe('Analytics report integrity', () => {
  it.each(['attempts','specialties'])('stops when %s never responds and ignores its late reply', async phase => {
    vi.useFakeTimers();
    try {
      const slow = deferred();
      if (phase === 'specialties') {
        mocks.responses.push(Promise.resolve({ data: [{ ...rows[0], room: { ...rows[0].room, specialty_id: 'im' } }], error: null }));
      }
      mocks.responses.push(slow.promise);
      renderAt('/admin/analytics');
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(mocks.signals.length).toBe(phase === 'attempts' ? 1 : 2);
      await act(async () => { await vi.advanceTimersByTimeAsync(31000); });
      expect(screen.getByRole('alert')).toHaveTextContent(/too long/i);
      expect(mocks.signals[0].aborted).toBe(true);
      expect(exportButton()).toBeDisabled();
      fireEvent.click(screen.getByRole('button', {name:/retry/i}));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(scopeText()).toContain('4 attempts');
      await act(async () => { slow.resolve({data:[],error:null}); });
      expect(scopeText()).toContain('4 attempts');
    } finally { vi.useRealTimers(); }
  });

  it.each(['school','account'])('waits for a matching %s and never queries all schools during sign-in', async part => {
    const auth = mocks.auth.profile;
    if (part === 'account') auth.id='other';
    else auth.school_id='';
    renderAt('/admin/analytics?school=all');
    await act(async () => { await Promise.resolve(); });
    expect(mocks.signals).toHaveLength(0);
    expect(screen.queryByText('Completed / assigned')).toBeNull();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it.each([
    ['school',{school_id:'other'}],
    ['sandbox',{is_sandbox:true}],
    ['room',{room:{...rows[0].room,id:100000}}],
    ['learner',{student:{...rows[0].student,id:'other'}}],
    ['school label',{school:{...rows[0].school,id:'other'}}],
  ])('discards a mismatched %s without displaying or exporting any partial list',async (_,patch)=>{
    mocks.fallback = {data:[rows[1],{...rows[0],...patch}],error:null};
    renderAt('/admin/analytics');
    await act(async () => {await Promise.resolve();});
    expect(screen.getByRole('alert')).toHaveTextContent(/match/i);
    expect(exportButton()).toBeDisabled();
    expect(screen.queryByText('Completed / assigned')).toBeNull();
  });

  it('shows reversed dates as a filter error and recovers in place',async()=>{
    renderAt('/admin/analytics?time=custom&from=2026-10-04&to=2026-10-03');
    await act(async () => {await Promise.resolve();});
    expect(screen.getByRole('alert')).toHaveTextContent(/end date/i);
    expect(exportButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('From'),{target:{value:'2026-10-03'}});
    expect(scopeText()).toContain('4 attempts');
    expect(exportButton()).toBeEnabled();
    expect(mocks.signals).toHaveLength(1);
  });

  it('blocks a malformed calendar date instead of broadening the report silently', async () => {
    renderAt('/admin/analytics?time=custom&from=2026-02-30&to=2026-11-30');
    await act(async () => {await Promise.resolve();});
    expect(screen.getByRole('alert')).toHaveTextContent(/valid date/i);
    fireEvent.change(screen.getByLabelText('Review focus'),{target:{value:'critical'}});
    expect(screen.getByRole('alert')).toHaveTextContent(/valid date/i);
    expect(screen.getByLabelText('location').textContent).toContain('from=2026-02-30');
    expect(exportButton()).toBeDisabled();
    expect(screen.queryByText('Completed / assigned')).toBeNull();
  });
});

it('filters the dashboard to critical cases, keeps review focus through an evidence visit and exports the same row', async () => {
  mocks.fallback={data:[
    rawAnalyticsRecord(analyticsFixture(0,{safetyResult:{level:'critical',rationale:'Synthetic missed step'}})),
    rawAnalyticsRecord(analyticsFixture(1,{safetyResult:{level:'concern'}})),
    rawAnalyticsRecord(analyticsFixture(2,{status:'bedside',safetyResult:{level:'critical'}})),
  ],error:null};
  renderAt('/admin/analytics?time=custom&from=2026-10-01&to=2026-10-03');
  await screen.findByText('Completed / assigned');
  expect(screen.getByRole('img',{name:/2 completed.*2 saved scores/i})).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Review focus'),{target:{value:'critical'}});
  expect(scopeText()).toContain('1 attempt in scope');
  expect(scopeText()).toContain('Critical safety flags');
  expect(screen.getByRole('img',{name:'1 completed attempt, 1 saved score'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Open evidence'}));
  await screen.findByText('Reviewing synthetic-attempt-0 (evidence)');
  fireEvent.click(screen.getByRole('link',{name:'Back to Analytics'}));
  await screen.findByText('Completed / assigned');
  expect(screen.getByLabelText('Review focus')).toHaveValue('critical');
  fireEvent.click(exportButton());
  await waitFor(()=>expect(mocks.download).toHaveBeenCalledOnce());
  const [picked,description,path]=mocks.download.mock.calls[0];
  expect(picked.map((r:{id:string})=>r.id)).toEqual(['synthetic-attempt-0']);
  expect(description).toContain('Critical safety flags');
  expect(path).toContain('focus=critical');
  fireEvent.click(screen.getByRole('button',{name:'Clear review focus'}));
  expect(scopeText()).toContain('3 attempts in scope');
  expect(screen.getByLabelText('From')).toHaveValue('2026-10-01');
});

describe('Excel scope changes during generation', () => {
  it('cancels the old workbook on a filter change and ignores a late failure', async () => {
    const first = deferred();
    mocks.download.mockImplementationOnce(async () => {
      await first.promise;
      throw new Error('Stale workbook failure');
    });
    renderAt('/admin/analytics');
    await screen.findByText('Completed / assigned');
    fireEvent.click(exportButton());
    const request = mocks.download.mock.calls[0][3] as AbortSignal;
    expect(request.aborted).toBe(false);
    fireEvent.change(screen.getByLabelText('Case'), { target: { value: '1' } });
    expect(request.aborted).toBe(true);
    expect(exportButton()).toBeEnabled();
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(2));
    expect(mocks.download.mock.calls[1][0]).toHaveLength(2);
    await act(async () => first.resolve({ data: null, error: null }));
    expect(screen.queryByText(/Stale workbook failure/)).toBeNull();
  });

  it('cancels a pending report when leaving the page', async () => {
    const pending = deferred();
    mocks.download.mockReturnValueOnce(pending.promise);
    const view = renderAt('/admin/analytics');
    await screen.findByText('Completed / assigned');
    fireEvent.click(exportButton());
    const request = mocks.download.mock.calls[0][3] as AbortSignal;
    view.unmount();
    expect(request.aborted).toBe(true);
    await act(async () => pending.resolve({ data: null, error: null }));
  });

  it('does not silently drop rows from a filtered report when specialty names are incomplete', async () => {
    const room = { ...rows[0].room, specialty_ids: ['medicine', 'surgery'] };
    mocks.responses.push(
      Promise.resolve({ data: [{ ...rows[0], room }], error: null }),
      Promise.resolve({ data: [{ id: 'medicine', name: 'Medicine' }], error: null }),
    );
    renderAt('/admin/analytics?specialty=Surgery');
    expect(await screen.findByRole('alert')).toHaveTextContent(/specialty names could not be loaded/i);
    expect(scopeText()).not.toContain('0 attempts in scope');
    expect(exportButton()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Specialty'), { target: { value: 'all' } });
    await screen.findByText('Completed / assigned');
    expect(scopeText()).toContain('1 attempt in scope');
    expect(exportButton()).toBeEnabled();
  });
});

describe('Clinical topic scope', () => {
  const tagged = rows.map((row, i) => ({ ...row, room: { ...row.room,
    room_clinical_tags: i % 2 ? { labels: ['Diabetes', 'Type 2 diabetes'] } : { labels: ['COPD'] },
  } }));
  const missing = { code: 'PGRST200', message: "Could not find a relationship between 'rooms' and 'room_clinical_tags' in the schema cache" };

  it('carries the same matching attempts through evidence, back, Excel and reset', async () => {
    mocks.fallback = { data: tagged, error: null };
    renderAt('/admin/analytics');
    const selector = await screen.findByLabelText('Clinical tag');
    fireEvent.change(selector, { target: { value: 'Diabetes' } });
    expect(scopeText()).toContain('2 attempts');
    expect(scopeText()).toContain('Clinical tag: Diabetes');
    fireEvent.click(screen.getAllByRole('button', { name: 'Open evidence' })[0]);
    fireEvent.click(await screen.findByText('Back to Analytics'));
    await waitFor(() => expect(screen.getByLabelText('Clinical tag')).toHaveValue('Diabetes'));
    await waitFor(() => expect(exportButton()).toBeEnabled());
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalled());
    const [selected, description, url] = mocks.download.mock.calls[0];
    expect(selected.map((item: {id: string}) => item.id)).toEqual([rows[1].id, rows[3].id]);
    expect(description).toContain('Clinical tag: Diabetes');
    expect(url).toContain('tag=Diabetes');
    fireEvent.click(screen.getByRole('button', { name: 'Reset filters' }));
    expect(scopeText()).toContain('4 attempts');
  });

  it('keeps a stale tag visible with zero matches rather than switching it to all', async () => {
    mocks.fallback = { data: tagged, error: null };
    renderAt('/admin/analytics?tag=Retired');
    await waitFor(() => expect(scopeText()).toContain('0 attempts'));
    expect(screen.getByLabelText('Clinical tag')).toHaveValue('Retired');
    expect(exportButton()).toBeDisabled();
  });

  it('preserves existing unfiltered reporting before the tag migration', async () => {
    mocks.responses.push(Promise.resolve({ data: null, error: missing }));
    renderAt('/admin/analytics');
    await waitFor(() => expect(scopeText()).toContain('4 attempts'));
    expect(screen.getByText(/Clinical tags are unavailable/)).toBeVisible();
    expect(exportButton()).toBeEnabled();
  });

  it('does not broaden a filtered report if tag support is missing', async () => {
    mocks.responses.push(Promise.resolve({ data: null, error: missing }));
    renderAt('/admin/analytics?tag=COPD');
    await waitFor(() => expect(screen.getByText(/Clinical tags are unavailable/)).toBeVisible());
    expect(exportButton()).toBeDisabled();
    expect(screen.queryByText('Completed / assigned')).not.toBeInTheDocument();
  });

  it('allows clearing just an unavailable tag without widening dates or changing the learner', async () => {
    mocks.responses.push(Promise.resolve({data: null, error: missing}));
    const kept = new URLSearchParams({time:'custom', from:'2026-10-03', to:'2026-10-03', status:'completed', case:'2', learner:'synthetic-learner-1'});
    renderAt('/admin/analytics?tag=Cardiology&' + kept);
    const clear = await screen.findByRole('button', {name:'Clear clinical tag'});
    expect(exportButton()).toBeDisabled();
    expect(screen.getByRole('button', {name:'Print current view'})).toBeDisabled();
    expect(scopeText()).not.toContain('0 attempts');
    fireEvent.click(clear);
    await waitFor(() => expect(scopeText()).toContain('1 attempt in scope'));
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [selected,,path] = mocks.download.mock.calls[0];
    expect(selected.map((item:{id:string}) => item.id)).toEqual([rows[1].id]);
    expect(Object.fromEntries(new URL(path,'https://qa.invalid').searchParams)).toEqual(Object.fromEntries(kept));
  });

  it('retains the tag across both missing schema fields and recovery', async () => {
    mocks.responses.push(
      Promise.resolve({data: null, error: {code:'42703', message:'column student_room_assignments.case_started_at does not exist'}}),
      Promise.resolve({data: null, error: missing}),
      Promise.resolve({data: rows, error: null}),
    );
    mocks.fallback = {data: tagged, error: null};
    renderAt('/admin/analytics?tag=Diabetes');
    fireEvent.click(await screen.findByRole('button', {name:'Retry tags'}));
    await waitFor(() => expect(scopeText()).toContain('2 attempts'));
    expect(exportButton()).toBeEnabled();
    expect(screen.getByLabelText('Clinical tag')).toHaveValue('Diabetes');
    expect(screen.queryByText(/Clinical tags are unavailable/)).not.toBeInTheDocument();
  });

  it('does not treat permission failures as optional schema gaps', async () => {
    mocks.responses.push(Promise.resolve({data:null, error: {code:'42501', message:'permission denied for room_clinical_tags'}}));
    renderAt('/admin/analytics?tag=Diabetes');
    expect(await screen.findByRole('alert')).toHaveTextContent('permission denied');
    expect(exportButton()).toBeDisabled();
    expect(screen.queryByText('Completed / assigned')).not.toBeInTheDocument();
  });

  it('deduplicates spelling variants and keeps a literal All tag distinct from clearing the filter', async () => {
    mocks.fallback = {data: tagged.map((item,i) => ({
      ...item, room: { ...item.room, room_clinical_tags: { labels: i % 2 ? ['ALL','all','  All  '] : ['COPD'] } },
    })), error: null};
    renderAt('/admin/analytics?tag=All');
    await waitFor(() => expect(scopeText()).toContain('2 attempts'));
    expect(within(screen.getByLabelText('Clinical tag')).getAllByRole('option')).toHaveLength(3);
    expect(screen.getByLabelText('Clinical tag')).toHaveValue('All');
  });
});

describe('Tag scope with restricted school and test data', () => {
  it('rejects a school admin with no assigned school before querying the catalog or attempts', async () => {
    mocks.auth.profile.school_id = null;
    renderAt('/admin/analytics?school=all&tag=COPD');
    expect(await screen.findByRole('alert')).toHaveTextContent(/school must be attached/i);
    expect(mocks.signals).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Download Excel/ })).toBeNull();
    expect(screen.queryByText('Completed / assigned')).toBeNull();
  });

  it('prevents an excluded test account from appearing among case, tag and learner choices', async () => {
    const synthetic = rawAnalyticsRecord(analyticsFixture(9, {
      studentName: 'Simulation only', studentRole: 'test_user', roomNumber: 'QA-TEST', roomId: 900,
    }));
    mocks.fallback = { data: [
      { ...rows[0], room: { ...rows[0].room, room_clinical_tags: { labels: ['Endocrine'] } } },
      { ...synthetic, room: { ...synthetic.room, room_clinical_tags: { labels: ['Synthetic tag'] } } },
    ], error: null };
    renderAt('/admin/analytics');
    await waitFor(() => expect(scopeText()).toContain('1 attempt in scope'));
    expect(screen.queryByRole('option', {name:'Synthetic tag'})).toBeNull();
    expect(screen.queryByRole('option', {name:/Simulation only/})).toBeNull();
    expect(screen.queryByRole('option', {name:/QA-TEST/})).toBeNull();
    fireEvent.click(screen.getByRole('checkbox'));
    await waitFor(() => expect(scopeText()).toContain('2 attempts in scope'));
    expect(screen.getByRole('option', {name:/Simulation only/})).toBeVisible();
    expect(screen.getByRole('option', {name:/QA-TEST/})).toBeVisible();
    expect(screen.getByRole('option', {name:'Synthetic tag'})).toBeVisible();
  });

  it('returns from feedback to the exact tag, time, case, learner and status and exports that one attempt', async () => {
    const tag = 'OB & GYN / Stage B';
    mocks.fallback = { data: rows.map(row => ({...row, room: {...row.room, room_clinical_tags: {labels:[tag]}}})), error:null };
    const filters = new URLSearchParams({tag, time:'custom', from:'2026-10-03', to:'2026-10-03', status:'completed', case:'2', learner:'synthetic-learner-1'});
    renderAt('/admin/analytics?' + filters);
    await waitFor(() => expect(scopeText()).toContain('1 attempt in scope'));
    fireEvent.click(screen.getAllByRole('button', {name:'Open saved feedback'})[0]);
    expect(await screen.findByText('Reviewing synthetic-attempt-1 (feedback)')).toBeVisible();
    fireEvent.click(screen.getByText('Back to Analytics'));
    await waitFor(() => expect(exportButton()).toBeEnabled());
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [selected,,path] = mocks.download.mock.calls[0];
    expect(selected.map((item:{id:string}) => item.id)).toEqual([rows[1].id]);
    expect(Object.fromEntries(new URL(path,'https://qa.invalid').searchParams)).toEqual(Object.fromEntries(filters));
  });
});

it('names each score separately and keeps a scored zero distinct from an absent score in the review list', async () => {
  mocks.fallback = { data: [
    {...rows[0],communication_score:0,mdm_score:4},
    {...rows[1],communication_score:null,mdm_score:null,feedback_status:'failed'},
  ],error:null };
  renderAt('/admin/analytics');
  fireEvent.click(await screen.findByRole('button',{name:'Learner attempts and evidence (2)'}));
  const attempts = within(screen.getByRole('table',{name:'Learner attempts'}));
  expect(attempts.getByRole('columnheader',{name:'Communication'})).toBeVisible();
  expect(attempts.getByRole('columnheader',{name:'Clinical reasoning'})).toBeVisible();
  const scored = within(attempts.getByRole('row',{name:/Synthetic Learner 1/}));
  expect(scored.getByText('0/5')).toBeVisible();
  expect(scored.getByText('4/5')).toBeVisible();
  expect(scored.getByRole('button',{name:'Open saved feedback'})).toBeVisible();
  const missing = within(attempts.getByRole('row',{name:/Synthetic Learner 2/}));
  expect(missing.getAllByText('—')).toHaveLength(2);
  expect(missing.queryByRole('button',{name:'Open saved feedback'})).toBeNull();
  expect(missing.getByRole('button',{name:'Open evidence'})).toBeVisible();
});

it('keeps excluded test accounts out of report filters until inclusion is enabled', async () => {
  const simulation = rawAnalyticsRecord(analyticsFixture(9, {
    studentName: 'Simulation only', studentRole: 'test_user', roomNumber: 'QA-TEST', roomId: 900,
  }));
  mocks.fallback = { data: [rows[0], { ...simulation, is_sandbox: false }], error: null };
  renderAt('/admin/analytics');
  await waitFor(() => expect(scopeText()).toContain('1 attempt in scope'));
  expect(screen.queryByRole('option', {name:/Simulation only/})).toBeNull();
  expect(screen.queryByRole('option', {name:/QA-TEST/})).toBeNull();
  fireEvent.click(exportButton());
  await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
  expect(mocks.download.mock.calls[0][0].map((x:{id:string}) => x.id)).toEqual([rows[0].id]);
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(scopeText()).toContain('2 attempts in scope'));
  expect(screen.getByRole('option', {name:/Simulation only/})).toBeVisible();
  expect(screen.getByRole('option', {name:/QA-TEST/})).toBeVisible();
  fireEvent.click(exportButton());
  await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(2));
  expect(mocks.download.mock.calls[1][0].map((x:{id:string}) => x.id).sort()).toEqual([rows[0].id, simulation.id].sort());
});

it('surfaces open attempts with saved feedback and follows their evidence without granting feedback access', async () => {
  mocks.fallback = { data: [
    rawAnalyticsRecord(analyticsFixture(0, {status:'bedside',completedAt:null})),
    rawAnalyticsRecord(analyticsFixture(1, {status:'bedside'})),
    rawAnalyticsRecord(analyticsFixture(2)),
    rawAnalyticsRecord(analyticsFixture(3, {status:'assigned',feedbackStatus:'pending',completedAt:null})),
  ], error: null };
  renderAt('/admin/analytics');
  await screen.findByText('Completed / assigned');
  fireEvent.click(screen.getByRole('button',{name:'Review 2 status mismatches'}));
  expect(scopeText()).toContain('2 attempts in scope');
  expect(screen.getByLabelText('Review focus')).toHaveValue('statusMismatch');
  expect(screen.getByRole('region', {name:'Completion and feedback'})).toHaveTextContent('0 / 2');
  const table = screen.getByRole('table',{name:'Learner attempts'});
  expect(within(table).getAllByText(/Excluded from completed averages/)).toHaveLength(2);
  expect(within(table).queryByRole('button',{name:'Open saved feedback'})).toBeNull();
  fireEvent.click(within(table).getAllByRole('button',{name:'Open evidence'})[0]);
  await screen.findByText(/Reviewing synthetic-attempt-[01] \(evidence\)/);
  fireEvent.click(screen.getByRole('link',{name:'Back to Analytics'}));
  await screen.findByText('Completed / assigned');
  expect(screen.getByLabelText('Review focus')).toHaveValue('statusMismatch');
  fireEvent.click(exportButton());
  await waitFor(()=>expect(mocks.download).toHaveBeenCalledOnce());
  const [records, description, path] = mocks.download.mock.calls[0];
  expect(records.map((r:{id:string})=>r.id).sort()).toEqual(['synthetic-attempt-0','synthetic-attempt-1']);
  expect(description).toContain('Completion status mismatch');
  expect(path).toContain('focus=statusMismatch');
});

describe('Returning to a selected case or learner', () => {
  it('reads full assessments only for the selected pair and preserves the full filter list', async () => {
    renderAt('/admin/analytics?case=2&learner=synthetic-learner-3');
    await screen.findByText('Completed / assigned');
    expect(mocks.reads[0].columns).not.toMatch(/feedback|breakdown|safety_result|grade|score/);
    expect(mocks.reads[0].filters).toEqual({ school_id: 'synthetic-school', is_sandbox: false });
    expect(mocks.reads[1].filters).toEqual({ ...mocks.reads[0].filters, room_id: 2, student_id: 'synthetic-learner-3' });
    expect(mocks.reads[1].columns).toContain('feedback_debrief');
    expect(within(screen.getByLabelText('Learner')).getAllByRole('option')).toHaveLength(5);
    expect(within(screen.getByLabelText('Case')).getAllByRole('option')).toHaveLength(3);
    fireEvent.click(exportButton());
    await waitFor(() => expect(mocks.download).toHaveBeenCalledOnce());
    expect(mocks.download.mock.calls[0][0].map((row: { id: string }) => row.id)).toEqual([rows[3].id]);
    fireEvent.change(screen.getByLabelText('Learner'), { target: { value: 'all' } });
    expect(await screen.findByText('Learner attempts and evidence links (2)')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Case'), { target: { value: 'all' } });
    expect(await screen.findByText('Learner attempts and evidence links (4)')).toBeInTheDocument();
    const calls = mocks.reads.length;
    fireEvent.change(screen.getByLabelText('Case'), { target: { value: '1' } });
    expect(screen.getByText('Learner attempts and evidence links (2)')).toBeInTheDocument();
    expect(mocks.reads).toHaveLength(calls);
  });

  it('keeps export closed if different assignments replace the selected rows during loading', async () => {
    mocks.responses.push(Promise.resolve({ data: rows, error: null }),
      Promise.resolve({ data: [{ ...rows[2], id: 'different' }], error: null }));
    renderAt('/admin/analytics?learner=synthetic-learner-2');
    await act(async () => { await Promise.resolve(); });
    expect(exportButton()).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent(/changed|match/i);
    expect(screen.queryByText('Completed / assigned')).toBeNull();
  });
});

it('blocks totals and export if the room label changes between picker and detail reads', async () => {
  const original = rows[3];
  mocks.responses.push(Promise.resolve({ data: rows, error: null }),
    Promise.resolve({ data: [{ ...original, room: { ...original.room, room_number: '999' } }], error: null }));
  renderAt('/admin/analytics?case=2&learner=synthetic-learner-3');
  await act(async () => { await Promise.resolve(); });
  expect(exportButton()).toBeDisabled();
  expect(screen.getByRole('alert')).toHaveTextContent(/changed|match/i);
});

it('ignores late details from an abandoned selection even after the next report is ready', async () => {
  const slow = deferred();
  mocks.responses.push(Promise.resolve({ data: rows, error: null }), slow.promise);
  renderAt('/admin/analytics?case=2&learner=synthetic-learner-3');
  await waitFor(() => expect(mocks.reads).toHaveLength(2));
  expect(exportButton()).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /Include test/ }));
  await screen.findByText('Completed / assigned');
  expect(mocks.signals[1].aborted).toBe(true);
  await act(async () => { slow.resolve({ data: [], error: null }); });
  expect(screen.getByText('Learner attempts and evidence links (1)')).toBeVisible();
  expect(exportButton()).toBeEnabled();
});

describe('Returning to a reviewed attempt', () => {
  it.each(['Open evidence', 'Open saved feedback'])('restores the exact page and focuses the row after %s', async (button) => {
    const records = Array.from({ length: 28 }, (_, i) => rawAnalyticsRecord(analyticsFixture(i)));
    mocks.fallback = { data: records, error: null };
    renderAt('/admin/analytics');
    fireEvent.click(await screen.findByRole('button', { name: 'Learner attempts and evidence (28)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next learner attempts' }));
    const table = () => within(screen.getByRole('table', { name: 'Learner attempts' }));
    const action = table().getAllByRole('button', { name: button })[1];
    const learner = action.closest('tr')!.cells[0].textContent!;
    fireEvent.click(action);
    fireEvent.click(await screen.findByText('Back to Analytics'));
    await screen.findByText('Completed / assigned');
    expect(table().getByText(learner).closest('tr')).toHaveFocus();
    expect(screen.getByText('26–28 of 28')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Previous learner attempts' }));
    expect(table().queryByText(learner)).toBeNull();
    expect(screen.getByRole('button', { name: 'Previous learner attempts' })).toBeDisabled();
  });

  it('leaves the report collapsed if the reviewed attempt is no longer in scope', async () => {
    renderAt('/admin/analytics');
    fireEvent.click(await screen.findByRole('button', { name: 'Learner attempts and evidence (4)' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Open evidence' })[0]);
    mocks.fallback = { data: [rawAnalyticsRecord(analyticsFixture(74))], error: null };
    fireEvent.click(await screen.findByText('Back to Analytics'));
    await screen.findByText('Completed / assigned');
    expect(screen.getByRole('table', { name: 'Learner attempts' }).closest('details')).not.toHaveAttribute('open');
    expect(scopeText()).toContain('1 attempt in scope');
  });
});
