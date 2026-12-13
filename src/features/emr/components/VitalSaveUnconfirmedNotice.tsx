import { Button } from './ui/Button';
import { UNCONFIRMED_SAVE_MESSAGE } from '../lib/vitalSaveConfirmation';

export interface UnconfirmedSaveState {
  reason: string;
  /** The last recheck found no row for this write's request key: an explicit retry (same key) is allowed. */
  notRecorded: boolean;
  /** Recheck or retry in flight. */
  busy: boolean;
}

/**
 * Persistent warning shown by every vitals editor when a save could not be confirmed by a fresh read. The draft and the
 * editor stay open. Recheck only re-reads; Retry appears only after a recheck found nothing recorded and resends with
 * the same request key (the server returns the first row instead of inserting again).
 */
export function VitalSaveUnconfirmedNotice({
  state,
  onRecheck,
  onRetry,
}: {
  state: UnconfirmedSaveState;
  onRecheck: () => void;
  onRetry: () => void;
}) {
  return (
    <div role="alert" data-testid="vital-save-unconfirmed" className="rounded border border-amber-400 bg-amber-50 p-2 text-sm text-amber-900">
      <p className="font-medium">{UNCONFIRMED_SAVE_MESSAGE}</p>
      <p className="text-xs" data-testid="vital-save-unconfirmed-reason">
        {state.notRecorded
          ? 'A fresh read of this chart does not contain this save. You can retry it; the retry is matched to this attempt, so it cannot be recorded twice.'
          : `${state.reason} Your entry is kept. Recheck reads the chart again without saving again.`}
      </p>
      <div className="mt-2 flex gap-2">
        <Button size="sm" variant="outline" onClick={onRecheck} disabled={state.busy} data-testid="vital-save-recheck">
          {state.busy ? 'Checking…' : 'Recheck'}
        </Button>
        {state.notRecorded && (
          <Button size="sm" onClick={onRetry} disabled={state.busy} data-testid="vital-save-retry">
            Retry save
          </Button>
        )}
      </div>
    </div>
  );
}
