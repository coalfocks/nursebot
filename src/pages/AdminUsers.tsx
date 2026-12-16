import { createSchoolViaAdminFunction, UNCONFIRMED_SCHOOL_MESSAGE } from '../lib/adminSchoolCreate';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, KeyRound, Loader2, Plus, Search, ShieldAlert, Trash2, UserX } from 'lucide-react';
import AdminLayout from '../components/admin/AdminLayout';
import { useAuthStore } from '../stores/authStore';
import { isSuperAdmin } from '../lib/roles';
import { supabase } from '../lib/supabase';
import { normalizeSchoolInput, slugifySchoolName } from '../../supabase/functions/_shared/school-input';

type School = { id: string; name: string; slug: string };
type ManagedUser = {
  auth: { id: string; email: string | null; emailConfirmedAt: string | null; lastSignInAt: string | null; createdAt: string; bannedUntil?: string | null } | null;
  profile: { id: string; email: string; full_name: string; role: string; school_id: string | null; created_at: string | null } | null;
};
type AuditEntry = { before_state?: School | null; after_state?: School | null; id: string; actor_user_id: string; target_user_id: string | null; email: string; action: string; school_id: string | null; role: string | null; created_at: string };

const DELETE_UNCONFIRMED = 'School deletion was unconfirmed. Refresh the directory and check the audit before trying again.';

class SchoolRefusal extends Error {}

const invoke = async (body?: Record<string, unknown>) => {
  const { data, error } = await supabase.functions.invoke('admin-user-management', { body: body ?? { action: 'list' } });
  if (error) {
    const response = (error as { context?: Response }).context;
    if (response) {
      const payload = await response.clone().json().catch(() => null) as { error?: string; code?: string } | null;
      if (payload?.error && response.status === 409 && ['SCHOOL_IN_USE', 'SCHOOL_CHANGED'].includes(payload.code ?? '')) {
        throw new SchoolRefusal(payload.error);
      }
      if (payload?.error) throw new Error(payload.error);
    }
    throw error;
  }
  if (data?.error && ['SCHOOL_IN_USE', 'SCHOOL_CHANGED'].includes(data.code)) throw new SchoolRefusal(data.error);
  if (data?.error) throw new Error(data.error);
  return data as { users: ManagedUser[]; schools: School[]; audit: AuditEntry[]; school?: School; deleted?: boolean; status?: string; school_id?: string };
};

export default function AdminUsers() {
  const { user, profile } = useAuthStore();
  if (!user?.id || user.id !== profile?.id || !isSuperAdmin(profile)) return <AdminLayout><div className="p-8"><ShieldAlert className="h-8 w-8 text-amber-600" /><h1 className="mt-3 text-xl font-semibold">Superadmin access required</h1></div></AdminLayout>;
  return <AdminDirectory key={user.id} actorId={user.id} />;
}

function AdminDirectory({ actorId }: { actorId: string }) {
  const { setActiveSchoolId } = useAuthStore();
  const latestRead = useRef(0);
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [schools, setSchools] = useState<School[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showInvite, setShowInvite] = useState(false);
  const [showCreateSchool, setShowCreateSchool] = useState(false);
  const [schoolSearch, setSchoolSearch] = useState('');
  const term = schoolSearch.trim().toLocaleLowerCase();
  const visibleSchools = schools.filter(({ name, slug }) =>
    !term || name.toLocaleLowerCase().includes(term) || ('/' + slug.toLowerCase()).includes(term)
  );
  const [schoolNameInput, setSchoolNameInput] = useState('');
  const [schoolToDelete, setSchoolToDelete] = useState<School | null>(null);
  const [schoolDeleteError, setSchoolDeleteError] = useState<string | null>(null);
  const [scopeTarget, setScopeTarget] = useState<ManagedUser['profile'] | null>(null);
  const [scopeForm, setScopeForm] = useState({ role: 'school_admin', school_id: '' });
  const [form, setForm] = useState({ email: '', full_name: '', role: 'school_admin', school_id: '' });

  const refresh = useCallback(async () => {
    const current = ++latestRead.current;
    setLoading(true);
    setError(null);
    try {
      const data = await invoke();
      if (current !== latestRead.current) return;
      setUsers(data.users);
      setSchools(data.schools);
      setAudit(data.audit);
    } catch (err) {
      if (current === latestRead.current) setError(err instanceof Error ? err.message : 'Unable to load admin users.');
    } finally {
      if (current === latestRead.current) setLoading(false);
    }
  }, []);
  const linkedAccounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { profile } of users) {
      const id = profile?.school_id;
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [users]);
  const schoolInput = normalizeSchoolInput(schoolNameInput);
  const [schoolCreateError, setSchoolCreateError] = useState<string | null>(null);
  useEffect(() => {
    void refresh();
    return () => { latestRead.current += 1; };
  }, [refresh]);

  const schoolMap = useMemo(() => new Map(schools.map((school) => [school.id, school.name])), [schools]);
  const schoolName = useCallback((id: string | null) => schoolMap.get(id ?? '') ?? (id ? 'Unknown school' : 'All schools'), [schoolMap]);
  const rows = useMemo(() => users.filter(({ auth, profile }) => {
    const term = search.trim().toLowerCase();
    return !term || [auth?.email, profile?.email, profile?.full_name, profile?.role, schoolName(profile?.school_id ?? null)].some((value) => value?.toLowerCase().includes(term));
  }), [users, search, schoolName]);

  const submitInvite = async () => {
    setSaving(true); setError(null); setNotice(null);
    try {
      await invoke({ action: 'invite', ...form });
      setNotice('Invitation sent. No password was created or displayed.'); setForm({ email: '', full_name: '', role: 'school_admin', school_id: '' }); setShowInvite(false); await refresh();
    } catch (err) { setError(err instanceof Error ? err.message : 'Invitation failed.'); }
    finally { setSaving(false); }
  };

  const submitCreateSchool = async (inviteAdmin: boolean) => {
    if (saving || !schoolInput.ok) return;
    setSaving(true); setError(null); setNotice(null); setSchoolCreateError(null);
    try {
      const result = await createSchoolViaAdminFunction((name, options) => supabase.functions.invoke(name, options), schoolNameInput);
      if (result.outcome === 'unconfirmed') {
        setShowCreateSchool(false);
        setError(result.message);
        return;
      }
      if (result.outcome === 'not_saved') {
        setSchoolCreateError(result.message);
        return;
      }
      const createdSchool = result.school;
      setSchools(current => [...current.filter(school => school.id !== createdSchool.id), createdSchool]
        .sort((first, second) => first.name.localeCompare(second.name)));
      await refresh();
      setForm({ email: '', full_name: '', role: 'school_admin', school_id: createdSchool.id });
      setSchoolSearch('');
      setSchoolNameInput('');
      setShowCreateSchool(false);
      setShowInvite(inviteAdmin);
      setNotice(inviteAdmin ? `${createdSchool.name} created. Add its school admin below.` : `${createdSchool.name} created.`);
    } catch {
      setShowCreateSchool(false);
      setError(UNCONFIRMED_SCHOOL_MESSAGE);
    }
    finally { setSaving(false); }
  };

  const submitDeleteSchool = async () => {
    if (!schoolToDelete || saving || schoolDeleteError) return;
    setSaving(true);
    setSchoolDeleteError(null);
    setNotice(null);

    try {
      const result = await invoke({
        action: 'delete_school', school_id: schoolToDelete.id,
        expected_name: schoolToDelete.name, expected_slug: schoolToDelete.slug,
      });
      if (result.school_id !== schoolToDelete.id ||
          !(result.deleted === true || (result.deleted === false && result.status === 'not_found'))) {
        throw new Error(DELETE_UNCONFIRMED);
      }
      const session = useAuthStore.getState();
      if (session.user?.id !== actorId || session.profile?.id !== actorId || !isSuperAdmin(session.profile)) return;
      if (session.activeSchoolId === schoolToDelete.id) setActiveSchoolId(null);
      setForm(current => current.school_id === schoolToDelete.id ? { ...current, school_id: '' } : current);
      setScopeForm(current => current.school_id === schoolToDelete.id ? { ...current, school_id: '' } : current);
      setSchools(current => current.filter(school => school.id !== schoolToDelete.id));
      setSchoolToDelete(null);
      setNotice(result.deleted ? `${schoolToDelete.name} deleted.` : `${schoolToDelete.name} was already removed.`);
      await refresh();
    } catch (err) {
      setSchoolDeleteError(err instanceof SchoolRefusal ? err.message : DELETE_UNCONFIRMED);
    } finally {
      setSaving(false);
    }
  };

  const updateUser = async (userId: string, action: 'disable' | 'enable') => {
    setSaving(true); setError(null); setNotice(null);
    try { await invoke({ action, user_id: userId }); setNotice(action === 'disable' ? 'Account disabled and sessions revoked.' : 'Account enabled.'); await refresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Account update failed.'); }
    finally { setSaving(false); }
  };

  const submitScope = async () => {
    if (!scopeTarget) return;
    setSaving(true); setError(null); setNotice(null);
    try { await invoke({ action: 'scope_update', user_id: scopeTarget.id, ...scopeForm }); setNotice('Role and institution scope updated.'); setScopeTarget(null); await refresh(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Scope update failed.'); }
    finally { setSaving(false); }
  };



  return <AdminLayout><div className="min-w-0 space-y-5 p-4 lg:p-6 [contain:inline-size]">
    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-semibold uppercase tracking-wide text-blue-600">Superadmin only</p><h1 className="mt-2 text-2xl font-semibold text-slate-900">Admin Users</h1><p className="mt-2 max-w-3xl text-sm text-slate-600">Manage schools and educator access. Invitations use a one-time activation link.</p></div><div className="flex flex-wrap gap-2"><button disabled={saving} onClick={() => { setSchoolCreateError(null); setSchoolNameInput(''); setShowCreateSchool(true); }} className="inline-flex items-center gap-2 rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700"><Plus className="h-4 w-4" />Create school</button><button onClick={() => setShowInvite(true)} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white"><Plus className="h-4 w-4" />Invite user</button></div></div>
      <div className="mt-5 flex items-center gap-3"><div className="relative min-w-0 max-w-xl flex-1"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><input aria-label="Search users" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search email, name, role, or school" className="w-full rounded-lg border border-slate-200 py-2 pl-9 pr-3 text-sm" /></div><button onClick={() => void refresh()} disabled={saving || loading} className="rounded-lg border border-slate-200 px-3 py-2 text-sm">Refresh</button></div>
      {error && <div role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div>}{notice && <div role="status" className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
    </section>

    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" aria-labelledby="schools-heading">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="schools-heading" className="font-semibold text-slate-900">Schools</h2>
          <p className="mt-1 max-w-xl text-sm text-slate-600">Only unused schools can be deleted. Linked accounts, rooms, charts and assessment history are protected.</p>
        </div>
        <input type="search" aria-label="Find a school" placeholder="Find a school by name or slug"
          value={schoolSearch} onChange={event => setSchoolSearch(event.target.value)}
          className="min-w-0 w-full max-w-xs rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      </div>
      {loading ? (
        <p className="text-sm text-slate-500">Loading schools…</p>
      ) : (
        <div className="grid gap-2 lg:grid-cols-2 xl:grid-cols-3">
          {visibleSchools.length === 0 && !error && <p className="text-sm text-slate-600">
            {schoolSearch.trim() ? 'No matching schools.' : 'No schools have been added.'}
          </p>}
          {visibleSchools.map(school => (
            <div key={school.id} className="flex items-start justify-between gap-2 rounded-lg border border-slate-200 px-3 py-2">
              <div className="min-w-0">
                <div className="break-words font-medium text-slate-900">{school.name}</div>
                <div className="break-words text-xs text-slate-500">/{school.slug}</div>
                {linkedAccounts.has(school.id) && (
                  <span className="mt-1 inline-block text-xs text-slate-600">
                    {linkedAccounts.get(school.id)} linked {linkedAccounts.get(school.id) === 1 ? 'account' : 'accounts'}
                  </span>
                )}
              </div>
              <button
                type="button"
                aria-label={`Delete ${school.name}`}
                title={linkedAccounts.has(school.id) ? 'Schools with linked accounts are protected' : 'Delete school'}
                disabled={saving || linkedAccounts.has(school.id)}
                onClick={() => {
                  setSchoolDeleteError(null);
                  setSchoolToDelete(school);
                }}
                className="inline-flex min-h-9 min-w-9 shrink-0 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent items-center justify-center rounded-md text-red-700 hover:bg-red-50 focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50"
              >
                <Trash2 aria-hidden="true" className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </section>

    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><div className="mb-4 flex items-center justify-between"><div><h2 className="font-semibold text-slate-900">Accounts</h2><p className="text-xs text-slate-500">Existing accounts, pending invitations, and disabled sessions are distinguished from one another.</p></div><span className="text-sm text-slate-500">{rows.length} shown</span></div>{loading ? <div className="p-10 text-center text-slate-600"><Loader2 className="mx-auto h-6 w-6 animate-spin" /><p className="mt-2">Loading authorized accounts…</p></div> : <div className="overflow-x-auto"><table className="w-full min-w-[900px] text-left text-sm"><thead><tr className="border-b text-xs uppercase text-slate-500"><th className="py-3">User</th><th>Role / school</th><th>Status</th><th>Created</th><th className="text-right">Actions</th></tr></thead><tbody>{rows.map(({ auth, profile }) => { const disabled = Boolean(auth?.bannedUntil); const active = Boolean(auth?.emailConfirmedAt); const pending = !active && !disabled; return <tr key={auth?.id ?? profile?.id} className="border-b last:border-0"><td className="py-3"><div className="font-medium text-slate-900">{profile?.full_name ?? 'No profile'}</div><div className="text-xs text-slate-500">{auth?.email ?? profile?.email ?? 'No email'}</div></td><td><div className="capitalize">{profile?.role?.replace('_', ' ') ?? 'Unscoped'}</div><div className="text-xs text-slate-500">{schoolName(profile?.school_id ?? null)}</div></td><td>{disabled ? <span className="text-red-700">Disabled</span> : pending ? <span className="text-amber-700">Invitation pending</span> : <span className="text-emerald-700">Active</span>}</td><td className="text-xs text-slate-500">{auth?.createdAt ? new Date(auth.createdAt).toLocaleString() : '—'}</td><td className="text-right">{auth?.id && profile?.role !== 'super_admin' && <button disabled={saving} onClick={() => void updateUser(auth.id, disabled ? 'enable' : 'disable')} className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-xs text-slate-700 disabled:opacity-50">{disabled ? <CheckCircle2 className="h-3 w-3" /> : <UserX className="h-3 w-3" />}{disabled ? 'Enable' : 'Disable'}</button>}</td></tr>; })}</tbody></table></div>}</section>

    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">Recent admin audit</h2><p className="mt-1 text-xs text-slate-500">Actor, time, action, and institution scope are retained for school and account-management actions.</p><div className="mt-4 space-y-2">{audit.slice(0, 10).map((entry) => <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-xs"><span><strong>{entry.action.replace('_', ' ')}</strong> · {entry.email}
          {entry.action === 'create_school' || entry.action === 'delete_school'
            ? <span className="ml-2 break-all font-mono">{(entry.before_state?.slug || entry.after_state?.slug) && '/' + (entry.before_state?.slug || entry.after_state?.slug)}</span>
            : <> · {entry.role ?? '—'} · {schoolName(entry.school_id)}</>}</span><span className="text-slate-500">{new Date(entry.created_at).toLocaleString()}</span></div>)}</div></section>

    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"><h2 className="font-semibold text-slate-900">Edit role and institution scope</h2><p className="mt-1 text-xs text-slate-500">Superadmins can move non-superadmin accounts after confirming the new tenant boundary.</p><div className="mt-4 grid gap-3 md:grid-cols-3"><select aria-label="Account to rescope" value={scopeTarget?.id ?? ''} onChange={(event) => { const selected = users.find((item) => item.profile?.id === event.target.value)?.profile ?? null; setScopeTarget(selected); setScopeForm({ role: selected?.role ?? 'school_admin', school_id: selected?.school_id ?? '' }); }} className="rounded-lg border border-slate-200 px-3 py-2 text-sm"><option value="">Select account</option>{users.filter((item) => item.profile && item.profile.role !== 'super_admin').map((item) => <option key={item.profile!.id} value={item.profile!.id}>{item.profile!.full_name} · {item.profile!.email}</option>)}</select><select aria-label="New role" value={scopeForm.role} onChange={(event) => setScopeForm({ ...scopeForm, role: event.target.value })} disabled={!scopeTarget} className="rounded-lg border border-slate-200 px-3 py-2 text-sm"><option value="school_admin">School admin / educator</option><option value="student">Student</option></select><div className="flex gap-2"><select aria-label="New institution" value={scopeForm.school_id} onChange={(event) => setScopeForm({ ...scopeForm, school_id: event.target.value })} disabled={!scopeTarget} className="min-w-0 flex-1 rounded-lg border border-slate-200 px-3 py-2 text-sm"><option value="">Select institution</option>{schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}</select><button disabled={saving || !scopeTarget || !scopeForm.school_id} onClick={() => void submitScope()} className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white disabled:opacity-50">Save</button></div></div></section>

    {showCreateSchool && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
        <div role="dialog" aria-modal="true" aria-labelledby="school-title" onKeyDown={event => { if (!saving && event.key === 'Escape') setShowCreateSchool(false); }} className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
          <h2 id="school-title" className="text-lg font-semibold">Create school</h2>
          <label className="mt-5 block text-sm font-medium">
            School name
            <input autoFocus disabled={saving} value={schoolNameInput} onChange={event => { setSchoolCreateError(null); setSchoolNameInput(event.target.value); }} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2" />
          </label>
          <p className="mt-2 break-all text-xs text-slate-500">URL slug <span className="font-mono">{slugifySchoolName(schoolNameInput) || '—'}</span></p>
          {schoolNameInput && !schoolInput.ok && <p className="mt-2 text-sm text-amber-800">{schoolInput.error}</p>}
          {schoolCreateError && <p role="alert" className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800">{schoolCreateError}</p>}
          <div className="mt-6 flex flex-wrap justify-end gap-2">
            <button type="button" disabled={saving} onClick={() => setShowCreateSchool(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm">
              Cancel
            </button>
            <button type="button" disabled={saving || !schoolInput.ok} onClick={() => void submitCreateSchool(true)} className="rounded-lg border border-blue-300 px-4 py-2 text-sm font-medium text-blue-800 disabled:opacity-50">
              Create and add admin
            </button>
            <button type="button" disabled={saving || !schoolInput.ok} onClick={() => void submitCreateSchool(false)} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              {saving && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}
              Create school
            </button>
          </div>
        </div>
      </div>
    )}
    {schoolToDelete && (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
        <div role="dialog" aria-modal="true" aria-labelledby="school-delete-heading" onKeyDown={event => { if (!saving && event.key === 'Escape') setSchoolToDelete(null); }} className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
          <h2 id="school-delete-heading" className="text-lg font-semibold">Delete school</h2>
          <p className="mt-2 text-sm text-slate-700">
            Permanently delete <strong>{schoolToDelete.name}</strong> <span className="break-all font-mono text-xs">/{schoolToDelete.slug}</span>?
            {' '}Schools with linked records are protected.
          </p>
          {schoolDeleteError && <p role="alert" className="mt-3 rounded-md bg-red-50 p-3 text-sm text-red-800">{schoolDeleteError}</p>}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              autoFocus
              disabled={saving}
              onClick={() => setSchoolToDelete(null)}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={saving || !!schoolDeleteError}
              onClick={() => void submitDeleteSchool()}
              className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800 disabled:opacity-50"
            >
              {saving ? 'Deleting…' : 'Delete school'}
            </button>
          </div>
        </div>
      </div>
    )}
    {showInvite && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"><div role="dialog" aria-modal="true" aria-labelledby="invite-title" className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white p-6 shadow-xl"><div className="flex items-start justify-between"><div><h2 id="invite-title" className="text-lg font-semibold">Invite educator/admin</h2><p className="mt-1 text-sm text-slate-600">The recipient sets their password through the one-time activation link.</p></div><KeyRound className="h-5 w-5 text-blue-600" /></div><div className="mt-5 space-y-3"><label className="block text-sm font-medium">Email<input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2" /></label><label className="block text-sm font-medium">Full name<input value={form.full_name} onChange={(event) => setForm({ ...form, full_name: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2" /></label><label className="block text-sm font-medium">Role<select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"><option value="school_admin">School admin / educator</option><option value="student">Student</option></select></label><label className="block text-sm font-medium">Institution<select value={form.school_id} onChange={(event) => setForm({ ...form, school_id: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2"><option value="">Select institution</option>{schools.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}</select></label><div className="rounded-lg bg-amber-50 p-3 text-xs text-amber-900">Confirm the email, role, and institution before sending. School admins can access records within their assigned school under current tenant policy.</div></div><div className="mt-6 flex justify-end gap-2"><button onClick={() => setShowInvite(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-sm">Cancel</button><button disabled={saving || !form.email || !form.full_name || !form.school_id} onClick={() => void submitInvite()} className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white disabled:opacity-50">{saving && <Loader2 className="h-4 w-4 animate-spin" />}Send one-time invite</button></div></div></div>}
  </div></AdminLayout>;
}
