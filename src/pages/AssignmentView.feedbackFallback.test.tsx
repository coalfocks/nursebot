import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const calls: { table: string; op: string; args?: unknown }[] = [];
let ownRow: Record<string, unknown>;       // what the database holds for this assignment right now
let channelHandlers: ((p: { new: unknown }) => void)[] = [];

const base = () => ({ id: 'as-1', student_id: 'u1', room_id: 5, status: 'completed', feedback_status: 'processing', communication_score: null, mdm_score: null, updated_at: '2026-12-12T10:00:00Z', scenario_baseline: null, window_start: null, is_sandbox: false });

vi.mock('../lib/supabase', () => {
  const builder = (table: string) => {
    const filters: Record<string, unknown> = {};
    const api: Record<string, unknown> = {
      select: (cols?: string) => { calls.push({ table, op: 'select', args: cols }); return api; },
      eq: (col: string, val: unknown) => { filters[col] = val; return api; },
      update: (v: unknown) => { calls.push({ table, op: 'update', args: v }); return api; },
      insert: (v: unknown) => { calls.push({ table, op: 'insert', args: v }); return api; },
      single: async () => ({ data: { ...ownRow, room: { id: 5, room_number: '401', difficulty_level: 'Standard' }, student: { id: 'u1' } }, error: null }),
      maybeSingle: async () => { calls.push({ table, op: 'maybeSingle', args: { ...filters } }); return filters.student_id === 'u1' ? { data: { ...ownRow }, error: null } : { data: null, error: null }; },
    };
    return api;
  };
  return { supabase: { from: (t: string) => builder(t), rpc: (n: string) => { calls.push({ table: '-', op: `rpc:${n}` }); return Promise.resolve({ data: null, error: null }); },
    functions: { invoke: (n: string) => { calls.push({ table: '-', op: `invoke:${n}` }); return Promise.resolve({ data: null, error: null }); } },
    channel: () => { const ch = { on: (_e: string, _f: unknown, cb: (p: { new: unknown }) => void) => { channelHandlers.push(cb); return ch; }, subscribe: () => ch, unsubscribe: () => undefined }; return ch; } } };
});
const stableAuth = { user: { id: 'u1' } };
vi.mock('../stores/authStore', () => ({ useAuthStore: () => stableAuth }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../components/ChatInterface', () => ({ ChatInterface: ({ onCompletionSaved }: { onCompletionSaved: () => void }) =>
  <button data-testid="chat" onClick={onCompletionSaved}>Finish saving</button> }));
vi.mock('../components/ConsultantPortal', () => ({ ConsultantPortal: () => null }));
vi.mock('../components/CasePatientBanner', () => ({ CasePatientBanner: ({ statusBadge, caseContext }: { statusBadge?: unknown; caseContext?: string }) => <div data-testid="status-badge" data-context={caseContext}>{statusBadge as never}</div> }));
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [{ name: 'Pediatrics' }] }));
vi.mock('../lib/feedbackService', () => ({ generateFeedback: vi.fn(async () => { calls.push({ table: '-', op: 'generateFeedback' }); }) }));

import AssignmentView from './AssignmentView';

const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = async () => { const r = render(<MemoryRouter initialEntries={['/assignment/as-1']}><Routes><Route path="/assignment/:assignmentId" element={<AssignmentView />} /><Route path="*" element={<div>ELSEWHERE</div>} /></Routes></MemoryRouter>); await advance(0); if (process.env.DBG) console.error(r.container.innerHTML.slice(0, 400)); };
const writes = () => calls.filter((c) => ['update', 'insert', 'generateFeedback'].includes(c.op) || c.op.startsWith('rpc:') || c.op.startsWith('invoke:'));
const setVisibility = (state: 'visible' | 'hidden') => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state }); document.dispatchEvent(new Event('visibilitychange')); };

describe('AssignmentView: missed realtime update while feedback is generating', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-12T10:00:00Z')); calls.length = 0; channelHandlers = []; ownRow = base(); setVisibility('visible'); vi.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('shows the completed case and saved feedback without a realtime event or page reload', async () => {
    ownRow = { ...base(), status: 'in_progress', feedback_status: null };
    await mount();
    expect(screen.queryByRole('complementary', { name: 'Case feedback' })).toBeNull();
    ownRow = { ...base(), feedback_status: 'pending' };
    await act(async () => screen.getByRole('button', { name: 'Finish saving' }).click());
    expect(screen.getByTestId('status-badge')).toHaveTextContent('Completed');
    expect(screen.getByText('Generating feedback...')).toBeVisible();
    ownRow = { ...base(), feedback_status: 'completed', communication_score: 78, mdm_score: 82,
      updated_at: '2026-12-12T10:00:02Z' };
    await advance(3100);
    expect(screen.getByText('Feedback ready')).toBeVisible();
    expect(writes()).toEqual([]);
  });

  it('checks an opener-only failed attempt without regenerating feedback or assigning a grade', async () => {
    ownRow = { ...base(), feedback_status: 'failed', updated_at: '2026-12-12T10:00:00.312471Z' };
    await mount();
    const check = () => screen.getByRole('button', { name: 'Check saved feedback' });
    const reads = () => calls.filter(c => c.op === 'select' && c.table === 'student_room_assignments').length;
    const initial = reads();
    await act(async () => check().click());
    expect(reads()).toBe(initial + 1);
    expect(screen.getByText(/No new feedback was found/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry feedback generation' })).toBeEnabled();
    ownRow = { ...ownRow, feedback_status: 'completed', technical_incomplete: true,
      feedback_debrief: { reason: 'no_learner_activity' }, updated_at: '2026-12-12T10:00:00.312472+00:00' };
    await act(async () => check().click());
    expect(reads()).toBe(initial + 2);
    expect(screen.getByText('No score assigned')).toBeVisible();
    expect(screen.getByText(/No learner actions were recorded/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry feedback generation' })).toBeNull();
    expect(writes()).toEqual([]);
  });

  it('finds a separately saved zero without starting a second assessment', async () => {
    ownRow = { ...base(), feedback_status: 'failed' };
    await mount();
    ownRow = { ...ownRow, feedback_status: 'completed', communication_score: 0, mdm_score: 0,
      updated_at: '2026-12-12T10:05:00Z' };
    await act(async () => screen.getByRole('button', { name: 'Check saved feedback' }).click());
    expect(screen.getByText('Feedback ready')).toBeVisible();
    expect(screen.queryByText('No score assigned')).toBeNull();
    expect(writes()).toEqual([]);
  });

  it.each([
    ['same time', '2026-12-12T10:00:00Z', false],
    ['older', '2026-12-12T09:59:59Z', false],
    ['newer', '2026-12-12T10:00:03Z', true],
  ] as const)('checks the stored row after one retry without letting an ambiguous result replace it (%s)', async (_, updatedAt, ready) => {
    ownRow = { ...base(), feedback_status: 'failed', feedback_error: 'temporary failure' };
    await mount();
    ownRow = { ...base(), feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: updatedAt };
    await act(async () => { screen.getByRole('button', { name: 'Retry feedback generation' }).click(); });
    expect(Boolean(screen.queryByRole('heading', { name: 'Feedback ready' }))).toBe(ready);
    expect(Boolean(screen.queryByRole('button', { name: 'Review your feedback' }))).toBe(ready);
    expect(Boolean(screen.queryByRole('button', { name: 'Retry feedback generation' }))).toBe(!ready);
    expect(writes().map(call => call.op)).toEqual(['generateFeedback']);
  });

  it.each(['in_progress', 'bedside'])('keeps specialty and difficulty out of %s', async status => {
    ownRow = { ...base(), status, feedback_status: null };
    await mount();
    expect(screen.getByTestId('status-badge')).not.toHaveAttribute('data-context');
  });

  it('keeps specialty and difficulty available for the completed review', async () => {
    await mount();
    expect(screen.getByTestId('status-badge')).toHaveAttribute('data-context', 'Pediatrics - Standard difficulty');
  });

  it('moves from "Processing feedback…" to the saved result when no realtime message ever arrives', async () => {
    await mount();
    expect(screen.getByText('Processing feedback...')).toBeTruthy();
    await advance(3000); expect(screen.getByText('Processing feedback...')).toBeTruthy(); // saved result is not there yet
    ownRow = { ...base(), feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T10:00:20Z' }; // saved, but realtime stays silent
    await advance(6000 + 12000);
    expect(screen.queryByText('Processing feedback...')).toBeNull();
    expect(screen.getByText('Feedback ready')).toBeTruthy();
  });
  it('also handles "Generating feedback…" (pending) and a failed result as terminal', async () => {
    ownRow = { ...base(), feedback_status: 'pending' };
    await mount(); expect(screen.getByText('Generating feedback...')).toBeTruthy();
    ownRow = { ...base(), feedback_status: 'failed', feedback_error: 'x', updated_at: '2026-12-12T10:00:30Z' };
    await advance(3000); expect(screen.getByText('Something went wrong generating feedback')).toBeTruthy();
    const readsAfter = calls.filter((c) => c.op === 'maybeSingle').length;
    await advance(10 * 60 * 1000); expect(calls.filter((c) => c.op === 'maybeSingle').length).toBe(readsAfter); // terminal: nothing further
  });
  it('reads only the signed-in owner’s row and never writes, retries scoring or calls anything else', async () => {
    await mount(); await advance(3000 + 6000);
    const reads = calls.filter((c) => c.op === 'maybeSingle');
    expect(reads.length).toBe(2);
    reads.forEach((r) => expect(r).toMatchObject({ table: 'student_room_assignments', args: { id: 'as-1', student_id: 'u1' } }));
    expect(writes()).toEqual([]);
  });
  it('keeps listening to realtime: an update that does arrive ends the wait with no further reads', async () => {
    await mount(); await advance(3000);
    const before = calls.filter((c) => c.op === 'maybeSingle').length;
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), feedback_status: 'completed', communication_score: 5, mdm_score: 5, updated_at: '2026-12-12T10:00:05Z' } })));
    expect(screen.getByText('Feedback ready')).toBeTruthy();
    await advance(5 * 60 * 1000); expect(calls.filter((c) => c.op === 'maybeSingle').length).toBe(before);
  });
  it('does not poll for a case that is not completed or whose feedback is already done', async () => {
    ownRow = { ...base(), status: 'in_progress', feedback_status: null }; await mount(); await advance(5 * 60 * 1000);
    expect(calls.filter((c) => c.op === 'maybeSingle')).toHaveLength(0);
  });
  it('pauses while the tab is hidden and rechecks when it returns', async () => {
    await mount(); await advance(3000);
    const n = () => calls.filter((c) => c.op === 'maybeSingle').length; expect(n()).toBe(1);
    act(() => setVisibility('hidden')); ownRow = { ...base(), feedback_status: 'completed', communication_score: 4, mdm_score: 4, updated_at: '2026-12-12T10:01:00Z' };
    await advance(10 * 60 * 1000); expect(n()).toBe(1); expect(screen.getByText('Processing feedback...')).toBeTruthy();
    act(() => setVisibility('visible')); await advance(0);
    expect(n()).toBe(2); expect(screen.getByText('Feedback ready')).toBeTruthy();
  });
  it('a delayed realtime "processing" event older than the saved result does not bring the spinner back', async () => {
    await mount();
    ownRow = { ...base(), feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T13:00:20Z' };
    await advance(3000);                                           // the fallback read shows the result
    expect(screen.getByText('Feedback ready')).toBeTruthy();
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), feedback_status: 'processing', communication_score: null, mdm_score: null, updated_at: '2026-12-12T13:00:10Z' } })));
    expect(screen.getByText('Feedback ready')).toBeTruthy(); expect(screen.queryByText('Processing feedback...')).toBeNull();
  });
  it('ignores realtime events for another attempt or another owner, and one without a timestamp, once a result shows', async () => {
    await mount();
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T10:05:00Z' } })));
    expect(screen.getByText('Feedback ready')).toBeTruthy();
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), id: 'as-OTHER', feedback_status: 'processing', updated_at: '2026-12-12T10:09:00Z' } })));
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), student_id: 'u2', feedback_status: 'processing', updated_at: '2026-12-12T10:09:00Z' } })));
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), feedback_status: 'processing', updated_at: null } })));
    expect(screen.getByText('Feedback ready')).toBeTruthy(); expect(screen.queryByText('Processing feedback...')).toBeNull();
  });
  it('still shows a genuinely newer retry that arrives after a saved result', async () => {
    await mount();
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T13:00:20Z' } })));
    expect(screen.getByText('Feedback ready')).toBeTruthy();
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), feedback_status: 'processing', communication_score: null, mdm_score: null, updated_at: '2026-12-12T13:05:00Z' } })));
    expect(screen.getByText('Processing feedback...')).toBeTruthy();          // retry in progress: the spinner is right
    ownRow = { ...base(), feedback_status: 'completed', communication_score: 5, mdm_score: 4, updated_at: '2026-12-12T13:05:40Z' };
    await advance(3000 + 6000 + 12000);                                        // and the fallback then picks up the retry's result
    expect(screen.getByText('Feedback ready')).toBeTruthy();
  });
  it('a read that returns the same attempt marked in progress changes nothing: the badge stays Completed and the feedback panel stays', async () => {
    await mount();
    expect(screen.getByTestId('status-badge').textContent).toMatch(/Completed/);
    ownRow = { ...base(), status: 'in_progress', feedback_status: 'processing', updated_at: '2026-12-12T10:30:00Z' };
    await advance(3000 + 6000);
    expect(screen.getByTestId('status-badge').textContent).toMatch(/Completed/); expect(screen.getByTestId('status-badge').textContent).not.toMatch(/In Progress/);
    expect(screen.getByText('Processing feedback...')).toBeTruthy();         // the sidebar is still there
    ownRow = { ...base(), status: 'completed', feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T10:31:00Z' };
    await advance(12000); expect(screen.getByText('Feedback ready')).toBeTruthy();   // and a proper result still gets through
  });
  it('a read row with no owner id is dropped', async () => {
    await mount();
    ownRow = { ...base(), student_id: null, feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T10:30:00Z' };
    await advance(3000 + 6000);
    expect(screen.getByText('Processing feedback...')).toBeTruthy();
  });
  it('a realtime event that says the completed case is in progress is ignored too', async () => {
    await mount();
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), status: 'in_progress', updated_at: '2026-12-12T10:09:00Z' } })));
    expect(screen.getByTestId('status-badge').textContent).toMatch(/Completed/); expect(screen.getByText('Processing feedback...')).toBeTruthy();
  });
  it('rechecks when the browser comes back online', async () => {
    await mount(); await advance(3000);
    const n = () => calls.filter((c) => c.op === 'maybeSingle').length; expect(n()).toBe(1);
    ownRow = { ...base(), feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T10:01:00Z' };
    await advance(2000); act(() => { window.dispatchEvent(new Event('online')); }); await advance(0);
    expect(n()).toBe(2); expect(screen.getByText('Feedback ready')).toBeTruthy();
  });
  it('a read that returns a row for another owner is dropped before it reaches the page', async () => {
    await mount();
    ownRow = { ...base(), student_id: 'u2', feedback_status: 'completed', communication_score: 4, mdm_score: 3, updated_at: '2026-12-12T10:30:00Z' };
    await advance(3000 + 6000);
    expect(screen.getByText('Processing feedback...')).toBeTruthy();
  });
  it('ignores a stale read that arrives after the result is already showing', async () => {
    await mount();
    act(() => channelHandlers.forEach((h) => h({ new: { ...base(), feedback_status: 'completed', communication_score: 5, mdm_score: 5, updated_at: '2026-12-12T10:05:00Z' } })));
    expect(screen.getByText('Feedback ready')).toBeTruthy();
    ownRow = { ...base(), feedback_status: 'processing', updated_at: '2026-12-12T10:04:00Z' }; // an older snapshot
    await advance(10 * 60 * 1000);
    expect(screen.getByText('Feedback ready')).toBeTruthy(); expect(screen.queryByText('Processing feedback...')).toBeNull();
  });

  it.each(['pending','processing'])('does not show an endless spinner for historical %s feedback', async feedback_status => {
    ownRow = { ...base(), feedback_status, completed_at: '2026-11-12T03:00:00Z', updated_at: '2026-11-12T03:00:03Z' };
    await mount();
    expect(screen.getByText('Feedback is delayed')).toBeTruthy();
    expect(screen.queryByText(/Generating feedback|Processing feedback/)).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry feedback generation/ })).toBeNull();
    ownRow = { ...ownRow, feedback_status: 'completed', communication_score: 0, mdm_score: 3, updated_at: '2026-12-12T10:01:00Z' };
    await act(async () => screen.getByRole('button', { name: 'Check saved feedback' }).click());
    expect(screen.getByText('Feedback ready')).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it('ends the waiting animation after the scheduled checks and still accepts a late result', async () => {
    await mount();
    expect(screen.getByText('Processing feedback...')).toBeTruthy();
    await advance(12 * 60 * 1000);
    expect(screen.getByText('Feedback is delayed')).toBeTruthy();
    expect(screen.queryByText('Processing feedback...')).toBeNull();
    act(() => channelHandlers.forEach(cb => cb({new:{ ...base(), feedback_status:'completed', communication_score:3, updated_at:'2026-12-12T10:15:00Z' }})));
    expect(screen.getByText('Feedback ready')).toBeTruthy();
    expect(writes()).toEqual([]);
  });
});
