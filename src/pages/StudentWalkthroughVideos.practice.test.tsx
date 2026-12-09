import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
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

function setup(role: 'student' | 'test_user', extra: Partial<Record<string, unknown>> = {}) {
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
  const mock = mockClient(resolve);
  state.client = { ...mock.client, storage: { from: () => ({ createSignedUrl: async () => ({ data: null, error: null }) }) } };
  render(<MemoryRouter><StudentWalkthroughVideos /></MemoryRouter>);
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

  it('Standard learner: no configured launch -> all seven show the availability message', async () => {
    const mock = setup('student');
    await waitFor(() => expect(screen.getAllByText(PRACTICE_UNAVAILABLE_MESSAGE)).toHaveLength(7));
    expect(mock.log.some((entry) => entry.table === 'rooms')).toBe(false);
  });

  it('Standard learner: Room 00 launch is never offered; a configured launch room is', async () => {
    setup('student', { walkthrough_sandbox_launches: [
      { slug: 'practice-room-00', room_id: roomIds[0], enabled: true },
      { slug: 'library-video-3', room_id: roomIds[2], enabled: true },
    ] });
    await waitFor(() => expect(within(cell(SEVEN_VIDEO_IDS[2])).getByRole('button', { name: /Practice this case/ })).toBeInTheDocument());
    expect(within(cell(SEVEN_VIDEO_IDS[0])).getByText(PRACTICE_UNAVAILABLE_MESSAGE)).toBeInTheDocument();
    expect(screen.getAllByText(PRACTICE_UNAVAILABLE_MESSAGE)).toHaveLength(6);
  });

  it('load failure shows an error with retry for each video', async () => {
    setup('test_user', { 'rooms:error': 'rls' });
    await waitFor(() => expect(within(cell(SEVEN_VIDEO_IDS[0])).getByRole('alert')).toHaveTextContent('Practice cases could not be checked.'));
    expect(within(cell(SEVEN_VIDEO_IDS[6])).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
