import { useEffect, useRef, useState } from 'react';
import { openingNotesScopeKey, type AttemptOpeningNotes } from '../lib/openingNotes';
import { openingNotesApi } from '../lib/openingNotesApi';
import { OpeningNotesView } from './OpeningNotesView';

type LoadState = { key: string; status: 'loading' } | { key: string; status: 'error' } | { key: string; status: 'ready'; data: AttemptOpeningNotes };

/**
 * The opening notes frozen into one attempt at Case Start. Read-only for everyone. Learners only ever receive their own
 * attempt's copy (server-enforced); a response for any other chart (patient / room / attempt / account) is discarded.
 */
export function OpeningNotesAttemptPanel({
  accountId,
  patientId,
  roomId,
  assignmentId,
  title,
}: {
  accountId: string | null;
  patientId: string;
  roomId: number | null;
  assignmentId: string;
  title?: string;
}) {
  const key = openingNotesScopeKey({ accountId, patientId, roomId, assignmentId });
  const keyRef = useRef(key);
  keyRef.current = key; // updated during render so a response arriving before effects run is already stale
  const [state, setState] = useState<LoadState | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const requestKey = key;
    setState({ key: requestKey, status: 'loading' });
    void openingNotesApi
      .forAttempt(assignmentId, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted || keyRef.current !== requestKey) return; // late read for another chart
        setState({ key: requestKey, status: 'ready', data });
      })
      .catch(() => {
        if (controller.signal.aborted || keyRef.current !== requestKey) return;
        setState({ key: requestKey, status: 'error' });
      });
    return () => controller.abort();
  }, [key, assignmentId]);

  const current = state?.key === key ? state : null;
  if (!current || current.status === 'loading') {
    return <p className="text-sm text-muted-foreground" data-testid="opening-notes-loading">Loading opening notes…</p>;
  }
  if (current.status === 'error') {
    return (
      <p role="alert" data-testid="opening-notes-error" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
        Opening notes could not be loaded.
      </p>
    );
  }
  return (
    <OpeningNotesView
      entries={current.data.entries}
      title={title ?? 'Opening notes'}
      subtitle={current.data.frozen ? 'Read-only. These notes were fixed when this case started.' : undefined}
    />
  );
}
