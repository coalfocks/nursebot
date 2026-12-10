import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { PRACTICE_CARD_UNAVAILABLE_MESSAGE } from '../components/learning/LibraryPracticeCard';
import { SEVEN_VIDEO_IDS, mockClient, type TableResolver } from '../test/practiceCaseFixtures';

// Room 101 Learning Library playback gate, UI half. The server (mocked here,
// per docs/learning-library-playback-gate-db.md) credits reported intervals and
// locks the single practice card until all seven current videos are covered.

const state = vi.hoisted(() => ({ client: null as unknown, role: 'student' }));
vi.mock('../lib/supabase', () => ({ get supabase() { return state.client; } }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'learner-1' }, profile: { id: 'learner-1', role: state.role, school_id: 'school-1', learner_program: 'medical' } }),
}));

import StudentWalkthroughVideos from './StudentWalkthroughVideos';

type Role = 'student' | 'test_user';
const ROOM_101 = 9101;
const DURATION = 10;
const videos = SEVEN_VIDEO_IDS.map((id, index) => ({ id, version: 1, title: `0${index + 1} | Video ${index + 1}`, status: 'published', audience: 'test_room', video_path: `v/${id}.mp4`, captions_path: null, transcript: 'transcript', description: '', learning_objective: '', duration_seconds: DURATION }));
// The seventh is the optional lesson.
const items = SEVEN_VIDEO_IDS.map((id, position) => ({ course_id: 'c1', course_version: 1, video_id: id, video_version: 1, position, required: position < 6 }));
const course = { id: 'c1', version: 1, title: 'Learning Library', description: '', audience: 'test_room', status: 'published', is_mandatory: false };
const missing = (name: string) => ({ data: null, error: { message: `Could not find the function public.${name} in the schema cache`, code: 'PGRST202' } });

/** Mock server: credits reports, derives coverage, gates the card. */
function server(role: Role, opts: { covered?: number; gateDeployed?: boolean } = {}) {
  const seconds = new Map<string, number>(SEVEN_VIDEO_IDS.slice(0, opts.covered ?? 0).map((id) => [id, DURATION]));
  const s = { role, openAttemptId: null as string | null, gateDeployed: opts.gateDeployed ?? true };
  const isCovered = (id: string) => (seconds.get(id) ?? 0) >= DURATION * 0.95;
  const coveredCount = () => SEVEN_VIDEO_IDS.filter(isCovered).length;
  const rpc = (name: string, args: unknown) => {
    if (!s.gateDeployed && (name === 'record_walkthrough_playback' || name === 'get_walkthrough_playback_progress')) return missing(name);
    if (name === 'record_walkthrough_playback') {
      const a = args as { p_video_id: string; p_start: number; p_end: number };
      seconds.set(a.p_video_id, (seconds.get(a.p_video_id) ?? 0) + (a.p_end - a.p_start));
      return { data: { videoId: a.p_video_id, videoVersion: 1, accepted: true, acceptedStart: a.p_start, acceptedEnd: a.p_end, covered: isCovered(a.p_video_id) }, error: null };
    }
    if (name === 'get_walkthrough_playback_progress') {
      return { data: { covered: coveredCount(), total: 7, complete: coveredCount() === 7, videos: videos.map((v, i) => ({ videoId: v.id, videoVersion: 1, title: v.title, position: i + 1, required: i < 6, covered: isCovered(v.id), coveredSeconds: seconds.get(v.id) ?? 0, durationSeconds: DURATION })) }, error: null };
    }
    if (name === 'get_learning_library_practice_card') {
      const base = { role, roomId: ROOM_101, roomNumber: '101', completedAttempts: 0, earlierAttempts: [] };
      if (!s.gateDeployed) return { data: { ...base, available: true, openAttemptId: role === 'student' ? s.openAttemptId : undefined }, error: null };
      const locked = coveredCount() < 7 && !s.openAttemptId;
      return { data: { ...base, available: !locked, locked, playback: { covered: coveredCount(), total: 7 }, openAttemptId: role === 'student' ? s.openAttemptId : undefined }, error: null };
    }
    if (name === 'start_learning_library_practice_card') { s.openAttemptId ??= (args as { p_attempt_id: string }).p_attempt_id; return { data: { assignmentId: s.openAttemptId }, error: null }; }
    if (name === 'get_mar_eligible_case_version') return { data: { caseVersion: 'room-101-mar-v1' }, error: null };
    if (name === 'get_manual_mar_readiness') return { data: { ready: true, available: true }, error: null };
    if (name === 'create_test_user_assignment_with_manual_snapshot') { s.openAttemptId = (args as { p_assignment_id: string }).p_assignment_id; return { data: {}, error: null }; }
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  };
  return { s, rpc, seconds };
}

function Landing({ kind }: { kind: string }) {
  const { assignmentId } = useParams();
  return <p data-testid="landed">{kind}:{assignmentId}</p>;
}

function setup(role: Role, srv: ReturnType<typeof server>) {
  state.role = role;
  const resolve: TableResolver = (table, calls) => {
    switch (table) {
      case 'walkthrough_courses': return { data: [course], error: null };
      case 'walkthrough_course_items': return { data: items, error: null };
      case 'walkthrough_videos': return { data: videos, error: null };
      case 'rooms': return { data: [{ id: ROOM_101, room_number: '101', is_active: true }], error: null };
      case 'student_room_assignments': return { data: srv.s.openAttemptId ? [{ id: srv.s.openAttemptId, room_id: ROOM_101, status: 'in_progress', completed_at: null, created_at: '2026-12-10' }] : [], error: null };
      case 'walkthrough_enrollments': return { data: [{ id: 'enr-1' }], error: null };
      case 'walkthrough_progress': {
        const upsert = calls.find(([method]) => method === 'upsert');
        return { data: upsert ? [upsert[1][0]] : [], error: null };
      }
      default: return { data: [], error: null };
    }
  };
  const mock = mockClient(resolve, srv.rpc as never);
  state.client = { ...mock.client, storage: { from: () => ({ createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://media.test/${path}` }, error: null }) }) } };
  const view = render(<MemoryRouter initialEntries={['/learning-library']}><Routes>
    <Route path="/learning-library" element={<StudentWalkthroughVideos />} />
    <Route path="/practice/:assignmentId" element={<Landing kind="practice" />} />
    <Route path="/assignment/:assignmentId" element={<Landing kind="assignment" />} />
  </Routes></MemoryRouter>);
  return { ...mock, view };
}

const card = () => screen.getByTestId('library-practice-card');
const videoList = () => screen.getByRole('list', { name: 'Course videos' });
const records = (mock: { rpcLog: Array<{ name: string; args: unknown }> }) => mock.rpcLog
  .filter((c) => c.name === 'record_walkthrough_playback')
  .map((c) => { const a = c.args as { p_video_id: string; p_video_version: number; p_start: number; p_end: number }; return [a.p_video_id, a.p_start, a.p_end]; });

// --- simulated media element -------------------------------------------------
let wallOffset = 0;
const realNow = Date.now.bind(Date);
type Media = { el: HTMLVideoElement; t: number; paused: boolean; seeking: boolean; rate: number };
async function media(): Promise<Media> {
  const el = await waitFor(() => { const found = document.querySelector('video'); if (!found) throw new Error('no video'); return found as HTMLVideoElement; });
  const m: Media = { el, t: 0, paused: true, seeking: false, rate: 1 };
  Object.defineProperty(el, 'currentTime', { configurable: true, get: () => m.t, set: (v: number) => { m.t = v; } });
  Object.defineProperty(el, 'paused', { configurable: true, get: () => m.paused });
  Object.defineProperty(el, 'seeking', { configurable: true, get: () => m.seeking });
  Object.defineProperty(el, 'playbackRate', { configurable: true, get: () => m.rate });
  return m;
}
const fire = (m: Media, type: string) => act(() => { m.el.dispatchEvent(new Event(type)); });
async function play(m: Media, to: number, rate = 1) {
  m.rate = rate;
  if (m.paused) { m.paused = false; await fire(m, 'playing'); }
  while (m.t < to - 1e-9) {
    wallOffset += 250 / Math.min(rate, 2);
    m.t = Math.round((m.t + 0.25) * 1000) / 1000;
    await fire(m, 'timeupdate');
  }
}
async function pause(m: Media) { m.paused = true; await fire(m, 'pause'); }
async function seek(m: Media, to: number) { m.seeking = true; await fire(m, 'seeking'); m.t = to; m.seeking = false; await fire(m, 'seeked'); }
async function selectVideo(n: number) {
  fireEvent.click(within(videoList()).getByText(`Video ${n}`, { selector: 'span' }));
  await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: `Video ${n}` })).toBeInTheDocument());
}

describe('Learning Library playback gate (mocked RPC)', () => {
  beforeEach(() => {
    state.client = null; wallOffset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + wallOffset);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['student', 'test_user'] as const)('%s: the single practice card renders BELOW the seven videos and the player', async (role) => {
    setup(role, server(role, { covered: 7 }));
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Start practice' })).toBeEnabled());
    expect(within(videoList()).getAllByRole('listitem')).toHaveLength(7);
    expect(videoList().compareDocumentPosition(card()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const player = screen.getByRole('heading', { level: 2, name: 'Video 1' });
    expect(player.compareDocumentPosition(card()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getAllByTestId('library-practice-card')).toHaveLength(1);
  });

  it.each(['student', 'test_user'] as const)('%s: 6 of 7 watched stays locked with clear copy; refresh on focus keeps it locked', async (role) => {
    const mock = setup(role, server(role, { covered: 6 }));
    await waitFor(() => expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched'));
    expect(within(card()).getByText('Watch all 7 videos, including the optional lesson, to unlock this practice case.')).toBeInTheDocument();
    expect(within(within(card()).getByRole('list', { name: 'Videos still to watch' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['Video 7 (optional)']);
    expect(within(card()).queryByRole('button', { name: /Start practice|Resume practice/ })).toBeNull();
    const before = mock.rpcLog.filter((c) => c.name === 'get_learning_library_practice_card').length;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(mock.rpcLog.filter((c) => c.name === 'get_learning_library_practice_card').length).toBeGreaterThan(before));
    expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched');
    expect(within(card()).queryByRole('button', { name: /Start practice/ })).toBeNull();
  });

  it.each(['student', 'test_user'] as const)('%s: acknowledgment alone never unlocks; real playback of the seventh video turns Locked into Start, which opens ONE attempt', async (role) => {
    const srv = server(role, { covered: 6 });
    const mock = setup(role, srv);
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    await selectVideo(7);
    const m = await media();
    fireEvent.click(screen.getByRole('button', { name: /mark complete/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: /Completed/ })).toBeInTheDocument());
    expect(records(mock)).toEqual([]);
    expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched');

    await play(m, 10);
    await waitFor(() => expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[6], 0, 10]]));
    const start = await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' }));
    fireEvent.click(start);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(role === 'student' ? /^practice:/ : /^assignment:/));
    const creates = mock.rpcLog.filter((c) => c.name === 'start_learning_library_practice_card' || c.name === 'create_test_user_assignment_with_manual_snapshot');
    expect(creates).toHaveLength(1);
    expect(screen.getByTestId('landed').textContent).toContain(srv.s.openAttemptId!);
  });

  it('only continuous play is reported: seeks, silent jumps and >2x playback are discarded', async () => {
    const mock = setup('student', server('student', { covered: 0 }));
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    const m = await media();
    await play(m, 3);
    await seek(m, 6); // [0,3] includes a seek: discarded
    await play(m, 7);
    m.t = 9; await fire(m, 'timeupdate'); // silent 2 s jump: [6,7] discarded
    await play(m, 9.5);
    await pause(m);
    await waitFor(() => expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[0], 9, 9.5]]));
    await play(m, 9.75, 4); // 4x playback is never credited
    await act(async () => { m.rate = 4; m.el.dispatchEvent(new Event('ratechange')); });
    await pause(m);
    await new Promise((r) => setTimeout(r, 20));
    expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[0], 9, 9.5]]);
  });

  it('flushes about every 10 s of play, on pause, when the tab is hidden and on pagehide', async () => {
    const mock = setup('student', server('student', { covered: 0 }));
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    await selectVideo(2);
    const m = await media();
    await play(m, 9.75);
    expect(records(mock)).toEqual([]);
    await play(m, 21);
    await waitFor(() => expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[1], 0, 10], [SEVEN_VIDEO_IDS[1], 10, 20]]));
    await play(m, 23);
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await waitFor(() => expect(records(mock).at(-1)).toEqual([SEVEN_VIDEO_IDS[1], 20, 23]));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await play(m, 25);
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(records(mock).at(-1)).toEqual([SEVEN_VIDEO_IDS[1], 23, 25]));
    visibility.mockRestore();
    await play(m, 26);
    await pause(m);
    await waitFor(() => expect(records(mock).at(-1)).toEqual([SEVEN_VIDEO_IDS[1], 25, 26]));
    for (const [, start, end] of records(mock)) expect((end as number) - (start as number)).toBeLessThanOrEqual(30);
  });

  it.each(['student', 'test_user'] as const)('%s: preview DB before the migration (RPCs missing) fails soft: no Start, playback and acknowledgment keep working, one warning', async (role) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const mock = setup(role, server(role, { covered: 0, gateDeployed: false }));
    await waitFor(() => expect(within(card()).getByText(PRACTICE_CARD_UNAVAILABLE_MESSAGE)).toBeInTheDocument());
    const m = await media();
    await play(m, 21);
    await pause(m);
    await play(m, 24);
    await pause(m);
    await new Promise((r) => setTimeout(r, 20));
    expect(mock.rpcLog.filter((c) => c.name === 'record_walkthrough_playback')).toHaveLength(1);
    expect(warn.mock.calls.filter(([message]) => String(message).includes('playback reporting is not available'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /mark complete/ }));
    await waitFor(() => expect(mock.log.some((e) => e.table === 'walkthrough_progress' && e.calls.some(([method]) => method === 'upsert'))).toBe(true));
    expect(within(card()).queryByRole('button', { name: /Start practice/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each(['student', 'test_user'] as const)('%s: a second tab shows Resume for the attempt started in another tab and opens the SAME attempt', async (role) => {
    const srv = server(role, { covered: 7 });
    const mock = setup(role, srv);
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Start practice' })).toBeInTheDocument());
    srv.s.openAttemptId = 'attempt-from-tab-1'; // the other tab started it
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'learning-library-practice-started', newValue: '1' })); });
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Resume practice' })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(`${role === 'student' ? 'practice' : 'assignment'}:attempt-from-tab-1`));
    expect(mock.rpcLog.some((c) => c.name === 'start_learning_library_practice_card' || c.name === 'create_test_user_assignment_with_manual_snapshot')).toBe(false);
  });

  it.each(['student', 'test_user'] as const)('%s: a stale Start in a second tab re-checks and opens the existing attempt instead of a duplicate', async (role) => {
    const srv = server(role, { covered: 7 });
    const mock = setup(role, srv);
    const start = await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' }));
    srv.s.openAttemptId = 'attempt-from-tab-1'; // no event reached this tab
    fireEvent.click(start);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(':attempt-from-tab-1'));
    expect(mock.rpcLog.some((c) => c.name === 'start_learning_library_practice_card' || c.name === 'create_test_user_assignment_with_manual_snapshot')).toBe(false);
  });

  it('an existing attempt resumes regardless of the gate (locked coverage)', async () => {
    const srv = server('student', { covered: 2 });
    srv.s.openAttemptId = 'open-before-gate';
    setup('student', srv);
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Resume practice' })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('practice:open-before-gate'));
  });
});
