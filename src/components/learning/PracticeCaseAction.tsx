import { useRef, useState } from 'react';
import { Loader2, Play, RefreshCw, RotateCcw } from 'lucide-react';
import { PracticeCaseError, type PracticeCaseState } from '../../lib/practiceCases';

export const PRACTICE_UNAVAILABLE_MESSAGE = 'No practice case is configured for this video yet';

type Props = {
  videoTitle: string;
  state: PracticeCaseState | null;
  /** Called with a stable attempt id for this click (reused on retry). */
  onStart: (roomId: number, assignmentId: string) => Promise<string>;
  onOpen: (assignmentId: string) => void;
  onFailure?: () => void;
  newId?: () => string;
};

export default function PracticeCaseAction({ videoTitle, state, onStart, onOpen, onFailure, newId = () => crypto.randomUUID() }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pendingId = useRef<string | null>(null);

  if (!state) {
    return <p className="text-xs text-slate-500" role="status"><Loader2 className="mr-1 inline h-3 w-3 animate-spin" aria-hidden="true" />Checking practice case…</p>;
  }
  if (state.kind === 'unavailable') {
    return <p className="text-xs text-slate-500" role="note">{PRACTICE_UNAVAILABLE_MESSAGE}</p>;
  }

  const resume = state.kind === 'resume';
  const label = resume ? 'Resume practice' : 'Practice this case';

  const run = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (state.kind === 'resume') { onOpen(state.attemptId); return; }
      pendingId.current = pendingId.current ?? newId();
      const id = await onStart(state.roomId, pendingId.current);
      pendingId.current = null;
      onOpen(id);
    } catch (err) {
      setError(err instanceof PracticeCaseError ? err.message : 'The practice case could not be opened.');
      onFailure?.();
    } finally {
      setBusy(false);
    }
  };

  return <div className="flex flex-col items-start gap-1">
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      aria-busy={busy}
      aria-label={`${label}: ${videoTitle}`}
      className="inline-flex min-h-[44px] items-center rounded-md bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-0"
    >
      {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : resume ? <RotateCcw className="mr-2 h-4 w-4" aria-hidden="true" /> : <Play className="mr-2 h-4 w-4" aria-hidden="true" />}
      {busy ? 'Opening…' : label}
    </button>
    {state.kind === 'start' && state.completedAttempts > 0 && <p className="text-xs text-slate-500">Starts a new attempt. Your completed attempts and feedback are kept.</p>}
    {error && <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-700">{error}
      <button type="button" onClick={() => void run()} className="inline-flex items-center font-semibold underline"><RefreshCw className="mr-1 h-3 w-3" aria-hidden="true" />Retry</button>
    </p>}
  </div>;
}
