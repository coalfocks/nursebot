import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { SEVEN_VIDEO_IDS } from '../test/practiceCaseFixtures';

// Blocker (A) on PR #77: the Learning Library must list a standard learner's
// published course items even though those videos carry audience 'test_room',
// and must still hide drafts and videos outside the course. The mock below
// applies the query filters the page sends AND a stand-in for the server RLS
// (after 20261209200000 + 20261209210000), so a client-side audience filter
// would visibly drop rows here.

const state = vi.hoisted(() => ({ client: null as unknown, role: 'student' }));
vi.mock('../lib/supabase', () => ({ get supabase() { return state.client; } }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'learner-1' }, profile: { id: 'learner-1', role: state.role, school_id: 'school-1', learner_program: 'medical' } }),
}));

import StudentWalkthroughVideos from './StudentWalkthroughVideos';

type Row = Record<string, unknown>;
const video = (id: string, title: string, extra: Row = {}): Row => ({
  id, version: 1, title, status: 'published', audience: 'test_room', description: '', learning_objective: '', duration_seconds: 10,
  transcript: 'transcript', video_path: `f-${id.slice(0, 8)}/${id}.mp4`, captions_path: `f-${id.slice(0, 8)}/${id}.vtt`, ...extra,
});
const SEVEN = SEVEN_VIDEO_IDS.map((id, i) => video(id, `0${i + 1} | Course video ${i + 1}`));
const DRAFT_IN_COURSE = video('dddddddd-0000-0000-0000-000000000001', 'Draft course video', { status: 'draft' });
const OTHER_COURSE_ONLY = video('eeeeeeee-0000-0000-0000-000000000001', 'Admin course video', { audience: 'admin' });
const TEST_ROOM_ONLY = video('eeeeeeee-0000-0000-0000-000000000002', 'Test Room only video');
const STUDENT_AUDIENCE_NO_COURSE = video('eeeeeeee-0000-0000-0000-000000000003', 'Student-audience video outside the course', { audience: 'student' });
const ALL_VIDEOS = [...SEVEN, DRAFT_IN_COURSE, OTHER_COURSE_ONLY, TEST_ROOM_ONLY, STUDENT_AUDIENCE_NO_COURSE];

const STUDENT_COURSE = { id: 'student-course', version: 1, title: 'Student Learning Library Preview', description: '', audience: 'student', status: 'published', is_mandatory: false };
const TEST_ROOM_COURSE = { id: 'test-room-course', version: 1, title: 'Test Room Learning Library', description: '', audience: 'test_room', status: 'published', is_mandatory: false };
const items = (courseId: string, ids: string[]) => ids.map((video_id, position) => ({ course_id: courseId, course_version: 1, video_id, video_version: 1, position, required: true }));
const ITEMS = [
  ...items('student-course', [...SEVEN_VIDEO_IDS, DRAFT_IN_COURSE.id as string]),
  ...items('test-room-course', [...SEVEN_VIDEO_IDS]),
  ...items('admin-course', [OTHER_COURSE_ONLY.id as string]),
];

/** Server RLS stand-in for walkthrough_videos SELECT, per role. */
function rlsReadable(role: string, row: Row, courseGrantPolicy: boolean): boolean {
  if (row.status !== 'published') return false;
  if (role === 'test_user') return row.audience === 'test_room';
  if (role !== 'student') return false;
  const inStudentCourse = ITEMS.some((item) => item.course_id === 'student-course' && item.video_id === row.id);
  return row.audience === 'student' || row.audience === 'both' || (courseGrantPolicy && inStudentCourse);
}
/** Storage RLS stand-in: the existing audience policy (video files only) OR, once
 * 20261209210000 is applied, the exact video/caption file of a published video
 * in the student's published course. */
function storageReadable(role: string, path: string, courseGrantPolicy: boolean): boolean {
  return ALL_VIDEOS.some((row) => {
    if (row.status !== 'published') return false;
    const audienceMatch = (role === 'test_user' && row.audience === 'test_room') || (role === 'student' && (row.audience === 'student' || row.audience === 'both'));
    if (audienceMatch && row.video_path === path) return true;
    const inStudentCourse = ITEMS.some((item) => item.course_id === 'student-course' && item.video_id === row.id);
    return courseGrantPolicy && role === 'student' && inStudentCourse && (row.video_path === path || row.captions_path === path);
  });
}

type Call = [string, unknown[]];
function applyFilters(rows: Row[], calls: Call[]): Row[] {
  return calls.reduce((acc, [method, args]) => {
    if (method === 'eq') return acc.filter((row) => row[args[0] as string] === args[1]);
    if (method === 'in') return acc.filter((row) => (args[1] as unknown[]).includes(row[args[0] as string]));
    return acc;
  }, rows);
}

function setup(role: 'student' | 'test_user', { courseGrantPolicy = true, rpc = studentRpc() } = {}) {
  state.role = role;
  const log: Array<{ table: string; calls: Call[] }> = [];
  const rpcLog: Array<{ name: string; args: unknown }> = [];
  const signed: string[] = [];
  const tables: Record<string, Row[]> = {
    walkthrough_courses: (role === 'test_user' ? [TEST_ROOM_COURSE] : [STUDENT_COURSE]) as Row[],
    walkthrough_course_items: ITEMS,
    walkthrough_videos: ALL_VIDEOS.filter((row) => rlsReadable(role, row, courseGrantPolicy)),
  };
  const client = {
    from(table: string) {
      const calls: Call[] = [];
      log.push({ table, calls });
      const result = () => ({ data: applyFilters(tables[table] ?? [], calls), error: null });
      const builder: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'in', 'order', 'limit', 'insert', 'update', 'upsert']) builder[method] = (...args: unknown[]) => { calls.push([method, args]); return builder; };
      builder.maybeSingle = () => Promise.resolve({ data: result().data[0] ?? null, error: null });
      builder.single = builder.maybeSingle;
      builder.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(result()).then(ok, bad);
      return builder;
    },
    rpc(name: string, args: unknown) { rpcLog.push({ name, args }); return Promise.resolve(rpc(name, args)); },
    storage: {
      from: (bucket: string) => ({
        createSignedUrl: async (path: string) => {
          signed.push(`${bucket}:${path}`);
          return bucket === 'walkthrough_videos' && storageReadable(role, path, courseGrantPolicy)
            ? { data: { signedUrl: `https://signed.example/${path}` }, error: null }
            : { data: null, error: { message: 'Object not found' } };
        },
      }),
    },
  };
  state.client = client;
  render(<MemoryRouter initialEntries={['/learning-library']}><Routes>
    <Route path="/learning-library" element={<StudentWalkthroughVideos />} />
    <Route path="/practice/:assignmentId" element={<Landing kind="practice" />} />
    <Route path="/assignment/:assignmentId" element={<Landing kind="assignment" />} />
  </Routes></MemoryRouter>);
  return { log, rpcLog, signed };
}

function Landing({ kind }: { kind: string }) {
  const { assignmentId } = useParams();
  return <p data-testid="landed">{kind}:{assignmentId}</p>;
}

type Rpc = (name: string, args: unknown) => { data: unknown; error: { message: string } | null };
function studentRpc(): Rpc {
  return (name, args) => {
    if (name === 'get_walkthrough_playback_progress') return { data: { covered: 7, total: 7, complete: true, videos: [] }, error: null };
    if (name === 'get_learning_library_practice_card') return { data: { role: 'student', available: true, locked: false, roomId: 9101, roomNumber: '101', openAttemptId: null, completedAttempts: 0, earlierAttempts: [] }, error: null };
    if (name === 'start_learning_library_practice_card') return { data: { assignmentId: (args as { p_attempt_id: string }).p_attempt_id, created: true }, error: null };
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  };
}
const testRoomRpc: Rpc = (name, args) => {
  if (name === 'get_learning_library_practice_card') return { data: { role: 'test_user', available: false }, error: null };
  if (name === 'get_walkthrough_playback_progress') return { data: { covered: 0, total: 7, complete: false, videos: [] }, error: null };
  if (name === 'get_mar_eligible_case_version') return { data: { caseVersion: 'room-mar-v1' }, error: null };
  if (name === 'get_manual_mar_readiness') return { data: { ready: true, available: true }, error: null };
  if (name === 'create_test_user_assignment_with_manual_snapshot') return { data: { assignmentId: (args as { p_assignment_id: string }).p_assignment_id }, error: null };
  return { data: null, error: { message: `unexpected rpc ${name}` } };
};

const courseList = () => screen.getByRole('list', { name: 'Course videos' });
const listedTitles = () => within(courseList()).getAllByRole('listitem').map((li) => li.querySelector('button span.flex-1')?.textContent);

describe('Learning Library: standard learners follow the published course grant', () => {
  beforeEach(() => { state.client = null; });

  it('lists all seven course videos even though their audience is test_room', async () => {
    const { log } = setup('student');
    await waitFor(() => expect(listedTitles()).toHaveLength(7));
    expect(listedTitles()).toEqual(SEVEN.map((_, i) => `Course video ${i + 1}`));
    const videoQueries = log.filter((entry) => entry.table === 'walkthrough_videos');
    expect(videoQueries).toHaveLength(1);
    expect(videoQueries[0].calls).toContainEqual(['in', ['id', [...SEVEN_VIDEO_IDS, DRAFT_IN_COURSE.id]]]);
    expect(videoQueries[0].calls).toContainEqual(['eq', ['status', 'published']]);
    expect(videoQueries[0].calls.some(([method, args]) => method === 'in' && args[0] === 'audience')).toBe(false);
  });

  it('still hides drafts and videos outside the granted course', async () => {
    setup('student');
    await waitFor(() => expect(listedTitles()).toHaveLength(7));
    for (const hidden of ['Draft course video', 'Admin course video', 'Test Room only video', 'Student-audience video outside the course']) {
      expect(screen.queryByText(hidden)).toBeNull();
    }
  });

  it('only ever requests course item ids (never another course\'s videos)', async () => {
    const { log } = setup('student');
    await waitFor(() => expect(listedTitles()).toHaveLength(7));
    const requested = log.filter((e) => e.table === 'walkthrough_videos').flatMap((e) => e.calls.filter(([m, a]) => m === 'in' && a[0] === 'id').flatMap(([, a]) => a[1] as string[]));
    expect(requested).not.toContain(OTHER_COURSE_ONLY.id);
    expect(requested).not.toContain(TEST_ROOM_ONLY.id);
    expect(requested).not.toContain(STUDENT_AUDIENCE_NO_COURSE.id);
  });

  it.each(SEVEN_VIDEO_IDS.map((id, i) => [i + 1, id]))('video %i: signs its video and caption file and renders the player with captions', async (n, id) => {
    const { signed } = setup('student');
    await waitFor(() => expect(listedTitles()).toHaveLength(7));
    fireEvent.click(within(courseList()).getByText(`Course video ${n}`, { selector: 'span' }));
    const row = SEVEN.find((v) => v.id === id)!;
    const player = await waitFor(() => { const el = document.querySelector('video'); if (!el || el.getAttribute('src') !== `https://signed.example/${row.video_path}`) throw new Error('player not ready'); return el; });
    expect(player.querySelector('track[kind="captions"]')?.getAttribute('src')).toBe(`https://signed.example/${row.captions_path}`);
    expect(signed).toContain(`walkthrough_videos:${row.video_path}`);
    expect(signed).toContain(`walkthrough_videos:${row.captions_path}`);
    expect(screen.queryByText(/not ready for playback/)).toBeNull();
    // No practice action inside the video list or the player.
    expect(within(courseList()).queryByRole('button', { name: /practice/i })).toBeNull();
  });

  it('one shared card (not per video) starts Room 101 practice through the server RPC and opens /practice/<id>', async () => {
    const { rpcLog, log } = setup('student');
    await waitFor(() => expect(listedTitles()).toHaveLength(7));
    const cards = await waitFor(() => { const found = screen.getAllByTestId('library-practice-card'); return found; });
    expect(cards).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: /Start practice|Resume practice/ })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Practice this case/ })).toBeNull();
    fireEvent.click(within(cards[0]).getByRole('button', { name: 'Start practice' }));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(/^practice:/));
    const start = rpcLog.filter((call) => call.name === 'start_learning_library_practice_card');
    expect(start).toHaveLength(1);
    expect(screen.getByTestId('landed')).toHaveTextContent(`practice:${(start[0].args as { p_attempt_id: string }).p_attempt_id}`);
    expect(rpcLog.some((call) => call.name === 'start_learning_library_practice' || call.name === 'list_learning_library_practice')).toBe(false);
    expect(log.some((e) => e.table === 'student_room_assignments' || e.table === 'walkthrough_sandbox_launches')).toBe(false);
  });

  it('before the migrations are applied (no course-grant RLS) the course stays empty, exactly as today', async () => {
    setup('student', { courseGrantPolicy: false });
    await waitFor(() => expect(screen.getByText(/No learning course is published for this role yet/)).toBeInTheDocument());
    expect(screen.queryByRole('list', { name: 'Course videos' })).toBeNull();
  });
});

describe('Learning Library: Test Room learners are unchanged', () => {
  beforeEach(() => { state.client = null; });

  it('keeps the audience query and lists the seven Test Room videos with playback', async () => {
    const { log, signed } = setup('test_user', { rpc: testRoomRpc });
    await waitFor(() => expect(listedTitles()).toHaveLength(7));
    const videoQueries = log.filter((entry) => entry.table === 'walkthrough_videos');
    expect(videoQueries).toHaveLength(1);
    expect(videoQueries[0].calls).toEqual([['select', ['*']], ['in', ['audience', ['test_room']]], ['eq', ['status', 'published']]]);
    await waitFor(() => expect(document.querySelector('video')?.getAttribute('src')).toBe(`https://signed.example/${SEVEN[0].video_path}`));
    expect(signed).toContain(`walkthrough_videos:${SEVEN[0].video_path}`);
  });
});
