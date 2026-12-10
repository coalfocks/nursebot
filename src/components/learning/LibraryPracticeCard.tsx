import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ClipboardList, Loader2, Lock, Play, RefreshCw, RotateCcw } from 'lucide-react';
import { PracticeCaseError, type PracticeCard } from '../../lib/practiceCases';
import type { PlaybackProgress } from '../../lib/playbackEvidence';

export const PRACTICE_CARD_TITLE = 'Beginner practice case';
export const PRACTICE_CARD_UNAVAILABLE_MESSAGE = 'The beginner practice case is not available yet. Check back soon. Your assigned cases are not affected.';

type Props = {
  /** null while the card is loading. */
  card: PracticeCard | null;
  loadError?: string;
  onRetryLoad?: () => void;
  /** Called with a stable attempt id for this click (reused on retry). */
  onStart: (roomId: number, assignmentId: string) => Promise<string>;
  onOpen: (assignmentId: string) => void;
  onFailure?: () => void;
  /** Called after a NEW attempt was started (so other tabs can switch to Resume). */
  onStarted?: (assignmentId: string) => void;
  /** Fresh per-video playback coverage for the locked state (null = unknown). */
  progress?: PlaybackProgress | null;
  displayTitle?: (title: string) => string;
  newId?: () => string;
};

const lockedCopy = (total: number | null, includesOptional: boolean) =>
  `Watch all ${total ?? ''}${total ? ' ' : ''}videos to the end${includesOptional ? ', including the optional lesson,' : ''} to unlock this practice case.`;

/** The single shared Learning Library practice card (not tied to any video). */
export default function LibraryPracticeCard({ card, loadError, onRetryLoad, onStart, onOpen, onFailure, onStarted, progress = null, displayTitle = (title) => title, newId = () => crypto.randomUUID() }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingId = useRef<string | null>(null);
  const state = card?.state ?? null;
  const roomNumber = state && state.kind !== 'unavailable' ? state.roomNumber : null;
  const kind = state?.kind ?? null;
  // A refusal shown under Start must not linger once the card changes state (e.g. Locked -> Start).
  useEffect(() => { setError(''); }, [kind]);

  const run = async () => {
    if (busy || !state || state.kind === 'unavailable' || state.kind === 'locked') return;
    setBusy(true); setError('');
    try {
      if (state.kind === 'resume') { onOpen(state.attemptId); return; }
      pendingId.current = pendingId.current ?? newId();
      const id = await onStart(state.roomId, pendingId.current);
      pendingId.current = null;
      onStarted?.(id);
      onOpen(id);
    } catch (err) {
      setError(err instanceof PracticeCaseError ? err.message : 'The practice case could not be opened.');
      onFailure?.();
    } finally {
      setBusy(false);
    }
  };

  let body;
  if (loadError) {
    body = <p role="alert" className="mt-3 text-sm text-red-700">{loadError} {onRetryLoad && <button type="button" onClick={onRetryLoad} className="font-semibold underline">Retry</button>}</p>;
  } else if (!state) {
    body = <p className="mt-3 text-sm text-slate-500" role="status"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" aria-hidden="true" />Checking practice case…</p>;
  } else if (state.kind === 'unavailable') {
    body = <p className="mt-3 rounded-md border border-dashed border-slate-300 bg-slate-50 p-3 text-sm text-slate-600" role="note">{PRACTICE_CARD_UNAVAILABLE_MESSAGE}</p>;
  } else if (state.kind === 'locked') {
    const fresh = progress && progress.total > 0 ? progress : null;
    const total = fresh?.total ?? state.total;
    const covered = fresh?.covered ?? state.covered;
    const list = fresh?.videos ?? [];
    const includesOptional = list.some((video) => !video.required);
    body = <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950" role="note" data-testid="practice-locked">
      <p className="font-semibold"><Lock className="mr-1 inline h-4 w-4" aria-hidden="true" />{lockedCopy(total, includesOptional)}</p>
      {total ? <p className="mt-1" data-testid="practice-locked-count">{covered ?? 0} of {total} watched to the end</p> : null}
      {list.length > 0 && <ul className="mt-2 space-y-1" aria-label="Learning Library videos">{list.map((video) => <li key={`${video.videoId}-${video.videoVersion}`} className="flex flex-wrap items-center justify-between gap-2" data-watched={video.watchedToEnd ? 'true' : 'false'}>
        <span>{video.title ? displayTitle(video.title) : 'Untitled video'}{video.required ? '' : ' (optional)'}</span>
        {video.watchedToEnd
          ? <span className="inline-flex items-center text-xs font-semibold text-emerald-700"><CheckCircle2 className="mr-1 h-3 w-3" aria-hidden="true" />Watched to the end</span>
          : <span className="text-xs font-semibold text-amber-800">Watch to the end</span>}
      </li>)}</ul>}
      <p className="mt-2 text-xs text-amber-900">A video counts once you have played it through to the end. Skipping ahead or marking a video complete does not unlock practice.</p>
    </div>;
  } else {
    const resume = state.kind === 'resume';
    body = <div className="mt-4 flex flex-col items-start gap-2">
      <button
        type="button"
        onClick={() => void run()}
        disabled={busy}
        aria-busy={busy}
        className="inline-flex min-h-[44px] items-center rounded-md bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-0"
      >
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : resume ? <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
        {busy ? 'Opening…' : resume ? 'Resume practice' : 'Start practice'}
      </button>
      {state.kind === 'start' && state.completedAttempts > 0 && <p className="text-xs text-slate-500">Starts a new attempt. Your completed attempts and feedback are kept.</p>}
      {error && <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-700">{error}
        <button type="button" onClick={() => void run()} className="inline-flex items-center font-semibold underline"><RefreshCw className="mr-1 h-3 w-3" aria-hidden="true" />Retry</button>
      </p>}
    </div>;
  }

  const earlier = card?.earlierAttempts ?? [];
  return <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="library-practice-heading" data-testid="library-practice-card">
    <div className="flex items-start justify-between gap-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Practice{roomNumber ? ` • Room ${roomNumber}` : ''}</p>
        <h2 id="library-practice-heading" className="mt-1 text-lg font-semibold text-slate-900">{PRACTICE_CARD_TITLE}</h2>
        <p className="mt-1 text-sm text-slate-600">Put the videos into practice on a fictional beginner patient: review the chart, talk with the nurse and patient, place orders, and complete the case at your own pace. You receive formative feedback; practice attempts are kept separate from your assigned, graded cases.</p>
      </div>
      <ClipboardList className="h-8 w-8 shrink-0 text-emerald-600" aria-hidden="true" />
    </div>
    {body}
    {earlier.length > 0 && <div className="mt-4 border-t border-slate-100 pt-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Continue an earlier practice attempt</p>
      <ul className="mt-2 space-y-1">
        {earlier.map((attempt) => <li key={attempt.assignmentId}>
          <button type="button" onClick={() => onOpen(attempt.assignmentId)} className="inline-flex items-center text-sm font-semibold text-blue-700 underline">
            <RotateCcw className="mr-1 h-3 w-3" aria-hidden="true" />Resume Room {attempt.roomNumber ?? attempt.roomId} practice
          </button>
        </li>)}
      </ul>
    </div>}
  </section>;
}
