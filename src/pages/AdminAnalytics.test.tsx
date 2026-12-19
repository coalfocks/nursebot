import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { writeFileSync } from 'node:fs';
import { MemoryRouter } from 'react-router-dom';
import { analyticsFixture, rawAnalyticsRecord } from '../test/analyticsFixture';
import { buildAttemptReviewPath } from '../lib/analyticsScope';
const mocks = vi.hoisted(() => ({ rows: [] as unknown[], eq: vi.fn(), download: vi.fn(), navigate: vi.fn(), auth: { user: { id: 'synthetic-admin' }, profile: { id: 'synthetic-admin', role: 'school_admin', school_id: 'synthetic-school' }, activeSchoolId: null, setActiveSchoolId: vi.fn() } }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => <span>Synthetic Training School</span> }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('react-router-dom', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-router-dom')>()), useNavigate: () => mocks.navigate }));
vi.mock('../lib/analyticsExport', () => ({ downloadAnalyticsWorkbook: mocks.download }));
vi.mock('../lib/supabase', () => ({ supabase: { from: () => {
 const query = { select: () => query, order: () => query, range: () => query, or: () => query, limit: () => query, eq: (...args: unknown[]) => { mocks.eq(...args); return query; }, then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: mocks.rows, error: null, count: mocks.rows.length }).then(resolve) };
 return query;
} } }));
import AdminAnalytics from './AdminAnalytics';

it('applies school/learner scope to named safety review and Excel, with prominent domains and minimum cohort themes', async () => {
 mocks.rows = Array.from({ length: 3 }, (_, i) => {
  const row = analyticsFixture(i, { safetyResult: i === 0 ? { level: 'critical', rationale: 'Synthetic contraindicated order', action: 'Synthetic action' } : null });
  return rawAnalyticsRecord(row);
 });
 render(<MemoryRouter initialEntries={['/admin/analytics']}><AdminAnalytics /></MemoryRouter>);
 await screen.findByRole('heading', { name: 'Domain performance and subscores' });
 expect(mocks.eq).toHaveBeenCalledWith('school_id', 'synthetic-school');
 expect(mocks.eq).toHaveBeenCalledWith('is_sandbox', false);
 expect(screen.queryByText('Eligible attempts')).not.toBeInTheDocument();
 expect(screen.getByText('Completed with feedback')).toBeInTheDocument();
 expect(screen.getByText('Average completion time')).toBeVisible();
 expect(screen.queryByRole('button',{name:'Print learner report'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Compare specialties'}));
 expect(screen.getByRole('heading',{name:'Specialty / cohort comparison'}).parentElement?.parentElement?.parentElement).toHaveFocus();
 expect(screen.getAllByText(/3 learners/).length).toBeGreaterThan(0);
 const details = screen.getByText('Learner attempts and evidence links (3)').closest('details');
 expect(details).not.toHaveAttribute('open');
 expect(screen.getByRole('heading', { name: 'Domain performance and subscores' }).compareDocumentPosition(details!) & 4).toBe(4);
 // Dashboard order: cards, safety queue, domain/component, learner summary, timing, then disclosures.
 const order = ['Completed / assigned', 'Completed with feedback', 'Safety flags for faculty review', 'Domain performance and subscores', 'Selected learner summary', 'Completion time by case']
  .map((text) => screen.getByText(text));
 order.slice(1).forEach((node, i) => expect(order[i].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy());
 expect(screen.getByText('Choose a learner in the filters to see their summary.')).toBeInTheDocument();
 expect(screen.getByText(/Average 20 min · median 20 min · valid n = 3 · completed n = 3/)).toBeInTheDocument();
 fireEvent.click(screen.getAllByRole('button', { name: 'Review attempt' })[0]);
 expect(mocks.navigate).toHaveBeenCalledWith(buildAttemptReviewPath('synthetic-attempt-0', 'evidence', '/admin/analytics'));
 expect(mocks.navigate.mock.calls.flat().join(' ')).not.toMatch(/(^|\s)\/assignment\//);
 if (process.env.ANALYTICS_QA_HTML) writeFileSync(process.env.ANALYTICS_QA_HTML, document.documentElement.outerHTML);
 fireEvent.change(screen.getByLabelText('Minimum learners per theme'), { target: { value: '5' } });
 expect(screen.getAllByText(/below the 5-learner minimum, counts hidden/)).toHaveLength(6);
 fireEvent.change(screen.getByLabelText('Learner'), { target: { value: 'synthetic-learner-1' } });
 expect(screen.queryByText('Synthetic contraindicated order')).not.toBeInTheDocument();
 expect(screen.getByText('Based on one evaluation')).toBeInTheDocument();
 const print = vi.fn(() => {
   const report = document.querySelector('.faculty-sheet');
   expect(report).toHaveTextContent('Synthetic Learner 2');
   expect(report).not.toHaveTextContent('Synthetic Learner 1');
   expect(report?.querySelectorAll('tbody tr')).toHaveLength(1);
   expect(report).toHaveTextContent('20 min');
 });
 vi.stubGlobal('print', print);
 fireEvent.click(screen.getByRole('button',{name:'Print learner report'}));
 expect(print).toHaveBeenCalledTimes(1);
 vi.unstubAllGlobals();
 expect(screen.getByText(/No stable behavior keys have been saved/)).toBeInTheDocument();
 fireEvent.click(screen.getByRole('button', { name: 'Download Excel' }));
 await waitFor(() => expect(mocks.download).toHaveBeenCalled());
 expect(mocks.download.mock.calls[0][0]).toHaveLength(1);
 expect(mocks.download.mock.calls[0][0][0].id).toBe('synthetic-attempt-1');
 // Themes follow the one screen scope: a selected learner switches them to that learner, with no cohort toggle to disagree.
 expect(screen.queryByRole('button', { name: 'Selected learner' })).not.toBeInTheDocument();
 expect(screen.getByLabelText('Theme scope')).toHaveTextContent('Selected learner themes for Synthetic Learner 2');
 expect(screen.queryByLabelText('Minimum learners per theme')).not.toBeInTheDocument();
 // The untagged comment appears once, in the learner summary, labeled as evaluation feedback; it is not copied under any component.
 expect(screen.getAllByText('Focused escalation to the senior clinician')).toHaveLength(1);
 expect(screen.getByText('Recurring themes and component evidence').closest('details')).not.toHaveTextContent('Focused escalation to the senior clinician');
 expect(screen.getAllByText(/No saved comments are tagged to this component/).length).toBeGreaterThan(0);
 expect(screen.getByText('Recurring themes and component evidence')).toBeInTheDocument();
});
