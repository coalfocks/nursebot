import { resolveNewPatientCodeStatus } from '../features/emr/lib/codeStatus';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AdminLayout from '../components/admin/AdminLayout';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import { isSchoolAdmin, isSuperAdmin } from '../lib/roles';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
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
});

export default function AdminPatients() {
  const { profile, activeSchoolId } = useAuthStore();
  const scopedSchoolId = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id ?? null;
  const [patients, setPatients] = useState<AdminPatientRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string>('');
  const sequencer = useRef(createRequestSequencer());
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string>('');
  const [isSaving, setIsSaving] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);

  const schoolIdForCreate = useMemo(() => scopedSchoolId ?? null, [scopedSchoolId]);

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
    setEditingId(null);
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
    if (!form.firstName.trim() || !form.lastName.trim() || !form.mrn.trim() || !form.dob.trim()) {
      setError('Please fill all required fields.');
      return;
    }
    const editingRow = editingId ? rowsById.get(editingId) : undefined;
    if (editingId && (!editingRow || !canEditAdminPatient(editingRow, profile))) {
      setError('This patient is read-only in the current school scope.');
      return;
    }
    setError('');
    setIsSaving(true);
    try {
      if (editingId) {
        // Only the six form columns: room link, admission date, service, attending physician,
        // school ownership and every other column keep their stored values.
        const { error: updateError } = await supabase
          .from('patients')
          .update(buildPatientUpdatePayload(form))
          .eq('id', editingId);
        if (updateError) throw updateError;
      } else {
        const { error: insertError } = await supabase
          .from('patients')
          .insert([{ ...buildPatientCreatePayload(form, schoolIdForCreate), code_status: resolveNewPatientCodeStatus().codeStatus }]);
        if (insertError) throw insertError;
      }
      setForm(emptyForm());
      setEditingId(null);
      await latestFetch.current();
    } catch (err) {
      console.error('Failed to save patient', err);
      setError(patientWriteErrorMessage(err, 'Failed to save patient.'));
    } finally {
      setIsSaving(false);
    }
  };

  const startEdit = (patient: AdminPatientRow) => {
    if (!canEditAdminPatient(patient, profile)) return;
    setEditingId(patient.id);
    setForm({
      firstName: patient.first_name ?? '',
      lastName: patient.last_name ?? '',
      mrn: patient.mrn ?? '',
      dob: toDateInputValue(patient.date_of_birth),
      gender: patient.gender || 'Other',
      allergies: (patient.allergies ?? []).join(', '),
    });
  };

  const handleDelete = async (patient: AdminPatientRow) => {
    if (!canEditAdminPatient(patient, profile)) return;
    const prompt = patient.teaching_chart
      ? `Delete teaching chart ${patient.first_name} ${patient.last_name}? It is linked to a case room; deleting unlinks it from every room that uses it.`
      : `Delete patient ${patient.first_name} ${patient.last_name}? This will unlink from rooms.`;
    if (!window.confirm(prompt)) {
      return;
    }
    try {
      const timestamp = new Date().toISOString();
      await supabase.from('rooms').update({ patient_id: null }).eq('patient_id', patient.id);
      const { error } = await supabase
        .from('patients')
        .update({ deleted_at: timestamp, room_id: null })
        .eq('id', patient.id);
      if (error) throw error;
      await latestFetch.current();
    } catch (err) {
      console.error('Failed to delete patient', err);
      alert(patientWriteErrorMessage(err, 'Failed to delete patient.'));
    }
  };

  return (
    <AdminLayout>
      <div className="max-w-6xl mx-auto py-8 px-4">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Patients</h1>
            <p className="text-sm text-slate-600">
              Create and manage EMR patients independent of rooms. Link them to rooms later as needed.
            </p>
          </div>
          {(isSuperAdmin(profile) || isSchoolAdmin(profile)) && (
            <SchoolScopeSelector className="w-56" label="School scope" />
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleSubmit} className="bg-white shadow rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-semibold text-slate-900">{editingId ? 'Edit Patient' : 'Create Patient'}</h2>
              {editingId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingId(null);
                    setForm(emptyForm());
                  }}
                  className="text-xs text-blue-600 hover:text-blue-800"
                >
                  Cancel edit
                </button>
              )}
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700">First name</label>
                <input
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  value={form.firstName}
                  onChange={(e) => setForm((prev) => ({ ...prev, firstName: e.target.value }))}
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Last name</label>
                <input
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  value={form.lastName}
                  onChange={(e) => setForm((prev) => ({ ...prev, lastName: e.target.value }))}
                  required
                />
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700">MRN</label>
                <input
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  value={form.mrn}
                  onChange={(e) => setForm((prev) => ({ ...prev, mrn: e.target.value }))}
                  required
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Date of birth</label>
                <input
                  type="date"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  value={form.dob}
                  onChange={(e) => setForm((prev) => ({ ...prev, dob: e.target.value }))}
                  required
                />
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-slate-700">Gender</label>
                <select
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  value={form.gender}
                  onChange={(e) => setForm((prev) => ({ ...prev, gender: e.target.value }))}
                >
                  <option value="Male">Male</option>
                  <option value="Female">Female</option>
                  <option value="Other">Other</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium text-slate-700">Allergies (comma separated)</label>
                <input
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-blue-500 focus:ring-blue-500"
                  value={form.allergies}
                  onChange={(e) => setForm((prev) => ({ ...prev, allergies: e.target.value }))}
                  placeholder="e.g., penicillin, latex"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={isSaving}
              className="inline-flex items-center justify-center rounded-md bg-blue-600 text-white px-4 py-2 text-sm font-medium hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-50"
            >
              {isSaving ? 'Saving...' : editingId ? 'Update patient' : 'Create patient'}
            </button>
          </form>

          <div className="bg-white shadow rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-semibold text-slate-900">Patients</h2>
              <p className="text-sm text-slate-500">{patients.length} total</p>
            </div>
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
            ) : patients.length === 0 ? (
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
                    {patients.map((p) => {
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
                              {p.last_name}, {p.first_name}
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
                            {formatCalendarDate(p.date_of_birth)}
                          </td>
                          <td className="px-3 py-2 text-slate-600">{rooms.length ? rooms.join(', ') : '—'}</td>
                          <td className="px-3 py-2 text-slate-600">{p.school_id || '—'}</td>
                          {isSuperAdmin(profile) && (
                            <td className="px-3 py-2 text-slate-600 space-x-2">
                              {canEditAdminPatient(p, profile) ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => startEdit(p)}
                                    className="inline-flex items-center px-2 py-1 text-xs rounded-md border border-gray-200 hover:bg-gray-50"
                                  >
                                    <Edit className="h-4 w-4 mr-1" /> Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleDelete(p)}
                                    className="inline-flex items-center px-2 py-1 text-xs rounded-md border border-red-200 text-red-700 hover:bg-red-50"
                                  >
                                    <Trash2 className="h-4 w-4 mr-1" /> Delete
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
