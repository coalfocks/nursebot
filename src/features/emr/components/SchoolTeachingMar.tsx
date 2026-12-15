import { useEffect, useState } from 'react';
import { useAuthStore } from '../../../stores/authStore';
import type { Patient } from '../lib/types';
import { readTeachingMar, type TeachingMarHistory } from '../lib/teachingMar';

export function SchoolTeachingMar({ patient }: { patient: Patient }) {
  const { profile } = useAuthStore();
  const identity = JSON.stringify([profile?.id, profile?.role, profile?.school_id, patient.id, patient.roomId]);
  return <TeachingHistory key={identity} patient={patient} />;
}
function TeachingHistory({ patient }: { patient: Patient }) {
  const [history, setHistory] = useState<TeachingMarHistory | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setHistory(null); setError(false);
    if (!patient.roomId) return;
    const timeout = window.setTimeout(() => { if (current) { current = false; setError(true); } }, 15000);
    readTeachingMar(patient.id, patient.roomId).then(value => {
      if (current) { if (value.status === 'unavailable') setError(true); else setHistory(value); window.clearTimeout(timeout); }
    }).catch(() => { if (current) { setError(true); window.clearTimeout(timeout); } });
    return () => { current = false; window.clearTimeout(timeout); };
  }, [patient.id, patient.roomId, retry]);
  return <section aria-label="Teaching MAR" className="space-y-3">
    <h2 className="text-lg font-semibold">Teaching MAR — read-only</h2>
    {!patient.roomId ? <p>Select an exact room or stage to review its teaching history.</p>
      : error ? <div role="alert">Teaching MAR could not be confirmed. <button type="button" onClick={() => setRetry(n => n + 1)}>Retry teaching MAR</button></div>
      : !history ? <p role="status">Loading teaching MAR…</p>
      : <>
        <p>{history.source === 'saved-unpublished' ? 'Unpublished saved history — not a classroom baseline.'
          : history.source === 'published' ? 'Published classroom history' : history.source === 'manual' ? 'Accepted manual classroom history' : 'No teaching history source is available for this stage.'}</p>
        {history.status === 'empty' && <p>Confirmed empty teaching history.</p>}
        {history.status === 'ready' && <table className="w-full text-left"><thead><tr><th>Medication</th><th>Dose</th><th>Route</th><th>Status</th><th>Relative time</th></tr></thead><tbody>
          {history.events.map((event, i) => <tr key={i}><td>{event.medicationName}</td><td>{[event.dose, event.unit].filter(Boolean).join(' ')}</td><td>{event.route}</td><td>{event.status}</td><td>{event.relativeOffsetHours == null ? '—' : `${event.relativeOffsetHours} h prior`}</td></tr>)}
        </tbody></table>}
      </>}
  </section>;
}
