import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { CASE_READ_ONLY_MESSAGE } from '../../lib/roles';

export function CaseReadOnlyNotice({ className = '' }: { className?: string }) {
  return (
    <div
      role="note"
      data-testid="case-read-only-notice"
      className={`flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700 ${className}`}
    >
      <Lock className="mt-0.5 h-4 w-4 flex-none text-slate-500" aria-hidden="true" />
      <p>
        {CASE_READ_ONLY_MESSAGE}{' '}
        <Link to="/admin/assignments" className="font-medium text-blue-700 underline">
          Go to Assignments
        </Link>
      </p>
    </div>
  );
}

export function ReadOnlyBadge({ shared }: { shared: boolean }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-700"
      title={shared ? 'Shared case: view and assign only' : 'Only a Super Admin can change this case'}
    >
      <Lock className="h-3 w-3" aria-hidden="true" />
      {shared ? 'Shared · Read-only' : 'Read-only'}
    </span>
  );
}
