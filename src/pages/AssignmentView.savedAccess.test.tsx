import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import AssignmentView from './AssignmentView';
import AssignmentDebrief from './AssignmentDebrief';

const db = vi.hoisted(() => ({
  read: vi.fn(), write: vi.fn(), generate: vi.fn(), user: { id: 'learner' },
  realtime: (() => undefined) as (row: {new: unknown}) => void,
}));
vi.mock('../lib/supabase', () => ({ supabase: {
  from: () => {
    const q = { select: () => q, eq: () => q, single: db.read, update: () => {db.write(); return q;} };
    return q;
  },
  channel: () => {
    const ch = { on: (_event: string, _filter: unknown, fn: typeof db.realtime) => {
      db.realtime = fn; return ch;
    }, subscribe: () => ch, unsubscribe: () => undefined };
    return ch;
  },
} }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({user:db.user}) }));
vi.mock('../components/Navbar', () => ({default: () => null}));
vi.mock('../components/ChatInterface', () => ({
  ChatInterface: ({assignmentId}: {assignmentId:string}) => <div>Chat {assignmentId}</div>,
}));
vi.mock('../components/ConsultantPortal', () => ({ConsultantPortal: () => null}));
vi.mock('../lib/roomHelpers', () => ({fetchSpecialtiesForRoom: async () => [{name:'Internal Medicine'}]}));
vi.mock('../lib/feedbackService', () => ({ generateFeedback: db.generate, isFeedbackDenied: () => false }));

function shell() {
  function List() {
    const location = useLocation();
    return <div data-testid="returned-list">{location.pathname}{location.search}</div>;
  }
  function Moves() {
    const go = useNavigate();
    return <button onClick={() => go('/assignment/next')}>Next case</button>;
  }
  return <MemoryRouter initialEntries={[start]}>
    <Moves /><Routes>
      <Route path="/assignment/:assignmentId" element={<AssignmentView />} />
      <Route path="/assignment/:assignmentId/feedback" element={<AssignmentDebrief />} />
      <Route path="/assignments" element={<><List /><div>Returned to list</div></>} />
      <Route path="*" element={<div>Returned to list</div>} />
    </Routes>
  </MemoryRouter>;
}
let start = '/assignment/first';
function response(id='first', values:Record<string,unknown>={}) {
  const room = { id: id==='first'?210:402, room_number: id==='first'?'210':'402', difficulty_level:'Advanced' };
  return { data: {id, student_id:'learner',room,room_id:room.id,status:'completed',
    feedback_status:'completed',updated_at:'2026-12-15T01:00:00Z', ...values},error:null };
}
function hold() {
  let send!: (value:unknown)=>void;
  const waiting = new Promise(resolve => { send=resolve; });
  db.read.mockReturnValueOnce(waiting);
  return async (value:unknown) => act(async () => { send(value); });
}
const tick = async () => act(async()=>{await Promise.resolve();});
const open = async () => {const view=render(shell());await tick();return view;};
const next = async () => {fireEvent.click(screen.getByText('Next case')); await tick();};
afterEach(()=>{
  cleanup();vi.useRealTimers();vi.clearAllMocks();db.read.mockReset();db.user={id:'learner'};start='/assignment/first';
});

it('does not show the previous chart, banner or review while the next case loads',async()=>{
  db.read.mockResolvedValueOnce(response('first',{communication_score:0}));
  await open();
  expect(screen.getByText('Chat first')).toBeTruthy();
  const finish=hold();
  await next();
  expect(screen.queryByText('Chat first')).toBeNull();
  expect(screen.queryByText('Feedback ready')).toBeNull();
  await finish(response('next'));
  expect(screen.getByText('Chat next')).toBeTruthy();
});
it.each(['error','late assigned row'])('ignores a prior %s after a case switch',async kind=>{
  const finish=hold();
  await open();
  db.read.mockResolvedValueOnce(response('next',{communication_score:2}));
  await next();
  await finish(kind==='error'?{error:new Error('offline')}:response('first',{status:'assigned'}));
  expect(screen.getByText('Chat next')).toBeTruthy();
  expect(db.write).not.toHaveBeenCalled();
});
it('removes the prior learner’s review immediately on an account switch',async()=>{
  db.read.mockResolvedValueOnce(response('first',{communication_score:4}));
  const v=await open(); const finish=hold();
  db.user={id:'other'};v.rerender(shell());
  expect(screen.queryByText('Feedback ready')).toBeNull();
  await finish(response());
  expect(screen.getByText('Returned to list')).toBeTruthy();
});
it('rejects a response for a different attempt owned by the same learner',async()=>{
  db.read.mockResolvedValueOnce(response('next',{communication_score:5}));
  await open();
  expect(screen.queryByText('Chat next')).toBeNull();
  expect(screen.getByText('Returned to list')).toBeTruthy();
});
it.each(['in_progress','bedside'])('keeps specialty and difficulty out of the %s banner',async status=>{
  db.read.mockResolvedValueOnce(response('first',{status}));
  await open();
  expect(screen.getByText('Chat first')).toBeTruthy();
  expect(screen.queryByText(/internal medicine|advanced|difficulty/i)).toBeNull();
});
it('shows a saved zero even with a stale processing flag',async()=>{
  db.read.mockResolvedValueOnce(response('first',{clinical_reasoning_score:0,feedback_status:'processing'}));
  await open();
  expect(screen.getByText('Feedback ready')).toBeTruthy();
  expect(screen.queryByText(/retry feedback/i)).toBeNull();
});
it('does not advertise an empty review',async()=>{
  db.read.mockResolvedValueOnce(response());
  await open();
  expect(screen.queryByText('Feedback ready')).toBeNull();
  expect(screen.getByText(/no detailed feedback/i)).toBeTruthy();
});
it('lets a learner check a pending result without requesting another evaluation',async()=>{
  db.read.mockResolvedValueOnce(response('first',{feedback_status:'processing'}));
  await open();
  db.read.mockResolvedValueOnce(response('first',{technical_incomplete:true,feedback_debrief:{reason:'no_learner_activity'}}));
  fireEvent.click(screen.getByRole('button',{name:/check saved feedback/i}));
  await tick();
  expect(screen.getByText(/No learner actions were recorded/)).toBeTruthy();
  expect(db.write).not.toHaveBeenCalled();expect(db.generate).not.toHaveBeenCalled();
});
it('a slow retry read never replaces a newer realtime result',async()=>{
  db.read.mockResolvedValueOnce(response('first',{feedback_status:'failed'}));
  await open();const finish=hold();
  fireEvent.click(screen.getByRole('button',{name:/retry feedback generation/i}));
  await tick();
  act(()=>db.realtime({new:response('first',{communication_score:4,updated_at:'2026-12-15T02:00:00Z'}).data}));
  await finish(response('first',{feedback_status:'failed'}));
  expect(screen.getByText('Feedback ready')).toBeTruthy();
  expect(db.generate).toHaveBeenCalledTimes(1);
});
it.each(['timeout','connection failure'])('recovers a saved sheet after a %s without scoring',async kind=>{
  vi.useFakeTimers();
  start+='/feedback?print=1';
  const finish=hold(); await open();
  if(kind==='timeout')await act(async()=>{await vi.advanceTimersByTimeAsync(16000);});
  else await finish({error:{message:'private database error'}});
  expect(screen.queryByText(/private database error/)).toBeNull();
  db.read.mockResolvedValueOnce(response('first',{communication_score:0,mdm_score:0}));
  fireEvent.click(screen.getByRole('button',{name:/reload saved feedback/i}));
  await tick();
  if(kind==='timeout')await finish(response('first',{communication_score:3}));
  expect(screen.getByRole('heading',{name:'Communication 0/5'})).toBeTruthy();
  expect(db.generate).not.toHaveBeenCalled();expect(db.write).not.toHaveBeenCalled();
});

it('does not write or re-open stale data after a first read times out', async () => {
  vi.useFakeTimers();
  const finish = hold();
  await open();
  await act(async () => { await vi.advanceTimersByTimeAsync(15001); });
  db.read.mockResolvedValueOnce(response('first', { communication_score: 4 }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload case' }));
  await tick();
  await finish(response('first', { status: 'assigned' }));
  expect(screen.getByText('Feedback ready')).toBeTruthy();
  expect(db.write).not.toHaveBeenCalled();
  expect(db.generate).not.toHaveBeenCalled();
});

it('shows a legacy zero as a saved grade without inventing a breakdown', async () => {
  start += '/feedback';
  db.read.mockResolvedValueOnce(response('first', { grade: 0 }));
  const view = await open();
  expect(view.container.textContent).toContain('Saved grade: 0');
  expect(view.container.querySelector('#feedback-print-sheet')).toBeNull();
  expect(db.generate).not.toHaveBeenCalled();
});

it('checks only the saved record when confirmation after a retry was lost', async () => {
  db.read.mockResolvedValueOnce(response('first', { feedback_status: 'failed' }));
  await open();
  db.read.mockRejectedValueOnce(new Error('unavailable'));
  fireEvent.click(screen.getByRole('button', {name: /retry feedback generation/i}));
  await tick();
  expect(screen.queryByRole('button', {name: /retry feedback generation/i})).toBeNull();
  db.read.mockResolvedValueOnce(response('first', {
    communication_score: 0, updated_at: '2026-12-15T01:00:02Z',
  }));
  fireEvent.click(screen.getByRole('button', {name: /reload saved feedback/i}));
  await tick();
  expect(screen.getByText('Feedback ready')).toBeTruthy();
  expect(db.generate).toHaveBeenCalledTimes(1);
  expect(db.write).not.toHaveBeenCalled();
});

it.each([401, 403])('leaves a rejected direct review on HTTP %i without a retry button', async status => {
  start += '/feedback';
  db.read.mockResolvedValueOnce({status, error: {message: 'private error'}});
  const view = await open();
  expect(screen.getByText('Returned to list')).toBeTruthy();
  expect(view.container.querySelector('#feedback-print-sheet')).toBeNull();
  expect(screen.queryByText(/private error|reload saved feedback/i)).toBeNull();
  expect(db.generate).not.toHaveBeenCalled();
});

it('checks ownership again before rendering a recovered review', async () => {
  start += '/feedback';
  db.read.mockRejectedValueOnce(new Error('offline'));
  await open();
  db.read.mockResolvedValueOnce(response('first', { student_id: 'other', communication_score: 2 }));
  fireEvent.click(screen.getByRole('button', {name: /reload saved feedback/i}));
  await tick();
  expect(screen.getByText('Returned to list')).toBeTruthy();
  expect(screen.queryByText(/Communication 2/)).toBeNull();
  expect(db.write).not.toHaveBeenCalled();
});

it('rejects a room that does not belong to the selected attempt', async () => {
  db.read.mockResolvedValueOnce(response('first', { room_id: 402 }));
  await open();
  expect(screen.getByText('Returned to list')).toBeTruthy();
  expect(screen.queryByText('Chat first')).toBeNull();
  expect(db.write).not.toHaveBeenCalled();
});

it.each([{ nurse_feedback: {summary: 'Saved'} }, { feedback_debrief: {strengths:['Saved comment']} }])(
  'protects existing feedback when a later status says failed', async saved => {
    db.read.mockResolvedValueOnce(response('first', {feedback_status:'failed', ...saved}));
    await open();
    expect(screen.queryByRole('button', {name:/retry feedback generation/i})).toBeNull();
    expect(screen.getByRole('button', {name:'Check saved feedback'})).toBeTruthy();
    expect(db.generate).not.toHaveBeenCalled();
  },
);

it.each([
  ['completed', '/assignments?view=completed'],
  ['in_progress', '/assignments'],
  ['bedside', '/assignments'],
])('returns to the right list after viewing a %s case', async (status, url) => {
  db.read.mockResolvedValueOnce(response('first', { status }));
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Back to assignments' }));
  expect(screen.getByTestId('returned-list').textContent).toBe(url);
  expect(db.write).not.toHaveBeenCalled();
  expect(db.generate).not.toHaveBeenCalled();
});

it('keeps a timed-out saved feedback check separate from a retry and drops its late result', async () => {
  vi.useFakeTimers();
  db.read.mockResolvedValueOnce(response('first', { feedback_status: 'failed' }));
  await open();
  const finish = hold();
  fireEvent.click(screen.getByRole('button', { name: 'Check saved feedback' }));
  expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Retry feedback generation' })).toBeDisabled();
  await act(async () => { await vi.advanceTimersByTimeAsync(15001); });
  expect(screen.queryByText(/No new feedback was found/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Retry feedback generation' })).toBeNull();
  db.read.mockResolvedValueOnce(response('first', {
    updated_at: '2026-12-15T01:00:02Z', technical_incomplete: true,
    feedback_debrief: { reason: 'no_learner_activity' },
  }));
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved feedback' }));
  await tick();
  await finish(response('first', { communication_score: 5, updated_at: '2026-12-15T01:00:03Z' }));
  expect(screen.getByText('No score assigned')).toBeVisible();
  expect(screen.queryByText('Feedback ready')).toBeNull();
  expect(db.generate).not.toHaveBeenCalled();
  expect(db.write).not.toHaveBeenCalled();
});
