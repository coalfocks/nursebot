import type { ReactNode } from 'react';
import { Lock } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { canEditCaseContent } from '../../lib/roles';
import { CaseReadOnlyNotice } from './CaseReadOnlyNotice';

/**
 * Read-only view shown instead of a teaching-content authoring screen (Case Builder, ...) to anyone who is not
 * a Super Admin, including school admins of the school that owns the case. Viewing and assigning stay available
 * from Rooms / EMR / Assignments.
 */
export function CaseAuthoringBlocked({ surface }: { surface: string }) {
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6" data-testid="case-authoring-blocked">
      <h1 className="flex items-center gap-2 text-xl font-semibold text-slate-800">
        <Lock className="h-5 w-5 text-slate-500" aria-hidden="true" />
        {surface} is read-only for your role
      </h1>
      <CaseReadOnlyNotice />
    </main>
  );
}

/**
 * Route/element guard for teaching-content authoring. Uses the same role helper as Rooms
 * (canEditCaseContent), so direct links, deep links and in-app navigation are all covered.
 * Server-side counterpart: supabase/migrations/20261215020000_teaching_content_super_admin_only_writes.sql (NOT APPLIED).
 */
export function CaseAuthoringRoute({ surface, children }: { surface: string; children: ReactNode }) {
  const { profile } = useAuthStore();
  if (!canEditCaseContent(profile)) return <CaseAuthoringBlocked surface={surface} />;
  return <>{children}</>;
}
