import { currentCoursePatient, readProfile } from '../lib/coursePatient';
import { CourseCharts } from '../components/admin/CourseCharts';
import { isPlausibleWeightKg } from '../features/emr/lib/patientWeight';
import { resolveNewPatientCodeStatus } from '../features/emr/lib/codeStatus';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import AdminLayout from '../components/admin/AdminLayout';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import { Link } from 'react-router-dom';
import EmrWorkspaceNavigation from '../components/admin/EmrWorkspaceNavigation';
import { readDeletionDecision, deletionMessage } from '../lib/patientDeletion';
import { isSchoolAdmin, isSuperAdmin } from '../lib/roles';
import { useSchools } from '../hooks/useSchools';
import { schoolChoice } from '../lib/schoolChoice';
import { SchoolScopeField } from '../components/admin/SchoolScopeSelector';
import { Trash2, Edit, Lock } from 'lucide-react';
import {
  buildPatientCreatePayload,
  buildPatientUpdatePayload,
  canEditAdminPatient,
  createRequestSequencer,
  fetchAdminPatients,
  fetchTeachingChartIds,
  isTeachingChartLocked,
  patientWriteErrorMessage,
  TEACHING_CHART_READ_ONLY_TOOLTIP,
  withTeachingCharts,
  formatCalendarDate,
  formatRoomLabels,
  sharingBadge,
  SHARED_READ_ONLY_TOOLTIP,
  toDateInputValue,
  type AdminPatientRow,
} from '../lib/adminPatients';

const emptyForm = () => ({
  firstName: '',
  lastName: '',
  mrn: `MRN-${Date.now()}`,
  dob: '',
  gender: 'Other',
  allergies: '',
  weight: '',
});

export default function AdminPatients() {
  const { profile, user, activeSchoolId } = useAuthStore();
  const school = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id;
  if (!profile || !user?.id || profile.id !== user.id || (!isSuperAdmin(profile) && !(isSchoolAdmin(profile) && school))) {
    return <main role="alert">Sign in with a verified administrator account to open patient management.</main>;
  }
  return <ScopedPatients key={JSON.stringify([profile.id, profile.role, school])} />;
}

function ScopedPatients() {
  const { profile, activeSchoolId } = useAuthStore();
  const scopedSchoolId = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id ?? null;
  const [birthdays, setBirthdays] = useState(new Map<string,string>());
  const [patients, setPatients] = useState<AdminPatientRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>('');
  const sequencer = useRef(createRequestSequencer());
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [original, setOriginal] = useState<AdminPatientRow | null>(null);
  const editingId = original?.id ?? null;

  const [deleting, setDeleting] = useState<string | null>(null);
  const [deletionError, setDeletionError] = useState('');
  const [notice, setNotice] = useState('');
  const [filter, setFilter] = useState('');
  const busy = useRef(false);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    const request = sequencer.current;
    return () => { active.current = false; request.invalidate(); };
  }, []);
  const directory = useSchools();
  const { schools, loading: schoolsLoading, error: schoolError } = directory;
  const labels = useMemo(() => {
    const names = new Map<string, string>();
    if (!schoolsLoading && !schoolError) {
      for (const school of schools) names.set(school.id, schoolChoice(school, schools).label);
    }
    return names;
  }, [schools, schoolsLoading, schoolError]);
  const creationCampus = scopedSchoolId ? labels.get(scopedSchoolId) : undefined;
  const schoolIdForCreate = creationCampus ? scopedSchoolId : null;
  const schoolLabel = useCallback((patient: AdminPatientRow) => {
    if (!patient.school_id) return 'Unassigned';
    if (!isSuperAdmin(profile) && patient.school_id !== scopedSchoolId) return 'Shared';
    return labels.get(patient.school_id) ?? (schoolsLoading ? 'Loading…' : 'School unavailable');
  }, [labels, profile, scopedSchoolId, schoolsLoading]);

  const schoolInstruction = schoolsLoading ? 'Checking school…'
    : schoolError ? 'Retry loading schools above to start a new chart.'
    : isSchoolAdmin(profile) ? 'Your school is unavailable. Contact a Super Admin to check your assignment.'
    : 'Choose a school above to start a new chart. You can still search the patient list.';

  // Server-side scope: the RPC derives the caller's allowed school(s) from their profile.
  // Only the latest request may update the list (stale responses after a school switch are dropped).
  const fetchPatients = useCallback(async () => {
    const token = sequencer.current.next();
    setLoading(true);
    setLoadError('');
    try {
      const rows = await fetchAdminPatients(scopedSchoolId);
      if (!sequencer.current.isCurrent(token)) return;
      setPatients(rows);
      setBirthdays(new Map());
      // Only fetch the profile for already-authorized directory rows. Keep the stored date out of unrelated edits.
      void (async () => {
        const dates = new Map<string,string>();
        for (let i = 0; i < rows.length; i += 100) {
          if (!sequencer.current.isCurrent(token)) return;
          const ids = rows.slice(i,i+100).filter(p => p.teaching_chart && p.date_of_birth).map(p => p.id);
          if (!ids.length) continue;
          const { data, error } = await supabase.from('patients').select('id,date_of_birth,course_profile').in('id',ids);
          if (error || !data) return;
          for (const raw of data as unknown as {id:string; date_of_birth:string; course_profile:unknown}[]) {
            const courseProfile = readProfile(raw.course_profile);
            if (courseProfile && ids.includes(raw.id)) {
              dates.set(raw.id, currentCoursePatient({dateOfBirth:raw.date_of_birth,courseProfile}).dateOfBirth);
            }
          }
        }
        if (sequencer.current.isCurrent(token)) setBirthdays(dates);
      })().catch(() => { /* Older servers provide only the stored date. */ });
      // Mark charts linked by rooms the list cannot show (archived, QA, other schools). Label only:
      // the database guard (20261215030000) enforces read-only regardless.
      void fetchTeachingChartIds(rows.map((r) => r.id)).then((linked) => {
        if (linked && sequencer.current.isCurrent(token)) setPatients(withTeachingCharts(rows, linked));
      });
    } catch (err) {
      if (!sequencer.current.isCurrent(token)) return;
      console.error('Failed to load patients', err);
      setPatients([]);
      setLoadError('Failed to load patients. The list was cleared; try again.');
    } finally {
      if (sequencer.current.isCurrent(token)) setLoading(false);
    }
  }, [scopedSchoolId]);

  // School change: discard edits, stale rows and in-flight responses before loading the new scope.
  useEffect(() => {
    sequencer.current.invalidate();
    setOriginal(null);
    setForm(emptyForm());
    setError('');
    setPatients([]);
    void fetchPatients();
  }, [fetchPatients]);

  // Post-save/delete refreshes must load the CURRENT scope, even if the school changed mid-request.
  const latestFetch = useRef(fetchPatients);
  useEffect(() => {
    latestFetch.current = fetchPatients;
  }, [fetchPatients]);

  const rowsById = useMemo(() => new Map(patients.map((p) => [p.id, p])), [patients]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy.current || isSaving || loading || loadError || (!editingId && !schoolIdForCreate)) return;
    setNotice('');
    setDeletionError('');
    if (!form.firstName.trim() || !form.lastName.trim() || !form.mrn.trim() || !form.dob.trim()) {
      setError('Please fill all required fields.');
      return;
    }
    const weight = !editingId && form.weight.trim() ? Number(form.weight) : null;
    if (weight !== null && !isPlausibleWeightKg(weight)) {
      setError('Enter a weight greater than zero and at most 400 kg, or leave it blank if unknown.');
      return;
    }
    const editingRow = editingId ? rowsById.get(editingId) : undefined;
    if (editingId && (!editingRow || !canEditAdminPatient(editingRow, profile))) {
      setError('This patient is read-only in the current school scope.');
      return;
    }
    if (original && (original.school_id !== editingRow?.school_id || original.mrn !== editingRow?.mrn)) {
      setError('The chart changed. Reopen it from the directory before editing.');
      return;
    }
    setError('');
    busy.current = true;
    setIsSaving(true);
    const unconfirmed = 'Could not confirm the save. Check the directory for this MRN before trying again.';
    try {
      let count: number | null;
      if (original) {
        // Keep the scope and identity from the start of the edit, including unowned charts.
        const query = supabase.from('patients')
          .update(buildPatientUpdatePayload(form), { count: 'exact' })
          .eq('id', original.id)
          .eq('mrn', original.mrn)
          .is('deleted_at', null);
        const result = await (original.school_id === null
          ? query.is('school_id', null)
          : query.eq('school_id', original.school_id));
        if (result.error) throw result.error;
        count = result.count;
      } else {
        const result = await supabase.from('patients').insert([{
          ...buildPatientCreatePayload(form, schoolIdForCreate),
          code_status: resolveNewPatientCodeStatus().codeStatus,
          ...(weight === null ? {} : { weight_kg: weight }),
        }], { count: 'exact' });
        if (result.error) throw result.error;
        count = result.count;
      }
      if (!active.current) return;
      if (count !== 1) {
        setError(original && count === 0
          ? 'No chart was updated. Check the directory and reopen the chart before editing.'
          : unconfirmed);
        setFilter(original?.mrn ?? form.mrn.trim());
      } else {
        setNotice(original
          ? `Updated patient chart for MRN ${form.mrn.trim()}.`
          : `Created patient chart for MRN ${form.mrn.trim()} at ${creationCampus}.`);
        setForm(emptyForm());
        setOriginal(null);
        setFilter(form.mrn.trim());
      }
      await latestFetch.current();
    } catch (err) {
      if (!active.current) return;
      setError(patientWriteErrorMessage(err, unconfirmed));
      setFilter(form.mrn.trim());
      await latestFetch.current();
    } finally {
      busy.current = false;
      setIsSaving(false);
    }
  };

  const startEdit = (patient: AdminPatientRow) => {
    if (busy.current || !canEditAdminPatient(patient, profile)) return;
    setDeletionError('');
    setNotice('');
    setError('');
    setOriginal(patient);
    setForm({
      firstName: patient.first_name ?? '',
      lastName: patient.last_name ?? '',
      mrn: patient.mrn ?? '',
      dob: toDateInputValue(patient.date_of_birth),
      gender: patient.gender || 'Other',
      weight: '',
      allergies: (patient.allergies ?? []).join(', '),
    });
  };

  const visible = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return patients;
    return patients.filter(p => [p.first_name + ' ' + p.last_name, p.last_name + ', ' + p.first_name,
      p.mrn, schoolLabel(p), ...p.room_labels].some(value => value.toLowerCase().includes(query)));
  }, [patients, filter, schoolLabel]);

  const handleDelete = async (patient: AdminPatientRow) => {
    if (busy.current || !isSuperAdmin(profile) || !canEditAdminPatient(patient, profile)
      || !patient.id || (scopedSchoolId && patient.school_id !== scopedSchoolId)) return;
    busy.current = true;
    setDeleting(patient.id);
    setNotice('');
    setDeletionError('');
    let sent = false;
    try {
      const check = await readDeletionDecision(patient, null);
      if (!active.current) return;
      if (check.result !== 'eligible') {
        setDeletionError(deletionMessage(check.result));
        if (check.result === 'stale' || check.result === 'already_deleted' || check.result === 'not_found') await latestFetch.current();
        return;
      }
      const count = check.roomCount;
      const kind = count ? 'teaching chart' : 'patient';
      const effect = count ? ` This will unlink every room using the chart (${count} room${count === 1 ? '' : 's'}).` : '';
      const name = `${patient.first_name} ${patient.last_name} (MRN ${patient.mrn})`;
      if (!window.confirm(`Delete ${kind} ${name}?${effect} The chart will be archived.`) || !active.current) return;

      sent = true;
      const receipt = await readDeletionDecision(patient, check.confirmation);
      if (!active.current) return;
      if (receipt.result === 'deleted') setNotice(`Archived ${name}.`);
      else setDeletionError(deletionMessage(receipt.result));
    } catch {
      if (active.current) setDeletionError(sent
        ? 'Could not confirm deletion. Check the refreshed list before trying again.'
        : 'Could not check deletion eligibility. No deletion was requested.');
    } finally {
      if (active.current) {
        if (sent) {
          if (editingId === patient.id) { setOriginal(null); setError(''); setForm(emptyForm()); }
          await latestFetch.current();
        }
        setDeleting(null);
      }
      busy.current = false;
    }
  };

  return (
    <AdminLayout>
      <EmrWorkspaceNavigation view="patients" />
      <div className="max-w-screen-2xl mx-auto py-5 px-4">
        <div className="flex flex-wrap items-center gap-3 justify-between mb-4">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Patients</h1>
            <p className="text-sm text-slate-600">
              Create a chart, then link it to a room in Rooms. Select a name to open the chart.
            </p>
          </div>
          {(isSuperAdmin(profile) || isSchoolAdmin(profile)) && (
            <SchoolScopeField directory={directory} className="w-full sm:w-96 sm:max-w-full" label="School scope" />
          )}
        </div>

        {isSuperAdmin(profile) && !editingId && !isSaving && !deleting && !loading && !loadError &&
          <CourseCharts refresh={fetchPatients} />}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-[22rem_minmax(0,1fr)]">
          <form onChange={() => setNotice('')} onSubmit={handleSubmit} className="self-start bg-white shadow rounded-lg p-5 space-y-4">
            <fieldset disabled={isSaving || !!deleting || (!editingId && !schoolIdForCreate)} className="min-w-0 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-semibold text-slate-900">{editingId ? 'Edit Patient' : 'Create Patient'}</h2>
                {editingId && (
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setOriginal(null);
                      setForm(emptyForm());
                    }}
                    className="text-xs text-blue-600 hover:text-blue-800"
                  >
                    Cancel edit
                  </button>
                )}
              </div>
              {!editingId && !schoolIdForCreate && <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-900">{schoolInstruction}</p>}
              {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="chart-first" className="block text-sm font-medium text-slate-700">First name</label>
                  <input id="chart-first"
                    className="mt-1 min-w-0 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                    value={form.firstName}
                    onChange={(e) => setForm((prev) => ({ ...prev, firstName: e.target.value }))}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="chart-last" className="block text-sm font-medium text-slate-700">Last name</label>
                  <input id="chart-last"
                    className="mt-1 min-w-0 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                    value={form.lastName}
                    onChange={(e) => setForm((prev) => ({ ...prev, lastName: e.target.value }))}
                    required
                  />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="sm:col-span-2">
                  <label htmlFor="chart-mrn" className="block text-sm font-medium text-slate-700">MRN</label>
                  <input id="chart-mrn"
                    className="mt-1 min-w-0 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                    value={form.mrn}
                    onChange={(e) => setForm((prev) => ({ ...prev, mrn: e.target.value }))}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="chart-dob" className="block text-sm font-medium text-slate-700">Date of birth</label>
                  <input id="chart-dob"
                    type="date"
                    className="mt-1 min-w-0 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                    readOnly={!!editingId && birthdays.has(editingId)}
                    value={(editingId && birthdays.get(editingId)) || form.dob}
                    onChange={(e) => setForm((prev) => ({ ...prev, dob: e.target.value }))}
                    required
                  />
                </div>
                <div>
                  <label htmlFor="chart-gender" className="block text-sm font-medium text-slate-700">Gender</label>
                  <select id="chart-gender"
                    className="mt-1 min-w-0 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                    value={form.gender}
                    onChange={(e) => setForm((prev) => ({ ...prev, gender: e.target.value }))}
                  >
                    <option value="Male">Male</option>
                    <option value="Female">Female</option>
                    <option value="Other">Other</option>
                  </select>
                </div>
                {!editingId && <>
                  <div>
                    <label htmlFor="chart-weight" className="block text-sm font-medium text-slate-700">Weight (kg)</label>
                    <input id="chart-weight" type="number" inputMode="decimal" min="0" max="400" step="any"
                      className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
                      placeholder="If known" value={form.weight}
                      onChange={event => setForm(prev => ({ ...prev, weight: event.target.value }))} />
                  </div>
                  <div>
                    <span className="block text-sm font-medium text-slate-700">Code status</span>
                    <span className="mt-1 block rounded-md bg-slate-100 px-3 py-2 text-sm">{resolveNewPatientCodeStatus().codeStatus}</span>
                  </div>
                </>}
                <div className="sm:col-span-2">
                  <label htmlFor="chart-allergies" className="block text-sm font-medium text-slate-700">Allergies (comma separated)</label>
                  <input id="chart-allergies"
                    className="mt-1 min-w-0 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                    value={form.allergies}
                    onChange={(e) => setForm((prev) => ({ ...prev, allergies: e.target.value }))}
                    placeholder="e.g., penicillin, latex"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={isSaving || !!deleting || loading || !!loadError || (!editingId && !schoolIdForCreate)}
                className="inline-flex items-center justify-center rounded-md bg-blue-600 text-white px-4 py-2 text-sm font-medium hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
              >
                {isSaving ? 'Saving...' : editingId ? 'Update patient' : 'Create patient'}
              </button>
            </fieldset>
          </form>

          <div className="min-w-0 bg-white shadow rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-slate-900">Patients</h2>
              <p className="text-sm text-slate-500">{filter ? `${visible.length} of ` : ''}{patients.length} total</p>
            </div>
            <label className="mb-3 block text-sm font-medium text-slate-700">Search patients
              <input type="search" value={filter} onChange={event => {
                  setFilter(event.target.value);
                  setDeletionError('');
                  setNotice('');
                }} disabled={!!deleting}
                className="mt-1 block w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-normal"
                placeholder="Name, MRN, room or school" />
            </label>
            {deletionError && <p role="alert" className="mb-3 rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{deletionError}</p>}
            {notice && <p role="status" className="mb-3 text-sm text-emerald-800">{notice}</p>}
            {loadError ? (
              <div role="alert" className="text-sm text-red-600 space-y-2">
                <p>{loadError}</p>
                <button
                  type="button"
                  onClick={() => void fetchPatients()}
                  className="text-xs text-blue-600 hover:text-blue-800"
                >
                  Retry
                </button>
              </div>
            ) : loading ? (
              <p className="text-sm text-slate-500">Loading patients...</p>
            ) : visible.length === 0 ? (
              <p className="text-sm text-slate-500">No patients found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-sm">
                  <thead className="bg-slate-50">
                    <tr>
                      <th className="px-3 py-2 text-left font-semibold text-slate-700">Name</th>
                      <th className="px-3 py-2 text-left font-semibold text-slate-700">MRN</th>
                      <th className="px-3 py-2 text-left font-semibold text-slate-700">DOB</th>
                      <th className="px-3 py-2 text-left font-semibold text-slate-700">Rooms</th>
                      <th className="px-3 py-2 text-left font-semibold text-slate-700">School</th>
                      {isSuperAdmin(profile) && (
                        <th className="px-3 py-2 text-left font-semibold text-slate-700">Actions</th>
                      )}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {visible.map((p) => {
                      const badge = sharingBadge(p);
                      const rooms = formatRoomLabels(p.room_labels);
                      const teachingLocked = isTeachingChartLocked(p, profile);
                      return (
                        <tr
                          key={p.id}
                          data-testid="admin-patient-row"
                          data-access={p.access}
                          data-teaching-chart={p.teaching_chart ? 'true' : 'false'}
                        >
                          <td className="px-3 py-2 text-slate-900">
                            <div>
                              <Link to={`/ehr?patientId=${encodeURIComponent(p.id)}`} aria-label={`Open chart for ${p.first_name} ${p.last_name}, MRN ${p.mrn}`}
                                className="font-semibold text-blue-700 hover:underline">{p.last_name}, {p.first_name}</Link>
                            </div>
                            {badge && (
                              <span
                                title={SHARED_READ_ONLY_TOOLTIP}
                                className="mt-1 inline-flex items-center gap-1 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700"
                              >
                                {badge}
                              </span>
                            )}
                            {p.access === 'shared' && (
                              <span
                                title={SHARED_READ_ONLY_TOOLTIP}
                                aria-label={`Read-only: ${SHARED_READ_ONLY_TOOLTIP}`}
                                className="mt-1 ml-1 inline-flex items-center text-[11px] text-slate-500"
                              >
                                <Lock className="h-3 w-3 mr-1" /> Read-only
                              </span>
                            )}
                            {p.teaching_chart && (
                              <span
                                data-testid="teaching-chart-badge"
                                title={teachingLocked ? TEACHING_CHART_READ_ONLY_TOOLTIP : 'Teaching chart linked to a case room.'}
                                className="mt-1 ml-1 inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800"
                              >
                                Teaching chart
                              </span>
                            )}
                            {teachingLocked && p.access !== 'shared' && (
                              <span
                                data-testid="teaching-chart-read-only"
                                title={TEACHING_CHART_READ_ONLY_TOOLTIP}
                                aria-label={`Read-only: ${TEACHING_CHART_READ_ONLY_TOOLTIP}`}
                                className="mt-1 ml-1 inline-flex items-center text-[11px] text-slate-500"
                              >
                                <Lock className="h-3 w-3 mr-1" /> Read-only
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-slate-600">{p.mrn}</td>
                          <td className="px-3 py-2 text-slate-600">
                            {formatCalendarDate(birthdays.get(p.id) ?? p.date_of_birth)}
                            {birthdays.has(p.id) && <span className="block text-xs text-teal-800">Automatic</span>}
                          </td>
                          <td className="px-3 py-2 text-slate-600">{rooms.length ? rooms.join(', ') : '—'}</td>
                          <td className="max-w-36 break-words px-3 py-2 text-slate-600">
                            {schoolLabel(p)}
                          </td>
                          {isSuperAdmin(profile) && (
                            <td className="px-3 py-2 text-slate-600 space-x-2">
                              {canEditAdminPatient(p, profile) ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={isSaving || !!deleting}
                                    onClick={() => startEdit(p)}
                                    className="inline-flex items-center px-2 py-1 text-xs rounded-md border border-gray-200 hover:bg-gray-50"
                                  >
                                    <Edit className="h-4 w-4 mr-1" /> Edit
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isSaving || !!deleting}
                                    onClick={() => void handleDelete(p)}
                                    className="inline-flex items-center px-2 py-1 text-xs rounded-md border border-red-200 text-red-700 hover:bg-red-50"
                                  >
                                    <Trash2 className="h-4 w-4 mr-1" /> {deleting === p.id ? 'Checking…' : 'Delete'}
                                  </button>
                                </>
                              ) : (
                                <span aria-hidden="true" className="text-xs text-slate-400">
                                  —
                                </span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </AdminLayout>
  );
}
