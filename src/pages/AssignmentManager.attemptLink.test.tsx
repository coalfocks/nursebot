import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { buildAttemptReviewPath } from '../lib/analyticsScope';

const mocks = vi.hoisted(() => ({
  events: [] as Array<Record<string, unknown>>,
  listed: [] as Array<Record<string, unknown>>,
  byId: null as Record<string, unknown> | null,
  calls: [] as Array<[string, ...unknown[]]>,
  rpc: vi.fn(),
  returnGaps: [] as unknown,
  failRead: false,
  tagError: null as { code: string; message: string } | null,
  hold: null as Promise<{ data: unknown; error: unknown }> | null,
  manifestId: 'synthetic-attempt-7',
  auth: { user: { id: 'synthetic-admin' }, profile: { id: 'synthetic-admin', role: 'school_admin', school_id: 'synthetic-school' }, activeSchoolId: null, setActiveSchoolId: vi.fn() },
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => <span>Synthetic Training School</span> }));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => mocks.auth }));
vi.mock('../lib/supabase', () => ({ supabase: {
  rpc: (...args: unknown[]) => { mocks.rpc(...args); if (args[0] === 'list_class_assignable_rooms') return Promise.resolve({ data: [], error: null }); return Promise.resolve({ data: { manifest_version: 1, assignment_id: mocks.manifestId, generated_at: '2026-10-03T10:30:00Z', events: mocks.events, gaps: mocks.returnGaps }, error: null }); },
  functions: { invoke: vi.fn() },
  from: (table: string) => {
    const query: Record<string, unknown> = {};
    const filters: Record<string, unknown> = {};
    let columns = '';
    const chain = (name: string) => (...args: unknown[]) => { mocks.calls.push([`${table}.${name}`, ...args]);
      if (name === 'eq') filters[String(args[0])] = args[1];
      if (name === 'select') columns = String(args[0]);
      return query; };
    ['select', 'eq', 'order', 'or', 'in', 'range', 'neq', 'is', 'limit'].forEach((name) => { query[name] = chain(name); });
    query.maybeSingle = () => { mocks.calls.push([`${table}.maybeSingle`]); if (mocks.failRead) return Promise.reject(new Error('Synthetic read error')); if (mocks.hold) return mocks.hold;
      if (columns.includes('room_clinical_tags') && mocks.tagError) return Promise.resolve({ data: null, error: mocks.tagError });
      const listed = mocks.listed.find(row => row.id === filters.id && (!filters.school_id || row.school_id === filters.school_id));
      return Promise.resolve({ data: mocks.byId ?? listed ?? null, error: null }); };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === 'student_room_assignments' ? mocks.listed : [], count: table === 'student_room_assignments' ? mocks.listed.length : 0, error: null }).then(resolve);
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
function LocationProbe() { const location = useLocation(); return <output aria-label="location" data-returned={location.state?.reviewedAttempt}>{location.pathname}{location.search}</output>; }
const renderAt = (entry: string) => render(<MemoryRouter initialEntries={[entry]}><Routes>
  <Route path="/admin/assignments" element={<AssignmentManager />} />
  <Route path="/admin/analytics" element={<p>Analytics page</p>} />
</Routes><LocationProbe /></MemoryRouter>);
const returnTo = '/admin/analytics?case=2&learner=synthetic-learner-7&time=6m';

const requests = (name: string) => mocks.rpc.mock.calls.filter(([rpc]) => rpc === name);

beforeEach(() => { mocks.hold = null; mocks.tagError = null; mocks.returnGaps = []; mocks.failRead = false; mocks.manifestId = 'synthetic-attempt-7'; mocks.events = []; mocks.listed = [attempt('synthetic-attempt-7'), attempt('synthetic-attempt-8')]; mocks.byId = null; mocks.calls = []; mocks.rpc.mockReset(); });

describe('Analytics evidence deep link into the admin review flow', () => {
  it('opens the evidence timeline for the exact attempt and returns to Analytics with the same scope', async () => {
    renderAt(buildAttemptReviewPath('synthetic-attempt-7', 'evidence', returnTo));
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledWith('get_assignment_event_manifest', { p_assignment_id: 'synthetic-attempt-7' }));
    const evidence = await screen.findByRole('dialog', { name: /Assignment timeline — Synthetic Learner 8, Room 305/ });
    fireEvent.click(within(evidence).getByRole('link', { name: 'Back to Analytics' }));
    expect(await screen.findByText('Analytics page')).toBeInTheDocument();
    expect(screen.getByLabelText('location')).toHaveAttribute('data-returned','synthetic-attempt-7');
    expect(screen.getByLabelText('location')).toHaveTextContent(returnTo);
  });

  it('distinguishes the student, caregiver and patient on the same bedside timeline', async () => {
    mocks.events = ['student', 'caregiver', 'patient'].map((role, i) => ({
      event_id: 'patient-chat:' + i, event_type: 'patient_message', channel: 'patient',
      actor: {role}, content: {role, text: 'Reply ' + i}, occurred_at: '2026-11-16T04:10:0' + i + 'Z',
    }));
    const scoped = returnTo + '&tag=Pulmonary';
    renderAt(buildAttemptReviewPath('synthetic-attempt-7', 'evidence', scoped));
    const evidence = await screen.findByRole('dialog', {name: /Assignment timeline/});
    await within(evidence).findByText('Caregiver message');
    expect(within(evidence).getByText('Student message')).toBeVisible();
    expect(within(evidence).getByText('Patient message')).toBeVisible();
    expect(requests('get_assignment_event_manifest')).toHaveLength(1);
    fireEvent.click(within(evidence).getByRole('link', {name:'Back to Analytics'}));
    expect(await screen.findByText('Analytics page')).toBeInTheDocument();
    expect(screen.getByLabelText('location')).toHaveTextContent(scoped);
  });

  it('uses UTC dates in the timeline and retains both dates on return', async () => {
    const scope = returnTo.replace('time=6m', 'time=custom&from=2026-11-16&to=2026-11-16');
    mocks.events = [
      { event_id:'first', event_type:'assignment_created', occurred_at:'2026-11-16T04:10:01.263204+00:00', timezone:'UTC' },
      { event_id:'second', event_type:'nurse_message', occurred_at:'2026-11-15T21:10:05-07:00', timezone:'UTC' },
    ];
    renderAt(buildAttemptReviewPath('synthetic-attempt-7', 'evidence', scope));
    const dialog = await screen.findByRole('dialog', { name: /Assignment timeline/ });
    expect(await within(dialog).findByText('Assignment created')).toBeVisible();
    expect(dialog).toHaveTextContent('2026-11-16 04:10:01 UTC');
    expect(dialog).toHaveTextContent('2026-11-16 04:10:05 UTC');
    expect(dialog).not.toHaveTextContent('Assignment started');
    const back = within(dialog).queryByRole('link', { name: 'Back to Analytics' });
    if (back) fireEvent.click(back);
    else {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      fireEvent.click(await screen.findByRole('link', { name: /Back to Analytics/ }));
    }
    expect(screen.getByLabelText('location')).toHaveTextContent(scope);
    expect(requests('get_assignment_event_manifest')).toHaveLength(1);
    expect(requests('list_class_assignable_rooms')).toHaveLength(0);
  });

  it('opens an empty failed attempt without a rubric or answer labels and returns to the same scope', async () => {
    const row = attempt('no-review');
    mocks.byId = { ...row, feedback_status: 'failed', communication_score: null, mdm_score: null,
      room: { ...row.room, room_number: '210', room_clinical_tags: { labels: ['Current topic'] } } };
    renderAt(buildAttemptReviewPath(row.id, 'feedback', returnTo));
    const dialog = await screen.findByRole('dialog', { name: 'Review feedback' });
    expect(dialog).toHaveTextContent('Room 210');
    expect(dialog).toHaveTextContent('Feedback processing failed');
    expect(dialog).not.toHaveTextContent(/two-and-two|Current topic|Efficiency deduction|No learner actions/);
    expect(mocks.rpc).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('link', { name: /back to analytics/i }));
    expect(await screen.findByText('Analytics page')).toBeVisible();
    expect(screen.getByLabelText('location').textContent).toBe(returnTo);
  });

  it('warns when saved scores coexist with a failed feedback job and never reruns it', async () => {
    mocks.listed = [{...attempt('partial'), feedback_status:'failed', communication_score:0, mdm_score:2}];
    renderAt(buildAttemptReviewPath('partial', 'feedback', returnTo));
    const dialog = await screen.findByRole('dialog', {name:'Review feedback'});
    expect(within(dialog).getByText(/Feedback processing failed/)).toBeVisible();
    expect(dialog).toHaveTextContent('0/5');
    expect(dialog).toHaveTextContent('2/5');
    expect(within(dialog).queryByRole('button', {name:/rerun|regenerate/i})).toBeNull();
    expect(requests('get_assignment_event_manifest')).toHaveLength(0);
  });

  it('opens saved feedback review for the exact attempt', async () => {
    renderAt(buildAttemptReviewPath('synthetic-attempt-8', 'feedback', returnTo));
    const dialog = await screen.findByRole('dialog', { name: 'Review feedback' });
    expect(dialog).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalledWith('get_assignment_event_manifest', expect.anything());
    fireEvent.click(within(dialog).getByRole('link', { name: 'Back to Analytics' }));
    expect(screen.getByLabelText('location')).toHaveAttribute('data-returned','synthetic-attempt-8');
    expect(screen.getByLabelText('location')).toHaveTextContent(returnTo);
  });

  it('closes evidence from the previous school when the search scope changes', async () => {
    const entry = buildAttemptReviewPath('synthetic-attempt-7', 'evidence', returnTo);
    const routes = () => <MemoryRouter initialEntries={[entry]}><Routes>
      <Route path="/admin/assignments" element={<AssignmentManager />} />
    </Routes></MemoryRouter>;
    const originalSchool = mocks.auth.profile.school_id;
    const view = render(routes());
    await screen.findByRole('dialog', { name: /Assignment timeline/ });
    try {
      mocks.auth.profile.school_id = 'different-synthetic-school';
      mocks.listed = [];
      view.rerender(routes());
      expect(await screen.findByRole('alert')).toHaveTextContent('The linked attempt is not available');
      expect(screen.queryByRole('dialog', { name: /Assignment timeline/ })).toBeNull();
      expect(requests('get_assignment_event_manifest')).toHaveLength(1);
      expect(requests('list_class_assignable_rooms')).toHaveLength(0);
    } finally {
      mocks.auth.profile.school_id = originalSchool;
    }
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

describe('Matching the selected Analytics row', () => {
  it.each(['attempt', 'school'])('does not open an off-list response for a different %s', async field => {
    mocks.byId = field === 'attempt' ? attempt('other') : { ...attempt('archived'), school_id: 'other-school' };
    renderAt(buildAttemptReviewPath('archived', 'feedback', returnTo));
    expect(await screen.findByRole('alert')).toHaveTextContent('The linked attempt is not available');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens an authorized off-list attempt', async () => {
    mocks.byId = { ...attempt('archived'), is_sandbox: true };
    renderAt(buildAttemptReviewPath('archived', 'feedback', returnTo));
    expect(await screen.findByRole('dialog', { name: 'Review feedback' })).toBeVisible();
  });

  it('handles rejection of a linked assignment read', async () => {
    mocks.failRead = true;
    renderAt(buildAttemptReviewPath('archived', 'feedback', returnTo));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does not display or export a timeline from a different attempt', async () => {
    mocks.manifestId = 'other';
    renderAt(buildAttemptReviewPath('synthetic-attempt-7', 'evidence', returnTo));
    const dialog = await screen.findByRole('dialog', { name: /Assignment timeline/ });
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('does not match');
    expect(within(dialog).queryByText('Case activity')).toBeNull();
  });

  it('replaces the open review on a link change and removes it on history navigation', async () => {
    function History() {
      const go = useNavigate();
      return <>
        <button onClick={() => go(buildAttemptReviewPath('synthetic-attempt-8','feedback',returnTo))}>Other review</button>
        <button onClick={() => go('/admin/assignments')}>List only</button>
        <button onClick={() => go(-1)}>History back</button>
      </>;
    }
    render(<MemoryRouter initialEntries={[buildAttemptReviewPath('synthetic-attempt-7','evidence',returnTo)]}>
      <History /><AssignmentManager />
    </MemoryRouter>);
    await screen.findByRole('dialog', { name: /Assignment timeline/ });
    fireEvent.click(screen.getByText('Other review'));
    await screen.findByRole('dialog', { name: 'Review feedback' });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(screen.getByText('List only'));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('History back'));
    expect(await screen.findByRole('dialog', { name: 'Review feedback' })).toBeVisible();
  });
});

describe('Shared teaching cases and linked review integrity',()=>{
 it.each(['learner','room'])('rejects a joined %s that cannot belong to the linked attempt',async mismatch=>{
  const row=attempt('archived')
  if(mismatch==='room')row.room.id=104
  else row.student.id='another-learner'
  mocks.byId=row
  renderAt(buildAttemptReviewPath('archived','feedback',returnTo))
  await waitFor(()=>expect(screen.queryByRole('dialog') || screen.queryByRole('alert')).not.toBeNull())
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByRole('alert')).toHaveTextContent(/not available/)
 })
 it('permits an authorized assignment to a shared teaching case owned by another school',async()=>{
  const row=attempt('shared')
  row.room.school_id='shared-teaching-owner'
  mocks.byId=row
  renderAt(buildAttemptReviewPath('shared','feedback',returnTo))
  expect(await screen.findByRole('dialog',{name:'Review feedback'})).toBeVisible()
 })
 it('incomplete capture metadata does not allow exporting a misleading timeline',async()=>{
  mocks.returnGaps=[42]
  renderAt(buildAttemptReviewPath('synthetic-attempt-7','evidence',returnTo))
  const modal=await screen.findByRole('dialog',{name:/Assignment timeline/})
  expect(await within(modal).findByRole('alert')).toHaveTextContent(/incomplete/)
  expect(within(modal).queryByText('Export timeline')).toBeNull()
 })
})

describe('Direct Analytics review without roster loading', () => {
  it.each(['evidence', 'feedback'] as const)('opens only the selected %s under the signed-in school', async panel => {
    renderAt(buildAttemptReviewPath('synthetic-attempt-7', panel, returnTo));
    await screen.findByRole('dialog');
    expect(mocks.calls.filter(([op]) => op.endsWith('.select')).map(([op]) => op)).toEqual(['student_room_assignments.select']);
    expect(mocks.calls).toContainEqual(['student_room_assignments.eq', 'id', 'synthetic-attempt-7']);
    expect(mocks.calls).toContainEqual(['student_room_assignments.eq', 'school_id', 'synthetic-school']);
    expect(mocks.calls.some(([op]) => op.endsWith('.range'))).toBe(false);
    expect(requests('list_class_assignable_rooms')).toHaveLength(0);
    expect(screen.queryByRole('button', {name:'Assign Cases'})).toBeNull();
    fireEvent.click(screen.getByRole('button', {name:'Close'}));
    expect(await screen.findByRole('button', {name:'Assign Cases'})).toBeVisible();
    expect(mocks.calls.some(([op]) => op === 'profiles.select')).toBe(true);
  });

  it('offers a scoped return during the very first read and ignores late responses', async () => {
    let resolve!: (result: {data: unknown; error: unknown}) => void;
    mocks.hold = new Promise(done => { resolve = done; });
    renderAt(buildAttemptReviewPath('synthetic-attempt-7', 'evidence', returnTo));
    expect(screen.getByText('Opening the linked attempt…')).toBeVisible();
    fireEvent.click(screen.getByRole('link', { name: /Back to Analytics/ }));
    expect(await screen.findByText('Analytics page')).toBeVisible();
    resolve({ data: attempt('synthetic-attempt-7'), error: null });
    await mocks.hold;
    expect(requests('get_assignment_event_manifest')).toHaveLength(0);
  });

  it('shows visible tags on a completed linked feedback sheet', async () => {
    const row = attempt('clinical');
    mocks.byId = { ...row, room: { ...row.room, room_clinical_tags: { labels: ['Cardiology'] } } };
    renderAt(buildAttemptReviewPath('clinical','feedback',returnTo));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Cardiology');
  });

  it('retries only the same scoped row when the optional tag relation is absent', async () => {
    mocks.tagError = { code:'PGRST200', message:'room_clinical_tags is missing' };
    renderAt(buildAttemptReviewPath('synthetic-attempt-8','feedback',returnTo));
    expect(await screen.findByRole('dialog')).toHaveTextContent('4/5');
    expect(mocks.calls.filter(([op]) => op.endsWith('.eq'))).toEqual(Array(2).fill([
      ['student_room_assignments.eq','id','synthetic-attempt-8'],
      ['student_room_assignments.eq','school_id','synthetic-school'],
    ]).flat());
  });

  it('does not retry on a permission error involving tags', async () => {
    mocks.tagError = {code:'42501', message:'permission denied for room_clinical_tags'};
    renderAt(buildAttemptReviewPath('synthetic-attempt-8','feedback',returnTo));
    expect(await screen.findByRole('alert')).toHaveTextContent('not available');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.calls.filter(([op]) => op.endsWith('.maybeSingle'))).toHaveLength(1);
  });
});

describe('Feedback loaded from a directory row', () => {
  const openFirst = async (name='Review feedback') => {
    renderAt('/admin/assignments');
    const buttons = await screen.findAllByRole('button',{name});
    expect(mocks.calls.filter(([key])=>key.endsWith('.maybeSingle'))).toHaveLength(0);
    fireEvent.click(buttons[0]);
  };
  it('reads the selected school and attempt only when opening a full review', async()=>{
    mocks.byId={...attempt('synthetic-attempt-7'),feedback_debrief:{strengths:['Verified saved detail.']}};
    await openFirst();
    expect(await screen.findByText('Verified saved detail.')).toBeVisible();
    expect(mocks.calls.slice(-3)).toEqual([
      ['student_room_assignments.eq','id','synthetic-attempt-7'],
      ['student_room_assignments.eq','school_id','synthetic-school'],
      ['student_room_assignments.maybeSingle'],
    ]);
  });
  it.each([{id:'other'}, {school_id:'other'}, {room_id:3}, {student_id:'other'}, {is_sandbox:true}, {status:'assigned'},
    {student:{id:'another'}}, {room:{id:999}}])('blocks an inconsistent detail response %o',async override=>{
    mocks.byId={...attempt('synthetic-attempt-7'),...override};
    await openFirst();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not verify saved feedback');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('keeps the signed-in school review and its download on the saved priorities', async () => {
    const row = attempt('synthetic-attempt-7');
    mocks.byId = {
      ...row,
      room: { ...row.room, case_goals: ['Updated after this assessment.'] },
      feedback_debrief: {
        case_key_version: 'case-key-v3-focused-goals',
        case_goals: [
          'Recognize Sample historical diagnosis.',
          'MDM — Required orders. Order the simulation test.',
          'Communication — Collect a focused history.',
          'Communication — Confirm a plan with the team.',
          'MDM — Review the recorded result.',
        ],
      },
    };
    await openFirst();
    const dialog = await screen.findByRole('dialog', { name: 'Review feedback' });
    expect(dialog).toHaveTextContent('Sample historical diagnosis');
    expect(dialog).toHaveTextContent('Order the simulation test.');
    expect(dialog).not.toHaveTextContent('Updated after this assessment.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic');
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      fireEvent.click(screen.getAllByRole('button', { name: 'Download feedback sheet' })[0]);
      await waitFor(() => expect(click).toHaveBeenCalledOnce());
      const html = await (url.mock.calls[0][0] as Blob).text();
      const page = new DOMParser().parseFromString(html, 'text/html');
      expect(page.body).toHaveTextContent('Sample historical diagnosis');
      expect(page.body).toHaveTextContent('Order the simulation test.');
      expect(page.body).not.toHaveTextContent('Updated after this assessment.');
      expect(page.querySelector('h2')?.textContent).toBe('Required orders');
    } finally {
      click.mockRestore();
      url.mockRestore();
    }
  });
  it('does not download a partial sheet on failure and can retry from the same row', async()=>{
    const objectUrl=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:synthetic');
    const click=vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>undefined);
    try {
      mocks.failRead=true;
      await openFirst('Download feedback sheet');
      await screen.findByText(/Could not verify saved feedback/);
      expect(objectUrl).not.toHaveBeenCalled();
      mocks.failRead=false;
      fireEvent.click(screen.getAllByRole('button',{name:'Download feedback sheet'})[0]);
      await waitFor(()=>expect(click).toHaveBeenCalledTimes(1));
      expect(objectUrl).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      click.mockRestore();
      objectUrl.mockRestore();
    }
  });
  it('discards a pending export when the school changes', async()=>{
    const school=mocks.auth.profile.school_id;
    const objectUrl=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:synthetic');
    let finish!: (value: {data:unknown;error:null})=>void;
    mocks.hold=new Promise(resolve=>{finish=resolve});
    const page=()=> <MemoryRouter><AssignmentManager /></MemoryRouter>;
    try {
      const view=render(page());
      fireEvent.click((await screen.findAllByRole('button',{name:'Download feedback sheet'}))[0]);
      await screen.findByText('Loading saved feedback…');
      mocks.listed=[];
      mocks.auth.profile.school_id='second-school';
      view.rerender(page());
      await act(async()=>finish({data:attempt('synthetic-attempt-7'),error:null}));
      expect(objectUrl).not.toHaveBeenCalled();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText('Loading saved feedback…')).toBeNull();
    } finally {
      mocks.auth.profile.school_id=school;
      objectUrl.mockRestore();
    }
  });
  it('ignores a late response after choosing another record', async()=>{
    let finish!: (value: {data:unknown;error:null})=>void;
    mocks.hold=new Promise(resolve=>{finish=resolve});
    await openFirst();
    expect(await screen.findByText('Loading saved feedback…')).toBeVisible();
    mocks.hold=null;
    mocks.byId={...attempt('synthetic-attempt-8'),feedback_debrief:{strengths:['Second record.']}};
    fireEvent.click(screen.getAllByRole('button',{name:'Review feedback'})[1]);
    await screen.findByText('Second record.');
    await act(async()=>finish({data:{...attempt('synthetic-attempt-7'),feedback_debrief:{strengths:['Late first record.']}},error:null}));
    expect(screen.getByText('Second record.')).toBeVisible();
    expect(screen.queryByText('Late first record.')).toBeNull();
  });
});
