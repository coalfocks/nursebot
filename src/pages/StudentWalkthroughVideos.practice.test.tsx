import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { PRACTICE_CASE_ROOMS_BY_VIDEO, ROOM_00_ID } from '../lib/practiceCases';
import { PRACTICE_UNAVAILABLE_MESSAGE } from '../components/learning/PracticeCaseAction';
import { SEVEN_VIDEO_IDS, mockClient, type TableResolver } from '../test/practiceCaseFixtures';

const state = vi.hoisted(() => ({ client: null as unknown, role: 'test_user' }));
vi.mock('../lib/supabase', () => ({ get supabase() { return state.client; } }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'learner-1' }, profile: { id: 'learner-1', role: state.role, school_id: 'school-1', learner_program: 'medical' } }),
}));

import StudentWalkthroughVideos from './StudentWalkthroughVideos';

const videos = SEVEN_VIDEO_IDS.map((id, index) => ({ id, version: 1, title: `0${index + 1} | Video ${index + 1}`, status: 'published', audience: 'test_room', video_path: null, captions_path: null, transcript: 'transcript', description: '', learning_objective: '', duration_seconds: 10 }));
const items = SEVEN_VIDEO_IDS.map((id, position) => ({ course_id: 'c1', course_version: 1, video_id: id, video_version: 1, position, required: true }));
const course = { id: 'c1', version: 1, title: 'Test Room Learning Library', description: '', audience: 'test_room', status: 'published', is_mandatory: false };
const roomIds = Object.values(PRACTICE_CASE_ROOMS_BY_VIDEO);

type Rpc = (name: string, args: unknown) => { data: unknown; error: { message: string; code?: string } | null };
const missingFunction: Rpc = (name) => ({ data: null, error: { message: `Could not find the function public.${name} in the schema cache`, code: 'PGRST202' } });
const testRoomRpc: Rpc = (name, args) => {
  if (name === 'get_mar_eligible_case_version') return { data: { caseVersion: 'room-mar-v1' }, error: null };
  if (name === 'get_manual_mar_readiness') return { data: { ready: true, available: true }, error: null };
  if (name === 'create_test_user_assignment_with_manual_snapshot') return { data: { assignmentId: (args as { p_assignment_id: string }).p_assignment_id }, error: null };
  return { data: null, error: { message: `unexpected rpc ${name}` } };
};
const studentRpc = (options: Array<{ videoId: string; roomId: number; openAttemptId?: string | null; completedAttempts?: number }>): Rpc => (name, args) => {
  if (name === 'list_learning_library_practice') return { data: options.map((o) => ({ openAttemptId: null, completedAttempts: 0, ...o })), error: null };
  if (name === 'start_learning_library_practice') return { data: { assignmentId: (args as { p_attempt_id: string }).p_attempt_id, created: true }, error: null };
  return { data: null, error: { message: `unexpected rpc ${name}` } };
};
const allOptions = () => SEVEN_VIDEO_IDS.map((videoId) => ({ videoId, roomId: PRACTICE_CASE_ROOMS_BY_VIDEO[videoId] }));

function Landing({ kind }: { kind: string }) {
  const { assignmentId } = useParams();
  return <p data-testid="landed">{kind}:{assignmentId}</p>;
}

function setup(role: 'student' | 'test_user', extra: Partial<Record<string, unknown>> = {}, rpc: Rpc = role === 'student' ? missingFunction : testRoomRpc) {
  state.role = role;
  const resolve: TableResolver = (table) => {
    if (`${table}:error` in extra) return { data: null, error: { message: String(extra[`${table}:error`]) } };
    if (table in extra) return { data: extra[table], error: null };
    switch (table) {
      case 'walkthrough_courses': return { data: [course], error: null };
      case 'walkthrough_course_items': return { data: items, error: null };
      case 'walkthrough_videos': return { data: videos, error: null };
      case 'rooms': return { data: roomIds.map((id) => ({ id, room_number: String(id), is_active: true })), error: null };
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

const cell = (videoId: string) => screen.getByTestId(`practice-${videoId}`);

describe('Learning Library practice-case action (mocked RPC/RLS)', () => {
  beforeEach(() => { state.client = null; });

  it('Test Room learner: all seven videos render "Practice this case"', async () => {
    setup('test_user');
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Practice this case:/ })).toHaveLength(7));
    for (const id of SEVEN_VIDEO_IDS) expect(within(cell(id)).getByRole('button', { name: /Practice this case/ })).toBeEnabled();
  });

  it('Test Room learner: resume vs new vs completed-preserved per video', async () => {
    setup('test_user', { student_room_assignments: [
      { id: 'open-1', room_id: roomIds[0], status: 'in_progress', completed_at: null, created_at: '2026-12-02' },
      { id: 'done-2', room_id: roomIds[1], status: 'completed', completed_at: '2026-12-01', created_at: '2026-12-01' },
    ] });
    await waitFor(() => expect(within(cell(SEVEN_VIDEO_IDS[0])).getByRole('button', { name: /Resume practice/ })).toBeInTheDocument());
    expect(within(cell(SEVEN_VIDEO_IDS[1])).getByRole('button', { name: /Practice this case/ })).toBeInTheDocument();
    expect(within(cell(SEVEN_VIDEO_IDS[1])).getByText(/completed attempts and feedback are kept/)).toBeInTheDocument();
  });

  it('Test Room learner: archived/unreadable rooms and Room 00 show the availability message', async () => {
    setup('test_user', { rooms: [
      { id: roomIds[0], room_number: '201', is_active: false },
      { id: ROOM_00_ID, room_number: '00', is_active: true },
    ] });
    await waitFor(() => expect(screen.getAllByText(PRACTICE_UNAVAILABLE_MESSAGE)).toHaveLength(7));
    expect(screen.queryByRole('button', { name: /Practice this case|Resume practice/ })).toBeNull();
  });

  it('Standard learner before the migration is applied (RPC missing): all seven show the availability message', async () => {
    const mock = setup('student');
    await waitFor(() => expect(screen.getAllByText(PRACTICE_UNAVAILABLE_MESSAGE)).toHaveLength(7));
    expect(screen.queryByRole('alert')).toBeNull();
    // Only the pre-existing Room 00 launcher reads walkthrough_sandbox_launches; practice reads no tables.
    expect(mock.log.some((entry) => ['rooms', 'student_room_assignments'].includes(entry.table))).toBe(false);
    for (const entry of mock.log.filter((e) => e.table === 'walkthrough_sandbox_launches')) expect(entry.calls).toContainEqual(['eq', ['slug', 'practice-room-00']]);
  });

  it('Standard learner: server lists nothing eligible -> all seven unavailable', async () => {
    setup('student', {}, studentRpc([]));
    await waitFor(() => expect(screen.getAllByText(PRACTICE_UNAVAILABLE_MESSAGE)).toHaveLength(7));
  });

  it('Standard learner: only server-approved videos get the action; Room 00 is never offered', async () => {
    setup('student', {}, studentRpc([{ videoId: SEVEN_VIDEO_IDS[2], roomId: roomIds[2] }, { videoId: SEVEN_VIDEO_IDS[0], roomId: ROOM_00_ID }]));
    await waitFor(() => expect(within(cell(SEVEN_VIDEO_IDS[2])).getByRole('button', { name: /Practice this case/ })).toBeInTheDocument());
    expect(within(cell(SEVEN_VIDEO_IDS[0])).getByText(PRACTICE_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getAllByText(PRACTICE_UNAVAILABLE_MESSAGE)).toHaveLength(6);
  });

  it.each(SEVEN_VIDEO_IDS.map((id, index) => [index + 1, id]))('Standard learner video %i: starts through start_learning_library_practice and opens /practice/<id>', async (_n, videoId) => {
    const mock = setup('student', {}, studentRpc(allOptions()));
    const button = await waitFor(() => within(cell(videoId)).getByRole('button', { name: /Practice this case/ }));
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(/^practice:/));
    const start = mock.rpcLog.filter((call) => call.name === 'start_learning_library_practice');
    expect(start).toHaveLength(1);
    expect((start[0].args as { p_video_id: string }).p_video_id).toBe(videoId);
    expect(screen.getByTestId('landed')).toHaveTextContent(`practice:${(start[0].args as { p_attempt_id: string }).p_attempt_id}`);
    expect(mock.rpcLog.map((call) => call.name)).not.toContain('create_test_user_assignment_with_manual_snapshot');
    expect(mock.log.filter((entry) => entry.table === 'student_room_assignments')).toHaveLength(0);
  });

  it.each(SEVEN_VIDEO_IDS.map((id, index) => [index + 1, id]))('Standard learner video %i: resumes the open attempt without a start call', async (_n, videoId) => {
    const mock = setup('student', {}, studentRpc(allOptions().map((o) => ({ ...o, openAttemptId: `open-${o.roomId}`, completedAttempts: 1 }))));
    const button = await waitFor(() => within(cell(videoId)).getByRole('button', { name: /Resume practice/ }));
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(`practice:open-${PRACTICE_CASE_ROOMS_BY_VIDEO[videoId]}`));
    expect(mock.rpcLog.map((call) => call.name)).toEqual(['list_learning_library_practice']);
  });

  it.each(SEVEN_VIDEO_IDS.map((id, index) => [index + 1, id]))('Test Room learner video %i: unchanged chain, opens /assignment/<id>', async (_n, videoId) => {
    const mock = setup('test_user');
    const button = await waitFor(() => within(cell(videoId)).getByRole('button', { name: /Practice this case/ }));
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(/^assignment:/));
    expect(mock.rpcLog.map((call) => call.name)).toEqual(['get_mar_eligible_case_version', 'get_manual_mar_readiness', 'create_test_user_assignment_with_manual_snapshot']);
    expect((mock.rpcLog[2].args as { p_room_id: number }).p_room_id).toBe(PRACTICE_CASE_ROOMS_BY_VIDEO[videoId]);
    expect(mock.rpcLog.map((call) => call.name)).not.toContain('start_learning_library_practice');
  });

  it('load failure shows an error with retry for each video', async () => {
    setup('test_user', { 'rooms:error': 'rls' });
    await waitFor(() => expect(within(cell(SEVEN_VIDEO_IDS[0])).getByRole('alert')).toHaveTextContent('Practice cases could not be checked.'));
    expect(within(cell(SEVEN_VIDEO_IDS[6])).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
