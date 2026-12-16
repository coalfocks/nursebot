import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import { PRACTICE_CARD_UNAVAILABLE_MESSAGE } from '../components/learning/LibraryPracticeCard';
import { SEVEN_VIDEO_IDS, mockClient, type TableResolver } from '../test/practiceCaseFixtures';

// Room 101 Learning Library playback gate, UI half. The server (mocked here,
// per docs/learning-library-playback-gate-db.md) credits reported intervals and
// locks the single practice card until all seven current videos are covered.

const state = vi.hoisted(() => ({ client: null as unknown, role: 'student', learner: 'learner-1' }));
vi.mock('../lib/supabase', () => ({ get supabase() { return state.client; } }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: state.learner }, profile: { id: state.learner, role: state.role, school_id: 'school-1', learner_program: 'medical' } }),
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

/**
 * Mock server: credits reports, derives coverage (95 % AND reached the end,
 * i.e. some accepted report ended within 2 s of the duration), gates the card,
 * and starts/resumes exactly ONE attempt per learner (second caller: resumed:true).
 */
function server(role: Role, opts: { covered?: number; gateDeployed?: boolean; startDeployed?: boolean } = {}) {
  const seconds = new Map<string, number>(SEVEN_VIDEO_IDS.slice(0, opts.covered ?? 0).map((id) => [id, DURATION]));
  const reached = new Set<string>(SEVEN_VIDEO_IDS.slice(0, opts.covered ?? 0));
  const s = { role, openAttemptId: null as string | null, gateDeployed: opts.gateDeployed ?? true, startDeployed: opts.startDeployed ?? true, creates: 0 };
  const isCovered = (id: string) => (seconds.get(id) ?? 0) >= DURATION * 0.95 && reached.has(id);
  const coveredCount = () => SEVEN_VIDEO_IDS.filter(isCovered).length;
  const start = (id: string) => {
    if (s.openAttemptId) return { data: { assignmentId: s.openAttemptId, roomId: ROOM_101, roomNumber: '101', created: false, resumed: s.openAttemptId !== id, replayed: s.openAttemptId === id }, error: null };
    if (coveredCount() < 7) return { data: null, error: { code: '42501', message: 'PRACTICE_PLAYBACK_INCOMPLETE' } };
    s.openAttemptId = id; s.creates += 1;
    return { data: { assignmentId: id, roomId: ROOM_101, roomNumber: '101', created: true, resumed: false, replayed: false }, error: null };
  };
  const rpc = (name: string, args: unknown) => {
    if (!s.gateDeployed && (name === 'record_walkthrough_playback' || name === 'get_walkthrough_playback_progress' || name === 'start_learning_library_test_room_practice')) return missing(name);
    if (name === 'record_walkthrough_playback') {
      const a = args as { p_video_id: string; p_start: number; p_end: number };
      seconds.set(a.p_video_id, (seconds.get(a.p_video_id) ?? 0) + (a.p_end - a.p_start));
      if (a.p_end >= DURATION - 2) reached.add(a.p_video_id);
      return { data: { videoId: a.p_video_id, videoVersion: 1, accepted: true, acceptedStart: a.p_start, acceptedEnd: a.p_end, reachedEnd: reached.has(a.p_video_id), covered: isCovered(a.p_video_id) }, error: null };
    }
    if (name === 'get_walkthrough_playback_progress') {
      return { data: { covered: coveredCount(), total: 7, complete: coveredCount() === 7, videos: videos.map((v, i) => ({ videoId: v.id, videoVersion: 1, title: v.title, position: i + 1, required: i < 6, covered: isCovered(v.id), reachedEnd: reached.has(v.id), coveredSeconds: seconds.get(v.id) ?? 0, durationSeconds: DURATION })) }, error: null };
    }
    if (name === 'get_learning_library_practice_card') {
      const base = { role, roomId: ROOM_101, roomNumber: '101', completedAttempts: 0, earlierAttempts: [] };
      if (!s.gateDeployed) return { data: { ...base, available: true, openAttemptId: role === 'student' ? s.openAttemptId : undefined }, error: null };
      const locked = coveredCount() < 7 && !s.openAttemptId;
      return { data: { ...base, available: !locked, locked, playback: { covered: coveredCount(), total: 7 }, openAttemptId: s.openAttemptId }, error: null };
    }
    if (name === 'start_learning_library_practice_card' && role === 'student') return start((args as { p_attempt_id: string }).p_attempt_id);
    if (name === 'start_learning_library_test_room_practice' && role === 'test_user') return s.startDeployed ? start((args as { p_attempt_id: string }).p_attempt_id) : missing(name);
    return { data: null, error: { message: `unexpected rpc ${name}` } };
  };
  return { s, rpc, seconds };
}

const START_RPC = { student: 'start_learning_library_practice_card', test_user: 'start_learning_library_test_room_practice' } as const;
const FORBIDDEN_FROM_CARD = ['create_test_user_assignment_with_manual_snapshot', 'get_mar_eligible_case_version', 'get_manual_mar_readiness'];

function Landing({ kind }: { kind: string }) {
  const { assignmentId } = useParams();
  return <p data-testid="landed">{kind}:{assignmentId}</p>;
}

function setup(role: Role, srv: ReturnType<typeof server>, omitTranscript = false) {
  state.role = role;
  const resolve: TableResolver = (table, calls) => {
    switch (table) {
      case 'walkthrough_courses': return { data: [course], error: null };
      case 'walkthrough_course_items': return { data: items, error: null };
      case 'walkthrough_videos': return { data: omitTranscript ? videos.map(video => ({ ...video, transcript: undefined })) : videos, error: null };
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
  const view = render(page());
  return { ...mock, view };
}

function page() {
  return <MemoryRouter initialEntries={['/learning-library']}><Routes>
    <Route path="/learning-library" element={<StudentWalkthroughVideos />} />
    <Route path="/practice/:assignmentId" element={<Landing kind="practice" />} />
    <Route path="/assignment/:assignmentId" element={<Landing kind="assignment" />} />
  </Routes></MemoryRouter>;
}

const card = () => screen.getByTestId('library-practice-card');
const videoList = () => screen.getByRole('list', { name: 'Course videos' });
const records = (mock: { rpcLog: Array<{ name: string; args: unknown }> }) => mock.rpcLog
  .filter((c) => c.name === 'record_walkthrough_playback')
  .map((c) => { const a = c.args as { p_video_id: string; p_video_version: number; p_start: number; p_end: number }; return [a.p_video_id, a.p_start, a.p_end]; });

// --- simulated media element -------------------------------------------------
let wallOffset = 0;
const realNow = Date.now.bind(Date);
type Media = { el: HTMLVideoElement; t: number; paused: boolean; seeking: boolean; rate: number; ended: boolean };
async function media(): Promise<Media> {
  const el = await waitFor(() => { const found = document.querySelector('video'); if (!found) throw new Error('no video'); return found as HTMLVideoElement; });
  const m: Media = { el, t: 0, paused: true, seeking: false, rate: 1, ended: false };
  Object.defineProperty(el, 'ended', { configurable: true, get: () => m.ended });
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
/** What browsers do at the end: position = duration, paused, `pause` (ended=true) then `ended`. */
async function reachEnd(m: Media, end: number) {
  wallOffset += 250; m.t = end; m.paused = true; m.ended = true;
  await fire(m, 'pause'); await fire(m, 'ended');
}
async function seek(m: Media, to: number) { m.seeking = true; await fire(m, 'seeking'); m.t = to; m.seeking = false; await fire(m, 'seeked'); }
async function selectVideo(n: number) {
  fireEvent.click(within(videoList()).getByText(`Video ${n}`, { selector: 'span' }));
  await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: `Video ${n}` })).toBeInTheDocument());
}

describe('Learning Library playback gate (mocked RPC)', () => {
  beforeEach(() => {
    state.client = null; state.learner = 'learner-1'; wallOffset = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + wallOffset);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['student', 'test_user'] as const)('%s shows watched and acknowledged independently through the seventh video', async role => {
    const mock = setup(role, server(role, { covered: 6 }));
    const meter = () => screen.getByRole('progressbar', { name: 'Videos watched for practice' });
    await waitFor(() => expect(meter()).toHaveAttribute('aria-valuenow', '6'));
    expect(meter()).toHaveAttribute('aria-valuemax', '7');
    const lessons = () => within(videoList()).getAllByRole('button');
    expect(lessons()[0]).toHaveTextContent('Watched');
    expect(lessons()[0]).not.toHaveTextContent('Acknowledged');
    expect(lessons()[6]).toHaveTextContent('Watch for practice');
    expect(lessons()[6]).toHaveTextContent('Optional for course');
    expect(videoList().querySelector('.lucide-lock')).toBeNull();
    await selectVideo(7);
    expect(lessons()[6]).toHaveAttribute('aria-current', 'step');
    const m = await media();
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge lesson' }));
    await waitFor(() => expect(lessons()[6]).toHaveTextContent('Acknowledged'));
    expect(lessons()[6]).toHaveTextContent('Watch for practice');
    expect(lessons()[6]).not.toHaveTextContent('Watched');
    expect(meter()).toHaveAttribute('aria-valuenow', '6');
    expect(records(mock)).toHaveLength(0);
    expect(within(card()).queryByRole('button', { name: 'Start practice' })).toBeNull();
    await play(m, 10);
    await waitFor(() => expect(meter()).toHaveAttribute('aria-valuenow', '7'));
    expect(lessons()[6]).toHaveTextContent('Watched');
    expect(lessons()[6]).toHaveTextContent('Acknowledged');
    expect(await within(card()).findByRole('button', { name: 'Start practice' })).toBeEnabled();
  });

  it('removes watched indicators and the available practice action on learner switch', async () => {
    const srv = server('student', { covered: 7 });
    const { view } = setup('student', srv);
    expect(await within(await screen.findByTestId('library-practice-card')).findByRole('button', { name: 'Start practice' })).toBeEnabled();
    srv.seconds.clear();
    state.learner = 'learner-2';
    view.rerender(page());
    expect(screen.queryByRole('button', { name: 'Start practice' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('progressbar', { name: 'Videos watched for practice' })).toHaveAttribute('aria-valuenow', '0'));
    expect(within(videoList()).queryByText('Watched')).toBeNull();
    expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('0 of 7 watched');
    expect(srv.s.creates).toBe(0);
  });

  it('never gives the current version credit from a previous recording', async () => {
    const srv = server('student', { covered: 6 });
    let mismatch = true;
    const read = srv.rpc;
    srv.rpc = (name, args) => {
      const result = read(name, args);
      if (name === 'get_walkthrough_playback_progress' && mismatch && result.data && 'videos' in result.data && result.data.videos?.length) {
        result.data.videos[0].videoVersion = 2;
      }
      return result;
    };
    setup('student', srv);
    await waitFor(() => expect(within(videoList()).getAllByRole('button')[1]).toHaveTextContent('Watched'));
    expect(within(videoList()).getAllByRole('button')[0]).not.toHaveTextContent('Watched');
    expect(screen.queryByRole('progressbar', { name: 'Videos watched for practice' })).toBeNull();
    expect(screen.getByText('Video progress needs a refresh.')).toBeVisible();
    expect(within(card()).queryByText('Watched to the end')).toBeNull();
    mismatch = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh video progress' }));
    expect(await screen.findByRole('progressbar', { name: 'Videos watched for practice' })).toHaveAttribute('aria-valuenow', '6');
    expect(within(videoList()).getAllByRole('button')[0]).toHaveTextContent('Watched');
  });

  it('keeps acknowledgments distinct when playback evidence is unavailable', async () => {
    setup('student', server('student', { gateDeployed: false }));
    await screen.findByRole('list', { name: 'Course videos' });
    await selectVideo(7);
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge lesson' }));
    await waitFor(() => expect(within(videoList()).getAllByRole('button')[6]).toHaveTextContent('Acknowledged'));
    expect(within(videoList()).queryByText('Watched')).toBeNull();
    expect(screen.queryByRole('progressbar', { name: 'Videos watched for practice' })).toBeNull();
    expect(within(card()).queryByRole('button', { name: 'Start practice' })).toBeNull();
  });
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
    await waitFor(() => expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched to the end'));
    expect(within(card()).getByText('Watch all 7 videos to the end, including the optional lesson, to unlock this practice case.')).toBeInTheDocument();
    const rows = within(within(card()).getByRole('list', { name: 'Learning Library videos' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(rows).toEqual([...[1, 2, 3, 4, 5, 6].map((n) => `Video ${n}Watched to the end`), 'Video 7 (optional)Watch to the end']);
    expect(within(card()).queryByRole('button', { name: /Start practice|Resume practice/ })).toBeNull();
    const before = mock.rpcLog.filter((c) => c.name === 'get_learning_library_practice_card').length;
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    await waitFor(() => expect(mock.rpcLog.filter((c) => c.name === 'get_learning_library_practice_card').length).toBeGreaterThan(before));
    expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched to the end');
    expect(within(card()).queryByRole('button', { name: /Start practice/ })).toBeNull();
  });

  it('plays a video without a transcript, keeps six locked and unlocks only after the seventh plays', async () => {
    const mock = setup('test_user', server('test_user', { covered: 6 }), true);
    await screen.findByTestId('practice-locked');
    await selectVideo(7);
    const m = await media();
    expect(screen.getByText('Transcript not available for this video.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Playback unavailable' })).toBeDisabled();
    await fire(m, 'canplay');
    expect(screen.getByRole('button', { name: 'Acknowledge lesson' })).toBeEnabled();
    expect(records(mock)).toEqual([]);
    expect(within(card()).queryByRole('button', { name: 'Start practice' })).toBeNull();
    await play(m, 10);
    await waitFor(() => expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[6], 0, 10]]));
    expect(await within(card()).findByRole('button', { name: 'Start practice' })).toBeEnabled();
  });

  it.each(['student', 'test_user'] as const)('%s: acknowledgment alone never unlocks; real playback of the seventh video turns Locked into Start, which opens ONE attempt', async (role) => {
    const srv = server(role, { covered: 6 });
    const mock = setup(role, srv);
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    await selectVideo(7);
    const m = await media();
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge lesson' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Acknowledged' })).toBeDisabled());
    expect(records(mock)).toEqual([]);
    expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('6 of 7 watched');

    await play(m, 10);
    await waitFor(() => expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[6], 0, 10]]));
    const start = await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' }));
    fireEvent.click(start);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(role === 'student' ? /^practice:/ : /^assignment:/));
    const creates = mock.rpcLog.filter((c) => c.name === START_RPC[role]);
    expect(creates).toHaveLength(1);
    expect(srv.s.creates).toBe(1);
    expect(mock.rpcLog.some((c) => FORBIDDEN_FROM_CARD.includes(c.name))).toBe(false);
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
    const srv = server(role, { covered: 0, gateDeployed: false });
    const mock = setup(role, srv);
    await waitFor(() => expect(within(card()).getByText(PRACTICE_CARD_UNAVAILABLE_MESSAGE)).toBeInTheDocument());
    const m = await media();
    await play(m, 21);
    await pause(m);
    await play(m, 24);
    await pause(m);
    await new Promise((r) => setTimeout(r, 20));
    expect(mock.rpcLog.filter((c) => c.name === 'record_walkthrough_playback')).toHaveLength(1);
    expect(warn.mock.calls.filter(([message]) => String(message).includes('playback reporting is not available'))).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Acknowledge lesson' }));
    await waitFor(() => expect(mock.log.some((e) => e.table === 'walkthrough_progress' && e.calls.some(([method]) => method === 'upsert'))).toBe(true));
    expect(within(card()).queryByRole('button', { name: /Start practice/ })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(srv.s.creates).toBe(0);
    expect(mock.rpcLog.some((c) => c.name === START_RPC[role] || FORBIDDEN_FROM_CARD.includes(c.name))).toBe(false);
  });

  it('test_user: card gate deployed but the Test Room start RPC missing (partial deploy) fails soft: friendly error, nothing created, no Test Room chain', async () => {
    const srv = server('test_user', { covered: 7, startDeployed: false });
    const mock = setup('test_user', srv);
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' })));
    await waitFor(() => expect(within(card()).getByRole('alert')).toHaveTextContent('not available right now'));
    expect(screen.queryByTestId('landed')).toBeNull();
    expect(mock.rpcLog.some((c) => FORBIDDEN_FROM_CARD.includes(c.name))).toBe(false);
  });

  it.each(['student', 'test_user'] as const)('%s: a second tab shows Resume for the attempt started in another tab and opens the SAME attempt', async (role) => {
    const srv = server(role, { covered: 7 });
    const mock = setup(role, srv);
    await waitFor(() => expect(within(card()).getByRole('button', { name: 'Start practice' })).toBeInTheDocument());
    srv.s.openAttemptId = 'attempt-from-tab-1'; // the other tab started it
    await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'learning-library-practice-started', newValue: '1' })); });
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Resume practice' })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(`${role === 'student' ? 'practice' : 'assignment'}:attempt-from-tab-1`));
    expect(mock.rpcLog.some((c) => c.name === START_RPC[role] || FORBIDDEN_FROM_CARD.includes(c.name))).toBe(false);
  });

  it.each(['student', 'test_user'] as const)('%s: a stale Start in a second tab gets resumed:true from the server and opens the existing attempt (no duplicate)', async (role) => {
    const srv = server(role, { covered: 7 });
    const mock = setup(role, srv);
    const start = await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' }));
    srv.s.openAttemptId = 'attempt-from-tab-1'; // no event reached this tab
    fireEvent.click(start);
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent(`${role === 'student' ? 'practice' : 'assignment'}:attempt-from-tab-1`));
    expect(mock.rpcLog.filter((c) => c.name === START_RPC[role])).toHaveLength(1);
    expect(srv.s.creates).toBe(0);
    expect(mock.rpcLog.some((c) => FORBIDDEN_FROM_CARD.includes(c.name))).toBe(false);
  });

  it.each(['student', 'test_user'] as const)('%s: two tabs pressing Start at once both open the SAME attempt id', async (role) => {
    const srv = server(role, { covered: 7 });
    const mock = setup(role, srv);
    const second = render(page());
    const [cardA, cardB] = await waitFor(() => { const cards = screen.getAllByTestId('library-practice-card'); expect(cards).toHaveLength(2); return cards; });
    const startA = await waitFor(() => within(cardA).getByRole('button', { name: 'Start practice' }));
    const startB = await waitFor(() => within(cardB).getByRole('button', { name: 'Start practice' }));
    fireEvent.click(startA); fireEvent.click(startB);
    await waitFor(() => expect(screen.getAllByTestId('landed')).toHaveLength(2));
    const landed = screen.getAllByTestId('landed').map((el) => el.textContent);
    expect(new Set(landed).size).toBe(1);
    expect(landed[0]).toBe(`${role === 'student' ? 'practice' : 'assignment'}:${srv.s.openAttemptId}`);
    expect(mock.rpcLog.filter((c) => c.name === START_RPC[role])).toHaveLength(2);
    expect(srv.s.creates).toBe(1);
    expect(mock.rpcLog.some((c) => FORBIDDEN_FROM_CARD.includes(c.name))).toBe(false);
    second.unmount();
  });

  it.each(['student', 'test_user'] as const)('%s: a stale Start refused by the gate (PRACTICE_PLAYBACK_INCOMPLETE) turns the card Locked and opens nothing', async (role) => {
    const srv = server(role, { covered: 7 });
    const mock = setup(role, srv);
    const start = await waitFor(() => within(card()).getByRole('button', { name: 'Start practice' }));
    srv.seconds.clear(); // e.g. the course published a new video version in the meantime
    fireEvent.click(start);
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    await waitFor(() => expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('0 of 7 watched to the end'));
    expect(within(card()).queryByRole('button', { name: /Start practice/ })).toBeNull();
    expect(screen.queryByTestId('landed')).toBeNull();
    expect(srv.s.creates).toBe(0);
    expect(mock.rpcLog.some((c) => FORBIDDEN_FROM_CARD.includes(c.name))).toBe(false);
  });

  it('reaching the end flushes the final interval up to currentTime (pause+ended report once) and the card flips that lesson to "Watched to the end"', async () => {
    const srv = server('student', { covered: 0 });
    const mock = setup('student', srv);
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    const m = await media();
    await play(m, 7.75);
    await pause(m);
    await waitFor(() => expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[0], 0, 7.75]]));
    await waitFor(() => expect(within(card()).getAllByText('Watch to the end')).toHaveLength(7));
    await play(m, 9.75);
    await reachEnd(m, DURATION);
    await waitFor(() => expect(records(mock).at(-1)).toEqual([SEVEN_VIDEO_IDS[0], 7.75, 10]));
    expect(records(mock)).toHaveLength(2); // pause + ended do not double-report
    await waitFor(() => expect(within(card()).getByRole('list', { name: 'Learning Library videos' }).querySelector('li')).toHaveTextContent('Video 1Watched to the end'));
    expect(within(card()).getAllByText('Watch to the end')).toHaveLength(6);
    expect(within(card()).getByTestId('practice-locked-count')).toHaveTextContent('1 of 7 watched to the end');
  });

  it('ended after a seek near the end still sends the short real tail (< 0.25 s, final), never the skipped part', async () => {
    const mock = setup('student', server('student', { covered: 0 }));
    await waitFor(() => expect(within(card()).getByTestId('practice-locked')).toBeInTheDocument());
    const m = await media();
    m.paused = false; await fire(m, 'playing');
    await seek(m, 9.9);
    wallOffset += 100; m.t = 9.95; await fire(m, 'timeupdate');
    await reachEnd(m, DURATION);
    await waitFor(() => expect(records(mock)).toEqual([[SEVEN_VIDEO_IDS[0], 9.9, 10]]));
    // 0.1 s is far from 95 % coverage: still locked, still "Watch to the end".
    await new Promise((r) => setTimeout(r, 20));
    expect(within(card()).getAllByText('Watch to the end')).toHaveLength(7);
  });

  it('an existing attempt resumes regardless of the gate (locked coverage)', async () => {
    const srv = server('student', { covered: 2 });
    srv.s.openAttemptId = 'open-before-gate';
    setup('student', srv);
    fireEvent.click(await waitFor(() => within(card()).getByRole('button', { name: 'Resume practice' })));
    await waitFor(() => expect(screen.getByTestId('landed')).toHaveTextContent('practice:open-before-gate'));
  });
});
