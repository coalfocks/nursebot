import { useId } from 'react';
import { useAuthStore } from '../../stores/authStore';
import { hasAdminAccess, isSchoolAdmin, isSuperAdmin, isTestUser } from '../../lib/roles';
import { schoolChoice } from '../../lib/schoolChoice';
import { useSchools } from '../../hooks/useSchools';

interface SchoolScopeSelectorProps {
  className?: string;
  label?: string;
}

export default function SchoolScopeSelector(props: SchoolScopeSelectorProps) {
  const directory = useSchools();
  return <SchoolScopeField {...props} directory={directory} />;
}

// Forms that validate a school must use the same directory snapshot as the picker.
export function SchoolScopeField({
  className = '', label = 'School', directory,
}: SchoolScopeSelectorProps & { directory: ReturnType<typeof useSchools> }) {
  const { profile, activeSchoolId, setActiveSchoolId } = useAuthStore();
  const { schools, loading, error, retry } = directory;
  const selectId = useId();
  const adminAccess = hasAdminAccess(profile);
  const isTest = isTestUser(profile);
  const currentSchoolId = (isSuperAdmin(profile) || isTest) ? activeSchoolId : profile?.school_id ?? null;

  if (!adminAccess && !isTest) {
    return null;
  }

  const selected = schools.find(school => school.id === currentSchoolId);
  const notice = error ? (
    <div role="alert" className="mt-1 text-sm text-red-800">
      Could not load schools.{' '}
      <button type="button" className="font-semibold underline" onClick={retry}>Retry schools</button>
    </div>
  ) : null;

  if (isSchoolAdmin(profile)) {
    return (
      <div className={`text-sm text-slate-600 ${className}`}>
        <span className="font-medium text-slate-900">{label}:</span>{' '}
        {loading ? 'Loading school…' : selected ? schoolChoice(selected, schools).label : 'School unavailable'}
        {notice}
      </div>
    );
  }

  // An unmatched value makes the browser show the first selectable option. Never
  // present an all-school selection while the current scope is unresolved.
  const unresolved = loading || Boolean(error);
  const missing = Boolean(currentSchoolId) && !selected;
  return (
    <div className={className}>
      <label htmlFor={selectId} className="block text-xs font-semibold uppercase tracking-wide text-slate-500">
        {label}
      </label>
      <select
        id={selectId}
        value={unresolved || missing ? '' : currentSchoolId ?? 'all'}
        onChange={(event) => setActiveSchoolId(event.target.value === 'all' ? null : event.target.value)}
        disabled={unresolved}
        className="mt-1 block w-full rounded-md border border-slate-200 bg-white px-3 py-2 text-sm shadow-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:cursor-not-allowed disabled:bg-slate-50"
      >
        {unresolved ? (
          <option value="">{loading ? 'Loading schools…' : 'Schools unavailable'}</option>
        ) : (
          <>
            {missing && <option value="" disabled>Selected school unavailable</option>}
            <option value="all">All schools</option>
            {schools.map(school => (
              <option key={school.id} value={school.id}>{schoolChoice(school, schools).label}</option>
            ))}
          </>
        )}
      </select>
      {notice}
    </div>
  );
}
