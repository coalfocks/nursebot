import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Clock, Loader2 } from 'lucide-react';
import type { useLearnerRooms } from '../hooks/useLearnerRooms';
import { isAssignmentWindowOpen } from '../lib/assignmentWindow';

const descriptions: Record<string, string> = {
  assigned: 'Assigned', in_progress: 'In progress', bedside: 'At bedside', completed: 'Completed',
};

const dateLabel = (timestamp: string) => new Date(timestamp).toLocaleString(undefined, {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

export function LearnerRooms({ rows, retry, completed = false }: ReturnType<typeof useLearnerRooms> & { completed?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // Re-enable the next scheduled card without making the learner reload.
    const current = Date.now();
    const next = rows?.reduce((first, row) => {
      const start = Date.parse(row.window_start ?? '');
      return row.status !== 'completed' && start > now ? Math.min(start, first) : first;
    }, Infinity);
    if (!next || !Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2147483647, Math.max(0, next - current)));
    return () => window.clearTimeout(timer);
  }, [rows, now]);
  if (rows === undefined) return <p role="status" className="flex items-center gap-2 py-6 text-slate-600">
    <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />Loading cases…
  </p>;
  if (rows === null) return <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-4 text-red-900">
    Could not load your cases. <button type="button" onClick={retry} className="font-semibold underline">Retry</button>
  </div>;
  const visible = rows.filter(row => (row.status === 'completed') === completed);
  if (!visible.length) return <p className="rounded-lg border bg-white p-6 text-slate-600">
    {completed ? 'No completed cases yet.' : 'No active cases right now.'}
  </p>;
  return <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
    {visible.map(row => {
      const open = completed || isAssignmentWindowOpen(row, new Date(now));
      const number = row.saved_number?.trim() || row.room?.room_number;
      const title = number ? 'Room ' + number : 'Assigned case';
      const action = completed ? 'View details' : row.status === 'assigned' ? 'Open case' : 'Resume case';
      const timestamp = open ? row.window_end : row.window_start;
      const badge = open ? descriptions[row.status ?? ''] : 'Scheduled';
      return <li key={row.id} className="relative flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white p-5 shadow-sm focus-within:ring-2 focus-within:ring-blue-600">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="break-words text-lg font-semibold text-slate-900">{title}</h3>
          <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">{badge}</span>
        </div>
        {!completed && timestamp && (
          <p className="mt-3 flex items-start gap-1.5 text-sm text-slate-600">
            <Clock aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0" />
            {open ? 'Due ' : 'Opens '}{dateLabel(timestamp)}
          </p>
        )}
        {open && <Link to={'/assignment/' + row.id} aria-label={title + ' ' + action}
          className="mt-auto inline-flex items-center gap-2 pt-5 text-sm font-semibold text-blue-700 after:absolute after:inset-0 hover:underline focus:outline-none">
          {action}<ArrowRight aria-hidden="true" className="h-4 w-4" />
        </Link>}
      </li>;
    })}
  </ul>;
}
