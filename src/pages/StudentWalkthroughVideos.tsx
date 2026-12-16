import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, Film, Loader2, RefreshCw } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import type { Database } from '../lib/database.types';
import Navbar from '../components/Navbar';
import { courseVideoIds, displayWalkthroughTitle, readsVideosByCourseGrant, visibleWalkthroughAudiences } from '../lib/walkthrough';
import { isTestUser } from '../lib/roles';
import LibraryPracticeCard from '../components/learning/LibraryPracticeCard';
import { loadPracticeCard, practiceAttemptPath, PracticeLockedError, startPracticeAttempt, type PracticeCard, type PracticeRole } from '../lib/practiceCases';
import { loadPlaybackProgress, PlaybackReporter, supabasePlaybackSender, type PlaybackProgress } from '../lib/playbackEvidence';
import { announcePracticeStarted, subscribePracticeChanges } from '../lib/practiceSync';
import { usePlaybackEvidence } from '../components/learning/usePlaybackEvidence';

type Video = Database['public']['Tables']['walkthrough_videos']['Row'];
type Course = Database['public']['Tables']['walkthrough_courses']['Row'];
type Item = Database['public']['Tables']['walkthrough_course_items']['Row'];
type Progress = Database['public']['Tables']['walkthrough_progress']['Row'];

export default function StudentWalkthroughVideos() {
  const { user, profile } = useAuthStore();
  return <LibrarySession key={JSON.stringify([user?.id, profile?.role, profile?.school_id])} />;
}

function LibrarySession() {
  const { user, profile } = useAuthStore();
  const [course, setCourse] = useState<Course | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [videos, setVideos] = useState<Video[]>([]);
  const [progress, setProgress] = useState<Progress[]>([]);
  const [current, setCurrent] = useState(0);
  const [url, setUrl] = useState<string | null>(null);
  const [captionUrl, setCaptionUrl] = useState<string | null>(null);
  const [playbackReady, setPlaybackReady] = useState(false);
  const [mediaError, setMediaError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const navigate = useNavigate();
  const practiceRole: PracticeRole | null = profile?.role === 'test_user' || profile?.role === 'student' ? profile.role : null;
  const [practice, setPractice] = useState<PracticeCard | null>(null);
  const [practiceLoadError, setPracticeLoadError] = useState('');
  const [playbackUnavailable, setPlaybackUnavailable] = useState(false);
  const playbackRead = useRef(0);
  const [playback, setPlayback] = useState<PlaybackProgress | null>(null);
  const [videoElement, setVideoElement] = useState<HTMLVideoElement | null>(null);
  const practiceLoading = useRef<Promise<PracticeCard | null> | null>(null);
  const sessionToken = useRef<string | null>(null);

  /** Per-video playback coverage (locked-state copy). Missing RPC / errors leave it unknown; never throws. */
  const refreshPlayback = useCallback(async () => {
    if (!practiceRole) return null;
    const request = ++playbackRead.current;
    try {
      const next = await loadPlaybackProgress(supabase);
      if (request !== playbackRead.current) return null;
      setPlaybackUnavailable(!next || !next.total);
      setPlayback(next);
      return next;
    } catch (progressError) {
      if (request !== playbackRead.current) return null;
      setPlayback(null);
      setPlaybackUnavailable(true);
      console.warn('Video playback progress could not be checked', progressError);
      return null;
    }
  }, [practiceRole]);

  const userId = user?.id ?? null;
  const loadPractice = useCallback(() => {
    if (!userId || !practiceRole) return Promise.resolve(null);
    // Coalesce focus + visibilitychange + broadcast arriving together.
    if (practiceLoading.current) return practiceLoading.current;
    const run = (async () => {
      setPracticeLoadError('');
      void refreshPlayback();
      try {
        const next = await loadPracticeCard(supabase, practiceRole, userId);
        setPractice(next);
        return next;
      } catch (practiceError) {
        console.error('Practice case availability failed', practiceError);
        setPracticeLoadError('The practice case could not be checked.');
        return null;
      }
    })().finally(() => { practiceLoading.current = null; });
    practiceLoading.current = run;
    return run;
  }, [userId, practiceRole, refreshPlayback]);

  // After each credited flush: refresh coverage; once every video is covered
  // re-read the card so the server's gate can turn Locked into Start.
  const practiceRef = useRef(practice);
  practiceRef.current = practice;
  const playbackRef = useRef(playback);
  playbackRef.current = playback;
  const afterPlaybackFlush = useCallback(async () => {
    const next = await refreshPlayback();
    if (next?.complete && practiceRef.current?.state.kind === 'locked') void loadPractice();
  }, [refreshPlayback, loadPractice]);

  const reporter = useMemo(() => (practiceRole ? new PlaybackReporter(supabasePlaybackSender(supabase, () => {
    const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
    const apiKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
    return url && apiKey && sessionToken.current ? { url, apiKey, token: sessionToken.current } : null;
  })) : null), [practiceRole]);

  // Cache the access token for best-effort keepalive flushes on pagehide.
  useEffect(() => {
    const auth = (supabase as { auth?: typeof supabase.auth }).auth;
    if (!auth?.getSession || !auth.onAuthStateChange) return undefined;
    void auth.getSession().then(({ data }) => { sessionToken.current = data.session?.access_token ?? null; }, () => undefined);
    const { data } = auth.onAuthStateChange((_event, session) => { sessionToken.current = session?.access_token ?? null; });
    return () => data.subscription.unsubscribe();
  }, []);

  // Another tab started an attempt, or this tab came back: re-read the card.
  useEffect(() => (practiceRole ? subscribePracticeChanges(() => { void loadPractice(); }) : undefined), [practiceRole, loadPractice]);

  const load = async () => {
    if (!user || !profile?.role) return;
    setLoading(true); setError('');
    // The library can expose a reviewed/preview course before it becomes a
    // required onboarding gate. StudentLearningGate intentionally checks
    // is_mandatory separately, so publishing a preview cannot lock cases.
    const visibleAudiences = visibleWalkthroughAudiences(profile.role);
    const courseResult = await supabase.from('walkthrough_courses').select('*').eq('status', 'published').in('audience', visibleAudiences).order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (courseResult.error) { setError(courseResult.error.message); setLoading(false); return; }
    if (!courseResult.data) { setCourse(null); setLoading(false); return; }
    // Standard learners: the published course grant decides which videos show
    // (server RLS), not each video's own audience label, so the course's items
    // are read by id. Every other role keeps the audience query unchanged.
    const byCourseGrant = readsVideosByCourseGrant(profile.role);
    const [itemResult, audienceVideoResult, enrollmentResult] = await Promise.all([
      supabase.from('walkthrough_course_items').select('*').eq('course_id', courseResult.data.id).eq('course_version', courseResult.data.version).order('position'),
      byCourseGrant ? null : supabase.from('walkthrough_videos').select('*').in('audience', visibleAudiences).eq('status', 'published'),
      supabase.from('walkthrough_enrollments').select('id').eq('user_id', user.id).eq('course_id', courseResult.data.id).eq('course_version', courseResult.data.version).maybeSingle(),
    ]);
    const itemIds = courseVideoIds((itemResult.data ?? []) as unknown as Item[]);
    const videoResult = audienceVideoResult
      ?? (itemResult.error || itemIds.length === 0 ? { data: [] as Video[], error: null } : await supabase.from('walkthrough_videos').select('*').in('id', itemIds).eq('status', 'published'));
    if (itemResult.error || videoResult.error || enrollmentResult.error) { setError(itemResult.error?.message || videoResult.error?.message || enrollmentResult.error?.message || 'Learning content could not be loaded.'); setLoading(false); return; }
    const itemRows = itemResult.data ?? [];
    const videoRows = videoResult.data ?? [];
    setCourse(courseResult.data); setItems(itemRows); setVideos(videoRows);
    if (enrollmentResult.data) {
      const progressResult = await supabase.from('walkthrough_progress').select('*').eq('enrollment_id', enrollmentResult.data.id);
      if (progressResult.error) setError(progressResult.error.message); else setProgress(progressResult.data ?? []);
    } else setProgress([]);
    setLoading(false);
  };

  useEffect(() => { void load(); }, [user?.id, profile?.role]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void loadPractice(); }, [user?.id, practiceRole]); // eslint-disable-line react-hooks/exhaustive-deps

  const startPractice = async (roomId: number, assignmentId: string) => {
    if (!user || !practiceRole) throw new Error('Not signed in.');
    // ONE server call per role decides replay / resume / gate / create
    // atomically, so a stale Start in a second tab opens the same attempt
    // (resumed:true) and a locked gate refuses without writing anything.
    try {
      const started = await startPracticeAttempt(supabase, { role: practiceRole, userId: user.id, schoolId: profile?.school_id ?? null, roomId, assignmentId });
      return started.assignmentId;
    } catch (startError) {
      if (startError instanceof PracticeLockedError) {
        // Show Locked right away; the card's onFailure re-reads the server card and coverage.
        setPractice((card) => (card && card.state.kind !== 'unavailable' ? { ...card, state: { kind: 'locked', roomId, roomNumber: card.state.roomNumber, covered: playbackRef.current?.covered ?? null, total: playbackRef.current?.total ?? null } } : card));
      }
      throw startError;
    }
  };
  // ONE shared practice card for the library (not per video). Test users open
  // /assignment/:id exactly as before; standard learners open the owned /practice/:id route.
  const practiceCard = (evidence: PlaybackProgress | null) => practiceRole ? <LibraryPracticeCard card={practice} loadError={practiceLoadError} onRetryLoad={() => void loadPractice()} onStart={startPractice} onOpen={(id) => navigate(practiceAttemptPath(practiceRole, id))} onFailure={() => void loadPractice()} onStarted={() => announcePracticeStarted()} progress={evidence} displayTitle={displayWalkthroughTitle} /> : null;

  const orderedVideos = useMemo(() => items.map((item) => videos.find((video) => video.id === item.video_id && video.version === item.video_version)).filter(Boolean) as Video[], [items, videos]);
  const requiredItems = useMemo(() => items.filter((item) => item.required), [items]);
  const requiredVideoIds = useMemo(() => new Set(requiredItems.map((item) => `${item.video_id}:${item.video_version}`)), [requiredItems]);
  const video = orderedVideos[current] ?? null;
  // A published item may have media without a transcript, or neither. The practice
  // gate still depends on server-verified playback, never on this fallback.
  const transcript = typeof video?.transcript === 'string' ? video.transcript.trim() : '';
  // Real playback evidence for the practice gate (never the acknowledgment).
  usePlaybackEvidence(videoElement, video ? { id: video.id, version: video.version } : null, reporter, { onFlushed: () => void afterPlaybackFlush() });
  const completed = (entry: Video) => progress.some((row) => row.video_id === entry.id && row.video_version === entry.version && Boolean(row.completed_at));
  const completedCount = orderedVideos.filter((entry) => requiredVideoIds.has(`${entry.id}:${entry.version}`) && completed(entry)).length;
  const courseComplete = requiredItems.length > 0 && completedCount === requiredItems.length;

  useEffect(() => {
    let cancelled = false;
    setUrl(null); setCaptionUrl(null); setPlaybackReady(false); setMediaError('');
    if (!video) return undefined;
    void (async () => {
      const [media, captions] = await Promise.all([
        video.video_path ? supabase.storage.from('walkthrough_videos').createSignedUrl(video.video_path, 3600) : Promise.resolve({ data: null, error: null }),
        video.captions_path ? supabase.storage.from('walkthrough_videos').createSignedUrl(video.captions_path, 3600) : Promise.resolve({ data: null, error: null }),
      ]);
      if (!cancelled) {
        setUrl(media.data?.signedUrl ?? null);
        setCaptionUrl(captions.data?.signedUrl ?? null);
        if (media.error || (video.video_path && !media.data?.signedUrl)) setMediaError('This video is not ready for playback yet. Please retry or ask an administrator to repair the published media asset.');
        else if (!video.video_path && !transcript) setMediaError('This video has no playable media or transcript yet. It cannot be marked complete.');
        else if (!video.video_path && transcript) setPlaybackReady(true);
      }
    })();
    return () => { cancelled = true; };
  }, [video, transcript]);

  const acknowledge = async () => {
    if (!user || !course || !video || saving || completed(video) || (!playbackReady && !transcript)) return;
    setSaving(true); setError('');
    const enrollment = await supabase.from('walkthrough_enrollments').upsert({ user_id: user.id, course_id: course.id, course_version: course.version, last_video_id: video.id, last_position_seconds: video.duration_seconds ?? 0 }, { onConflict: 'user_id,course_id,course_version' }).select().single();
    if (enrollment.error || !enrollment.data) { setError(enrollment.error?.message ?? 'Could not save course progress.'); setSaving(false); return; }
    const saved = await supabase.from('walkthrough_progress').upsert({ enrollment_id: enrollment.data.id, user_id: user.id, video_id: video.id, video_version: video.version, position_seconds: video.duration_seconds ?? 0, watched_intervals: [{ start: 0, end: video.duration_seconds ?? 0 }], completion_method: 'acknowledgment', completed_at: new Date().toISOString(), last_activity_at: new Date().toISOString() }, { onConflict: 'enrollment_id,video_id,video_version' }).select().single();
    if (saved.error) { setError(saved.error.message); setSaving(false); return; }
    const nextProgress = [...progress.filter((row) => !(row.video_id === video.id && row.video_version === video.version)), saved.data];
    setProgress(nextProgress);
    const completedRequired = orderedVideos.filter((entry) => requiredVideoIds.has(`${entry.id}:${entry.version}`) && nextProgress.some((row) => row.video_id === entry.id && row.video_version === entry.version && row.completed_at)).length;
    if (completedRequired >= requiredItems.length) await supabase.from('walkthrough_enrollments').update({ completed_at: new Date().toISOString(), last_video_id: video.id, last_position_seconds: video.duration_seconds ?? 0 }).eq('id', enrollment.data.id);
    setSaving(false);
    if (current < orderedVideos.length - 1) setCurrent((value) => value + 1);
  };

  const handleVideoError = () => {
    setPlaybackReady(false);
    setMediaError('Playback failed for this published video. Retry the page; if it persists, the media asset must be repaired before completion can be recorded.');
  };

  if (loading) return <><Navbar /><div className="flex min-h-[70vh] items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-blue-600" /></div></>;
  if (error) return <><Navbar /><main className="mx-auto max-w-2xl p-6"><div className="rounded-lg border border-red-200 bg-red-50 p-5"><h1 className="font-semibold text-red-900">Learning Library could not load</h1><p className="mt-2 text-sm text-red-800">{error}</p><button type="button" onClick={() => void load()} className="mt-4 inline-flex items-center rounded-md bg-red-700 px-3 py-2 text-sm font-medium text-white"><RefreshCw className="mr-2 h-4 w-4" />Retry</button></div></main></>;
  if (!course || orderedVideos.length === 0) return <><Navbar /><main className="mx-auto max-w-3xl space-y-6 p-6"><div className="rounded-lg border border-dashed bg-white p-10 text-center"><Film className="mx-auto h-10 w-10 text-blue-600" /><h1 className="mt-4 text-xl font-semibold">Learning Library</h1><p className="mt-2 text-sm text-slate-600">No learning course is published for this role yet. Your assigned cases remain available.</p><Link to="/dashboard" className="mt-5 inline-block text-sm font-semibold text-blue-700 underline">Continue to dashboard</Link></div>{practiceCard(playback)}</main></>;
  const currentItem = items.find((item) => item.video_id === video?.id && item.video_version === video?.version);
  const isRequired = Boolean(currentItem?.required);
  const progressTotal = requiredItems.length;
  const byVersion = new Map(playback?.videos.map(row => [`${row.videoId}:${row.videoVersion}`, row]));
  const lessons = orderedVideos.map(entry => {
    const key = `${entry.id}:${entry.version}`;
    return { entry, key, required: requiredVideoIds.has(key), watched: byVersion.get(key)?.watchedToEnd };
  });
  // The course and playback lists are separate reads. Do not advertise a stale total
  // while a video is being replaced or a version is absent from this learner's list.
  const watchedCount = lessons.filter(lesson => lesson.watched).length;
  const verified = playback && playback.total > 0 && playback.total === lessons.length
    && playback.total === items.length && playback.total === playback.videos.length
    && byVersion.size === playback.total && lessons.every(lesson => lesson.watched !== undefined)
    && watchedCount === playback.covered;
  return <>
    <Navbar />
    <main className="min-h-[calc(100vh-4rem)] bg-slate-50 p-4 sm:p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        <header>
          <p className="text-sm font-semibold uppercase tracking-wide text-blue-700">
            {isTestUser(profile) ? 'Test Room Library' : 'Student Learning Library'}
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">{course.title}</h1>
          {course.description && <p className="mt-1 text-sm text-slate-600">{course.description}</p>}
        </header>
        <div className="flex flex-wrap items-start gap-x-8 gap-y-4 rounded-xl border border-slate-200 bg-white p-4 text-sm">
          {verified ? <section className="min-w-0 flex-1 basis-72" aria-label="Practice progress">
            <p className="font-semibold text-slate-900" aria-live="polite">
              {watchedCount} of {lessons.length} videos watched for practice
            </p>
            <div role="progressbar" aria-label="Videos watched for practice" aria-valuemin={0}
              aria-valuemax={lessons.length} aria-valuenow={watchedCount}
              className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200">
              <div className="h-full rounded-full bg-emerald-600 transition-all"
                style={{ width: `${watchedCount / lessons.length * 100}%` }} />
            </div>
            <p className="mt-2 text-slate-600">
              {watchedCount === lessons.length ? 'All videos watched. See the practice case below.'
                : 'Watch each video to the end, including any optional course lessons.'}
            </p>
          </section> : practiceRole && (playback || playbackUnavailable) ? <div className="flex-1 basis-64">
            <p role="status">Video progress needs a refresh.</p>
            <button type="button" onClick={() => { if (playback) { setCurrent(0); void load(); } void loadPractice(); }} className="mt-2 font-semibold text-blue-700 underline">
              Refresh video progress
            </button>
          </div> : null}
          <section className="min-w-0 flex-1 basis-64" aria-label="Course acknowledgments">
            <p className="font-semibold text-slate-900">{completedCount} of {progressTotal} required videos acknowledged</p>
            <p className="mt-1 text-slate-600">Acknowledging a lesson records your course progress. Only playback counts toward practice.</p>
            {course.is_mandatory === false && <p className="mt-1 text-slate-600">This is an optional preview. It does not lock assigned cases.</p>}
            {courseComplete && <Link to="/dashboard" className="mt-2 inline-block font-semibold text-blue-700 underline">Open dashboard</Link>}
          </section>
        </div>
        <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
          <ol className="space-y-2" aria-label="Course videos">
            {lessons.map(({ entry, key, required, watched }, index) => (
              <li key={key}>
                <button type="button" onClick={() => setCurrent(index)} aria-current={current === index ? 'step' : undefined}
                  className={`flex w-full items-start gap-3 rounded-lg border p-3 text-left text-sm ${current === index
                    ? 'border-blue-400 bg-blue-50 text-blue-900' : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300'}`}>
                  <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold">
                    {watched ? <CheckCircle2 className="h-5 w-5 text-emerald-700" /> : index + 1}
                  </span>
                  <span className="flex min-w-0 grow flex-col">
                    <span className="block flex-1 break-words font-medium">{displayWalkthroughTitle(entry.title)}</span>
                    <span className="mt-1 flex flex-wrap gap-x-2 gap-y-1 text-xs text-slate-600">
                      {watched !== undefined && <span className={watched ? 'font-semibold text-emerald-700' : 'font-medium text-amber-800'}>
                        {watched ? 'Watched' : 'Watch for practice'}
                      </span>}
                      {!required && <span>Optional for course</span>}
                      {completed(entry) ? <span>Acknowledged</span> : required ? <span>Required for course</span> : null}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ol>
          <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm"><div className="flex items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-wide text-blue-700">Video {current + 1} of {orderedVideos.length}{isRequired ? ' • Required' : ' • Optional for course'}</p><h2 className="mt-1 text-xl font-semibold text-slate-900">{displayWalkthroughTitle(video.title)}</h2><p className="mt-2 text-sm text-slate-600">{video.learning_objective || video.description || 'Review this workflow before beginning a case.'}</p></div><Film className="h-8 w-8 text-blue-600" aria-hidden="true" /></div>{url ? <video ref={setVideoElement} className="mt-5 w-full rounded-lg bg-black" controls playsInline src={url} aria-label={displayWalkthroughTitle(video.title)} onCanPlay={() => setPlaybackReady(true)} onError={handleVideoError}>{captionUrl && <track kind="captions" src={captionUrl} />}</video> : <div className="mt-5 rounded-lg bg-slate-100 p-10 text-center text-sm text-slate-600">{mediaError || 'Video playback is loading…'}</div>}{mediaError && url && <p role="alert" className="mt-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-800">{mediaError}</p>}<div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 p-4"><h3 className="font-medium text-slate-900">Transcript / captions</h3><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">{transcript || 'Transcript not available for this video.'}</p></div><p className="mt-4 text-xs text-slate-500">You can acknowledge a lesson once the video loads or a transcript is available. Only video playback counts toward practice access.</p><div className="mt-5 flex flex-wrap justify-between gap-3"><button type="button" disabled={current === 0} onClick={() => setCurrent((value) => value - 1)} className="inline-flex items-center rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-40"><ChevronLeft className="mr-1 h-4 w-4" />Previous</button><button type="button" disabled={saving || completed(video) || (!playbackReady && !transcript)} onClick={() => void acknowledge()} className="inline-flex items-center rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{saving ? 'Saving…' : completed(video) ? 'Acknowledged' : (!playbackReady && !transcript) ? 'Playback unavailable' : 'Acknowledge lesson'}<CheckCircle2 className="ml-2 h-4 w-4" /></button><button type="button" disabled={current >= orderedVideos.length - 1} onClick={() => setCurrent((value) => value + 1)} className="inline-flex items-center rounded-md border px-3 py-2 text-sm font-medium disabled:opacity-40">Next<ChevronRight className="ml-1 h-4 w-4" /></button></div></section>
        </div>
        {practiceCard(verified || !playback?.videos.length ? playback : null)}
      </div>
    </main>
  </>;
}
