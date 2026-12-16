import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { PRACTICE_CARD_UNAVAILABLE_MESSAGE } from '../components/learning/LibraryPracticeCard';
import { SEVEN_VIDEO_IDS, mockClient, type TableResolver } from '../test/practiceCaseFixtures';

const state = vi.hoisted(() => ({ client: null as unknown, role: 'test_user' }));
vi.mock('../lib/supabase', () => ({ get supabase() { return state.client; } }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'learner-1' }, profile: { id: 'learner-1', role: state.role, school_id: 'school-1', learner_program: 'medical' } }),
}));

import StudentWalkthroughVideos from './StudentWalkthroughVideos';

const ROOM_101 = 9101;
const videos = SEVEN_VIDEO_IDS.map((id, index) => ({ id, version: 1, title: `0${index + 1} | Video ${index + 1}`, status: 'published', audience: 'test_room', video_path: null, captions_path: null, transcript: 'transcript', description: '', learning_objective: '', duration_seconds: 10 }));
const items = SEVEN_VIDEO_IDS.map((id, position) => ({ course_id: 'c1', course_version: 1, video_id: id, video_version: 1, position, required: true }));
const course = { id: 'c1', version: 1, title: 'Test Room Learning Library', description: '', audience: 'test_room', status: 'published', is_mandatory: false };

type Rpc = (name: string, args: unknown) => { data: unknown; error: { message: string; code?: string } | null };
const missingFunction: Rpc = (name) => ({ data: null, error: { message: `Could not find the function public.${name} in the schema cache`, code: 'PGRST202' } });
const fullCoverage = { covered: 7, total: 7, complete: true, videos: [] };
const testRoomRpc = (card: Record<string, unknown> = { role: 'test_user', available: true, locked: false, roomId: ROOM_101, roomNumber: '101' }): Rpc => (name, args) => {
  if (name === 'get_walkthrough_playback_progress') return { data: fullCoverage, error: null };
  if (name === 'get_learning_library_practice_card') return { data: card, error: null };
  if (name === 'start_learning_library_test_room_practice') return { data: { assignmentId: (args as { p_attempt_id: string }).p_attempt_id, roomId: ROOM_101, roomNumber: '101', created: true, resumed: false, replayed: false }, error: null };
  return { data: null, error: { message: `unexpected rpc ${name}` } };
};
const studentRpc = (card: Record<string, unknown>): Rpc => (name, args) => {
  if (name === 'get_walkthrough_playback_progress') return { data: fullCoverage, error: null };
  if (name === 'get_learning_library_practice_card') return { data: { role: 'student', earlierAttempts: [], locked: false, ...card }, error: null };
  if (name === 'start_learning_library_practice_card') return { data: { assignmentId: (args as { p_attempt_id: string }).p_attempt_id, created: true }, error: null };
  return { data: null, error: { message: `unexpected rpc ${name}` } };
};

function Landing({ kind }: { kind: string }) {
  const { assignmentId } = useParams();
  return <p data-testid="landed">{kind}:{assignmentId}</p>;
}

function setup(role: 'student' | 'test_user' | 'school_admin', rpc: Rpc, extra: Partial<Record<string, unknown>> = {}) {
  state.role = role;
  const resolve: TableResolver = (table) => {
    if (`${table}:error` in extra) return { data: null, error: { message: String(extra[`${table}:error`]) } };
    if (table in extra) return { data: extra[table], error: null };
    switch (table) {
      case 'walkthrough_courses': return { data: [course], error: null };
      case 'walkthrough_course_items': return { data: items, error: null };
      case 'walkthrough_videos': return { data: videos, error: null };
      case 'rooms': return { data: [{ id: ROOM_101, room_number: '101', is_active: true }], error: null };
      default: return { data: [], error: null };
    }
  };
  const mock = mockClient(resolve, rpc as never);
  state.client = { ...mock.client, storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) } };
  render(<MemoryRouter initialEntries={['/learning-library']}><Routes>
    <Route path="/learning-library" element={<StudentWalkthroughVideos />} />
    <Route path="/practice/:assignmentId" element={<Landing kind="practice" />} />
    <Route path="/assignment/:assignmentId" element={<Landing kind="assignment" />} />
  </Routes></MemoryRouter>);
  return mock;
}

const card = () => screen.getByTestId('library-practice-card');
const videoList = () => screen.getByRole('list', { name: 'Course videos' });

describe('Learning Library: single shared practice card (mocked RPC/RLS)', () => {
  beforeEach(() => { state.client = null; });

  it('renders exactly ONE card and no per-video practice buttons; all seven videos stay listed', async () => {
    setup('student', studentRpc({ available: true, roomId: ROOM_101, roomNumber: '101', openAttemptId: null, completedAttempts: 0 }));
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Start practice' })).toBeEnabled());
    expect(screen.getAllByTestId('library-practice-card')).toHaveLength(1);
    expect(within(videoList()).getAllByRole('listitem')).toHaveLength(7);
    expect(within(videoList()).queryByRole('button', { name: /practice/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /Practice this case/ })).toBeNull();
    for (const id of SEVEN_VIDEO_IDS) expect(screen.queryByTestId(`practice-${id}`)).toBeNull();
    expect(within(card()).getByText('Beginner practice case')).toBeInTheDocument();
    expect(within(card()).getByText(/Room 101/)).toBeInTheDocument();
  });

  it('seven videos remain selectable/playable from the list (transcript fallback) with the card present', async () => {
    setup('student', studentRpc({ available: true, roomId: ROOM_101, roomNumber: '101' }));
    await waitFor(() => expect(within(videoList()).getAllByRole('listitem')).toHaveLength(7));
    for (let n = 1; n <= 7; n += 1) {
      fireEvent.click(within(videoList()).getByText(`Video ${n}`, { selector: 'span' }));
      await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: `Video ${n}` })).toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Acknowledge lesson' })).toBeEnabled();
    }
  });

  it('unavailable state: nothing configured yet (RPC not deployed) shows the availability message, no button', async () => {
    setup('student', missingFunction);
    await waitFor(() => expect(within(card()).getByText(PRACTICE_CARD_UNAVAILABLE_MESSAGE)).toBeInTheDocument());
    expect(within(card()).queryByRole('button')).toBeNull();
  });

  it('unavailable state: server says not eligible (e.g. Room 101 packet not published yet)', async () => {
    setup('student', studentRpc({ available: false }));
    await waitFor(() => expect(within(card()).getByText(PRACTICE_CARD_UNAVAILABLE_MESSAGE)).toBeInTheDocument());
    expect(within(card()).queryByRole('button', { name: /Start practice|Resume practice/ })).toBeNull();
  });

  it('standard learner: Start practice calls the card RPC once and opens /practice/<id>; no client writes', async () => {
    const mock = setup('student', studentRpc({ available: true, roomId: ROOM_101, roomNumber: '101', completedAttempts: 2 }));
    const button = await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' }));
    expect(within(card()).getByText(/completed attempts and feedback are kept/)).toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(/^practice:/));
    const starts = mock.rpcLog.filter((c) => c.name === 'start_learning_library_practice_card');
    expect(starts).toHaveLength(1);
    expect(Object.keys(starts[0].args as object)).toEqual(['p_attempt_id']);
    expect(mock.log.some((e) => e.table === 'student_room_assignments' || e.table === 'walkthrough_sandbox_launches')).toBe(false);
  });

  it('standard learner: Resume practice opens the existing attempt without starting a new one', async () => {
    const mock = setup('student', studentRpc({ available: true, roomId: ROOM_101, roomNumber: '101', openAttemptId: 'open-101' }));
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Resume practice' })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('practice:open-101'));
    expect(mock.rpcLog.some((c) => c.name.startsWith('start_'))).toBe(false);
  });

  it('standard learner: earlier practice attempts (retired 201-207) stay reachable from the card', async () => {
    setup('student', studentRpc({ available: false, earlierAttempts: [{ assignmentId: 'old-201', roomId: 43, roomNumber: '201' }] }));
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: /Resume Room 201 practice/ })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('practice:old-201'));
  });

  it('server refusal on start shows an error with retry and re-checks availability', async () => {
    const rpc: Rpc = (name) => name === 'get_learning_library_practice_card'
      ? { data: { role: 'student', available: true, locked: false, roomId: ROOM_101, roomNumber: '101' }, error: null }
      : { data: null, error: { message: 'PRACTICE_NOT_AVAILABLE' } };
    const mock = setup('student', rpc);
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' })));
    await waitFor(() => expect(within(card()).getByRole('alert')).toHaveTextContent('not available right now'));
    expect(mock.rpcLog.filter((c) => c.name === 'get_learning_library_practice_card').length).toBeGreaterThanOrEqual(2);
  });

  it('Test Room learner: Start calls ONLY start_learning_library_test_room_practice and opens /assignment/<id>; the Test Room create chain is never called from the card', async () => {
    const mock = setup('test_user', testRoomRpc());
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(/^assignment:/));
    const calls = mock.rpcLog.filter((c) => c.name !== 'get_walkthrough_playback_progress');
    expect(calls.map((c) => c.name)).toEqual(['get_learning_library_practice_card', 'start_learning_library_test_room_practice']);
    expect(Object.keys(calls[1].args as object)).toEqual(['p_attempt_id']);
    expect(screen.getByTestId('landed')).toHaveTextContent(`assignment:${(calls[1].args as { p_attempt_id: string }).p_attempt_id}`);
    expect(mock.rpcLog.some((c) => ['create_test_user_assignment_with_manual_snapshot', 'get_mar_eligible_case_version', 'get_manual_mar_readiness', 'start_learning_library_practice_card'].includes(c.name))).toBe(false);
    expect(mock.log.some((e) => e.calls.some(([method]) => method === 'insert' || method === 'update' || method === 'upsert'))).toBe(false);
  });

  it('Test Room learner: a gate refusal (PRACTICE_PLAYBACK_INCOMPLETE) shows Locked and re-reads the card', async () => {
    let locked = false;
    const rpc: Rpc = (name, args) => {
      if (name === 'get_learning_library_practice_card') return { data: locked ? { role: 'test_user', available: false, locked: true, roomId: ROOM_101, roomNumber: '101', openAttemptId: null, playback: { covered: 6, total: 7 } } : { role: 'test_user', available: true, locked: false, roomId: ROOM_101, roomNumber: '101', openAttemptId: null }, error: null };
      if (name === 'get_walkthrough_playback_progress') return { data: { covered: 6, total: 7, complete: false, videos: [] }, error: null };
      if (name === 'start_learning_library_test_room_practice') { locked = true; return { data: null, error: { code: '42501', message: 'PRACTICE_PLAYBACK_INCOMPLETE' } }; }
      return testRoomRpc()(name, args);
    };
    const mock = setup('test_user', rpc);
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' })));
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    await waitFor(() => expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched to the end'));
    expect(within(card()).queryByRole('button', { name: /Start practice/ })).toBeNull();
    expect(screen.queryByTestId('landed')).toBeNull();
    expect(mock.rpcLog.filter((c) => c.name === 'get_learning_library_practice_card').length).toBeGreaterThanOrEqual(2);
    expect(mock.rpcLog.some((c) => c.name === 'create_test_user_assignment_with_manual_snapshot')).toBe(false);
  });

  it('Test Room learner: an open sandbox attempt in the card room resumes via /assignment/<id>', async () => {
    setup('test_user', testRoomRpc(), { student_room_assignments: [{ id: 'tr-open', room_id: ROOM_101, status: 'in_progress', completed_at: null, created_at: '2026-12-09' }] });
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Resume practice' })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('assignment:tr-open'));
  });

  it('Test Room learner: an archived/unreadable card room is unavailable', async () => {
    setup('test_user', testRoomRpc(), { rooms: [] });
    await waitFor(() => expect(within(card()).getByText(PRACTICE_CARD_UNAVAILABLE_MESSAGE)).toBeInTheDocument());
  });

  it('has no Room 00 placeholder: no Room 00 copy and no practice-room-00 launch lookup, for any role', async () => {
    for (const role of ['student', 'test_user', 'school_admin'] as const) {
      const mock = setup(role, role === 'test_user' ? testRoomRpc() : studentRpc({ available: false }));
      await waitFor(() => expect(within(videoList()).getAllByRole('listitem')).toHaveLength(7));
      expect(screen.queryByText(/Room 00/)).toBeNull();
      expect(mock.log.some((e) => e.table === 'walkthrough_sandbox_launches')).toBe(false);
      if (role === 'school_admin') expect(screen.queryByTestId('library-practice-card')).toBeNull();
      document.body.innerHTML = '';
    }
  });

  it('Room 00 returned by a misconfigured server is never offered', async () => {
    setup('student', studentRpc({ available: true, roomId: 113, roomNumber: '00' }));
    await waitFor(() => expect(within(card()).getByText(PRACTICE_CARD_UNAVAILABLE_MESSAGE)).toBeInTheDocument());
  });
});

describe('Published course with missing transcript metadata', () => {
  it.each([undefined, null, '   '])('renders a locked seven-video course with transcript %s and no media', async transcript => {
    const locked: Rpc = (name, args) => {
      if (name === 'get_walkthrough_playback_progress') return { data: { covered: 6, total: 7, complete: false, videos: [] }, error: null };
      return testRoomRpc({ role: 'test_user', available: true, roomId: ROOM_101, roomNumber: '101', locked: true, covered: 6, total: 7 })(name, args);
    };
    const mock = setup('test_user', locked, { walkthrough_videos: videos.map(video => ({ ...video, transcript })) });
    expect(await screen.findByText(/no playable media or transcript/i)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Playback unavailable' })).toBeDisabled();
    expect(within(videoList()).getAllByRole('listitem')).toHaveLength(7);
    expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched to the end');
    expect(within(card()).queryByRole('button', { name: 'Start practice' })).toBeNull();
    expect(mock.rpcLog.filter(call => call.name.startsWith('start_'))).toHaveLength(0);
  });
});
