import { useEffect, useMemo, useState } from 'react';
import { Loader2, Users, GraduationCap, TrendingUp, Search, BookOpen } from 'lucide-react';
import { StudentReport } from '../components/admin/StudentReport';
import AdminLayout from '../components/admin/AdminLayout';
import { supabase } from '../lib/supabase';
import type { Database } from '../lib/database.types';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../stores/authStore';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import BulkUserUpload from '../components/admin/BulkUserUpload';
import { completeRoster } from '../lib/completeRoster';
import { normalizeStudentSpecialty, STUDENT_SPECIALTIES } from '../../supabase/functions/_shared/student-import';
import { hasAdminAccess, isSuperAdmin } from '../lib/roles';

type ProfileRow = Database['public']['Tables']['profiles']['Row'];
type AssignmentRow = Database['public']['Tables']['student_room_assignments']['Row'];
type StudentSummary = {
  profile: ProfileRow;
  assignments: AssignmentRow[];
  averageScore: number | null;
  completedCount: number;
  activeCount: number;
};

const STUDY_YEARS = [1, 2, 3, 4, 5, 6];
const ROLE_OPTIONS: Array<{ value: ProfileRow['role']; label: string }> = [
  { value: 'student', label: 'Student' },
  { value: 'test_user', label: 'Test User' },
];

export default function AdminStudents() {
  const { profile, user, activeSchoolId } = useAuthStore();
  if (!profile || !hasAdminAccess(profile) || !user?.id || profile.id !== user.id
    || (!isSuperAdmin(profile) && !profile.school_id)) {
    return <main role="alert" className="p-6">Sign in with a verified administrator account to view students.</main>;
  }
  const schoolId = isSuperAdmin(profile) ? activeSchoolId : profile.school_id;
  return <ScopedStudents key={JSON.stringify([user.id,profile.role,schoolId])} />;
}

function ScopedStudents() {
  const { profile, activeSchoolId } = useAuthStore();
  const hasAdmin = hasAdminAccess(profile);
  const isSuper = isSuperAdmin(profile);
  const scopedSchoolId = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id ?? null;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [roleMessage, setRoleMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [students, setStudents] = useState<StudentSummary[]>([]);
  const [rosterRevision, setRosterRevision] = useState(0);
  const [loadedRoster, setLoadedRoster] = useState<{ schoolId: string | null; isSuper: boolean } | null>(null);
  const hasScopedRoster = loadedRoster?.schoolId === scopedSchoolId && loadedRoster.isSuper === isSuper;
  const [searchTerm, setSearchTerm] = useState('');
  const [specialtyFilter, setSpecialtyFilter] = useState('all');
  const [yearFilter, setYearFilter] = useState<'all' | number>('all');
  const [performanceFilter, setPerformanceFilter] = useState<'all' | 'high' | 'medium' | 'low'>('all');
  const [roleFilter, setRoleFilter] = useState<'all' | 'student' | 'test_user'>('all');
  const [roleUpdating, setRoleUpdating] = useState<Set<string>>(new Set());

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<StudentSummary[] | null>(null);
  const [page, setPage] = useState(0);
  const pageSize = 50;

  useEffect(() => {
    let isMounted = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      if (!isMounted) return;
      controller.abort();
      setStudents([]);
      setLoading(false);
      setError('The roster took too long to load. Retry to fetch the full selection.');
    }, 60000);

    const loadStudents = async () => {
      if (!hasAdmin) return;
      setLoading(true);
      setError(null);
      try {
        const [profileRows, assignmentRows] = await Promise.all([
          completeRoster<ProfileRow>((from, through) => {
            let query = supabase.from('profiles')
              .select('id, full_name, study_year, specialization_interest, phone_number, sms_consent, created_at, role, school_id', { count: 'exact' });
            if (scopedSchoolId) query = query.eq('school_id', scopedSchoolId);
            query = isSuper ? query.in('role', ['student','test_user']) : query.eq('role','student');
            return query.order('full_name').order('id').range(from, through).abortSignal(controller.signal);
          }, scopedSchoolId, row => row.role === 'student' || (isSuper && row.role === 'test_user'), controller.signal),
          completeRoster<AssignmentRow>((from, through) => {
            let query = supabase.from('student_room_assignments')
              .select('id, student_id, status, feedback_status, communication_score, mdm_score, created_at, completed_at, school_id, is_sandbox', { count: 'exact' })
              .eq('is_sandbox', false);
            if (scopedSchoolId) query = query.eq('school_id',scopedSchoolId);
            return query.order('id').range(from, through).abortSignal(controller.signal);
          }, scopedSchoolId, row => row.is_sandbox === false, controller.signal),
        ]);

        const assignmentsByStudent = new Map<string, AssignmentRow[]>();
        (assignmentRows as AssignmentRow[] | null)?.forEach((assignment) => {
          const list = assignmentsByStudent.get(assignment.student_id) ?? [];
          list.push(assignment);
          assignmentsByStudent.set(assignment.student_id, list);
        });

        const summaries: StudentSummary[] = (profileRows as ProfileRow[] | null)?.map((profile) => {
          const studentAssignments = assignmentsByStudent.get(profile.id) ?? [];
          const completedAssignments = studentAssignments.filter((assignment) => assignment.status === 'completed');
          const activeAssignments = studentAssignments.filter(
            (assignment) => ['assigned','in_progress','bedside'].includes(assignment.status ?? ''),
          );

          const scores = completedAssignments
            .filter((assignment) => assignment.feedback_status === 'completed')
            .flatMap((assignment) => [assignment.communication_score, assignment.mdm_score])
            .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

          const averageScore = scores.length
            ? Number((scores.reduce((sum, score) => sum + score, 0) / scores.length).toFixed(2))
            : null;

          return {
            profile,
            assignments: studentAssignments,
            averageScore,
            completedCount: completedAssignments.length,
            activeCount: activeAssignments.length,
          };
      }) ?? [];

        if (isMounted && !controller.signal.aborted) {
          setPage(0);
          setStudents(summaries);
          setLoadedRoster({ schoolId: scopedSchoolId, isSuper });
          setRoleMessage(null);
        }
      } catch (err) {
        if (isMounted && !controller.signal.aborted) {
          controller.abort();
          setStudents([]);
          setError(err instanceof Error ? err.message : 'Unable to load students');
        }
      } finally {
        window.clearTimeout(timeout);
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    void loadStudents();

    return () => {
      isMounted = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [hasAdmin, scopedSchoolId, isSuper, rosterRevision]);

  const filteredStudents = useMemo(() => {
    const term = searchTerm.trim().toLowerCase();
    const specialty = normalizeStudentSpecialty(term);
    return students.filter((student) => {
      const { profile, averageScore } = student;
      const matchesSearch =
        term === '' ||
        (profile.full_name ?? '').toLowerCase().includes(term) ||
        (!!specialty && normalizeStudentSpecialty(profile.specialization_interest ?? '') === specialty) ||
        profile.specialization_interest?.toLowerCase().includes(term);

      const interest = normalizeStudentSpecialty(profile.specialization_interest ?? '');
      if (specialtyFilter !== 'all' && (specialtyFilter === 'unlisted' ? !!interest : interest !== specialtyFilter)) return false;
      const matchesYear = yearFilter === 'all' || profile.study_year === yearFilter;
      const matchesPerformance =
        performanceFilter === 'all' ||
        (performanceFilter === 'high' && (averageScore ?? 0) >= 4) ||
        (performanceFilter === 'medium' && (averageScore ?? 0) >= 2.5 && (averageScore ?? 0) < 4) ||
        (performanceFilter === 'low' && (averageScore ?? 5) < 2.5);

      const matchesRole =
        roleFilter === 'all' || profile.role === roleFilter;

      return matchesSearch && matchesYear && matchesPerformance && (!isSuper || matchesRole);
    });
  }, [students, searchTerm, specialtyFilter, yearFilter, performanceFilter, roleFilter, isSuper]);

  useEffect(() => {
    setSelected(new Set());
    setPreview(null);
  }, [searchTerm, specialtyFilter, yearFilter, performanceFilter, roleFilter, rosterRevision]);
  const printable = filteredStudents.filter(s => s.profile.role === 'student' && !!s.profile.school_id);
  const picked = printable.filter(s => selected.has(s.profile.id));
  const last = Math.max(0, Math.ceil(filteredStudents.length / pageSize) - 1);
  const currentPage = Math.min(last, page);
  const start = currentPage * pageSize;
  const stats = useMemo(() => {
    if (students.length === 0) {
      return {
        totalStudents: 0,
        totalTestUsers: 0,
        activeAssignments: 0,
        completedAssignments: 0,
        averageScore: null as number | null,
      };
    }

    const studentSummaries = students.filter((student) => student.profile.role === 'student');
    const totalStudents = studentSummaries.length;
    const totalTestUsers = students.filter((student) => student.profile.role === 'test_user').length;
    let activeAssignments = 0;
    let completedAssignments = 0;
    const scoreValues: number[] = [];

    studentSummaries.forEach((student) => {
      activeAssignments += student.activeCount;
      completedAssignments += student.completedCount;
      if (typeof student.averageScore === 'number') {
        scoreValues.push(student.averageScore);
      }
    });

    const averageScore = scoreValues.length
      ? Number((scoreValues.reduce((sum, score) => sum + score, 0) / scoreValues.length).toFixed(2))
      : null;

    return { totalStudents, totalTestUsers, activeAssignments, completedAssignments, averageScore };
  }, [students]);

  const handleRoleChange = async (userId: string, nextRole: ProfileRow['role']) => {
    if (!isSuper) return;
    setRoleMessage(null);

    const existing = students.find((student) => student.profile.id === userId);
    if (!existing || existing.profile.role === nextRole) return;
    const previousRole = existing.profile.role;

    setRoleUpdating((prev) => new Set(prev).add(userId));
    setStudents((prev) =>
      prev.map((student) =>
        student.profile.id === userId
          ? { ...student, profile: { ...student.profile, role: nextRole } }
          : student,
      ),
    );
    const { error: updateError } = await supabase
      .from('profiles')
      .update({ role: nextRole })
      .eq('id', userId);

    if (updateError) {
      console.error('Failed to update role', updateError);
      setRoleMessage({ type: 'error', text: 'Failed to update role. Please try again.' });
      setStudents((prev) =>
        prev.map((student) =>
          student.profile.id === userId
            ? { ...student, profile: { ...student.profile, role: previousRole } }
            : student,
        ),
      );
    } else {
      setRoleMessage({ type: 'success', text: 'Role updated.' });
    }

    setRoleUpdating((prev) => {
      const next = new Set(prev);
      next.delete(userId);
      return next;
    });
  };

  if (!hasAdmin) {
    return (
      <AdminLayout>
        <div className="flex h-full items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
        </div>
      </AdminLayout>
    );
  }

  if (loading && !hasScopedRoster) {
    return (
      <AdminLayout>
        <div className="flex h-full items-center justify-center py-24">
          <Loader2 className="h-8 w-8 animate-spin text-blue-600" />
        </div>
      </AdminLayout>
    );
  }


  return (
    <AdminLayout>
      <div className="px-6 py-6 space-y-6">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h1 className="text-3xl font-semibold text-slate-900">Student Management</h1>
            <p className="text-sm text-slate-500">Track student progress, performance and assignments {isSuper && !scopedSchoolId ? 'across schools' : 'at this school'}.</p>
          </div>
          <div className="flex flex-col gap-2 md:flex-row md:items-center">
            <SchoolScopeSelector className="md:w-56" label="School scope" />
            <BulkUserUpload onSuccess={() => setRosterRevision(revision => revision + 1)} />
          </div>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-6 text-sm text-red-800">
            {error}
            <button type="button" className="ml-2 font-semibold underline" onClick={() => setRosterRevision(value=>value+1)}>Retry roster</button>
          </div>
        )}
        {!error && <>
        <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-slate-500">Total Users</p>
                <p className="mt-2 text-2xl font-semibold text-slate-900">
                  {stats.totalStudents + stats.totalTestUsers}
                </p>
              </div>
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-100 text-blue-600">
                <Users className="h-5 w-5" />
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">
              Students: {stats.totalStudents} · Test users: {stats.totalTestUsers}
            </p>
          </article>

          <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-slate-500">Active Assignments</p>
                <p className="mt-2 text-2xl font-semibold text-slate-900">{stats.activeAssignments}</p>
              </div>
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-amber-100 text-amber-600">
                <BookOpen className="h-5 w-5" />
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">Assigned, in progress or at bedside</p>
          </article>

          <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-slate-500">Completed Assignments</p>
                <p className="mt-2 text-2xl font-semibold text-slate-900">{stats.completedAssignments}</p>
              </div>
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <GraduationCap className="h-5 w-5" />
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">All-time completed simulations in this school scope</p>
          </article>

          <article className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-slate-500">Average Score</p>
                <p className="mt-2 text-2xl font-semibold text-slate-900">
                  {stats.averageScore !== null ? stats.averageScore.toFixed(1) : '—'}
                </p>
              </div>
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-purple-100 text-purple-600">
                <TrendingUp className="h-5 w-5" />
              </span>
            </div>
            <p className="mt-2 text-xs text-slate-500">Average current-rubric component score (0–5)</p>
          </article>
        </section>

        <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap gap-4 border-b border-slate-100 pb-4">
            <div className="relative flex-1 min-w-[220px]">
              <input
                type="search"
                placeholder="Search by name or specialization..."
                value={searchTerm}
                aria-label="Search by learner or specialty" onChange={(event) => { setPage(0); setSearchTerm(event.target.value); }}
                className="w-full rounded-md border border-slate-200 py-2 pl-9 pr-3 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            </div>

            <select aria-label="Specialty interest" value={specialtyFilter}
              className="rounded-md border border-slate-200 px-3 py-2 text-sm"
              onChange={event => { setSpecialtyFilter(event.target.value); setPage(0); }}>
              <option value="all">All specialties</option>
              {STUDENT_SPECIALTIES.map(label => <option key={label} value={label}>{label}</option>)}
              <option value="unlisted">Other or unspecified</option>
            </select>
            <select
              aria-label="Study year"
              value={yearFilter}
              onChange={(event) => {
                const value = event.target.value === 'all' ? 'all' : Number(event.target.value) as 'all' | number;
                setPage(0); setYearFilter(value);
              }}
              className="rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="all">All Years</option>
              {STUDY_YEARS.map((year) => (
                <option key={year} value={year}>
                  Year {year}
                </option>
              ))}
            </select>

            <select
              aria-label="Performance" value={performanceFilter}
              onChange={(event) => { setPage(0); setPerformanceFilter(event.target.value as 'all' | 'high' | 'medium' | 'low'); }}
              className="rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            >
              <option value="all">All Performance</option>
              <option value="high">High (≥ 4.0)</option>
              <option value="medium">Medium (2.5 - 3.9)</option>
              <option value="low">Low (&lt; 2.5)</option>
            </select>

            {isSuper && (
              <select
                aria-label="Role" value={roleFilter}
                onChange={(event) => { setPage(0); setRoleFilter(event.target.value as 'all' | 'student' | 'test_user'); }}
                className="rounded-md border border-slate-200 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              >
                <option value="all">All Roles</option>
                <option value="student">Students</option>
                <option value="test_user">Test Users</option>
              </select>
            )}
          </div>

          {roleMessage && (
            <div
              className={`mt-4 rounded-md border px-3 py-2 text-sm ${
                roleMessage.type === 'success'
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border-red-200 bg-red-50 text-red-700'
              }`}
            >
              {roleMessage.text}
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-3 text-sm">
            <button type="button" disabled={!printable.length || loading}
              className="font-medium text-blue-700 disabled:text-slate-400"
              onClick={()=>setSelected(new Set(printable.map(s=>s.profile.id)))}>
              Select all students ({printable.length})
            </button>
            {picked.length>0 && <button type="button" className="text-slate-600" onClick={()=>setSelected(new Set())}>Clear selection</button>}
            <button type="button" className="ml-auto rounded-lg bg-teal-800 px-4 py-2 font-medium text-white disabled:bg-slate-400"
              disabled={!picked.length || loading || !hasScopedRoster} onClick={()=>setPreview(picked)}>
              Preview summaries ({picked.length})
            </button>
          </div>
          {preview && !loading && hasScopedRoster && <StudentReport selection={preview} close={()=>setPreview(null)} />}
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 text-sm">
              <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-3"><span className="sr-only">Select for summary</span></th>
                  <th className="px-4 py-3">Student</th>
                  <th className="px-4 py-3">Year</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Active</th>
                  <th className="px-4 py-3">Completed</th>
                  <th className="px-4 py-3">Avg. Score</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white text-slate-700">
                {filteredStudents.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-6 text-center text-sm text-slate-500">
                      No users match the current filters.
                    </td>
                  </tr>
                )}

                {filteredStudents.slice(start,start+pageSize).map((student) => (
                  <tr key={student.profile.id} className="hover:bg-slate-50">
                    <td className="px-3 py-3">
                      {student.profile.role==='student' && student.profile.school_id &&
                        <input type="checkbox" aria-label={'Select '+(student.profile.full_name || 'student')}
                          checked={selected.has(student.profile.id)}
                          onChange={event=>{
                            const next = new Set(selected);
                            if(event.target.checked) next.add(student.profile.id);
                            else next.delete(student.profile.id);
                            setSelected(next);
                          }} />}
                    </td>
                    <td className="px-4 py-3">
                      {student.profile.role === 'student' ? (
                        <Link
                          to={`/students/${student.profile.id}`}
                          className="font-medium text-blue-600 hover:underline"
                        >
                          {student.profile.full_name}
                        </Link>
                      ) : (
                        <div className="font-medium text-slate-900">{student.profile.full_name}</div>
                      )}
                      {student.profile.specialization_interest && (
                        <div className="text-xs text-slate-400">{student.profile.specialization_interest}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-600">Year {student.profile.study_year}</td>
                    <td className="px-4 py-3">
                      {isSuper ? (
                        <select
                          value={student.profile.role}
                          onChange={(event) =>
                            handleRoleChange(student.profile.id, event.target.value as ProfileRow['role'])
                          }
                          className="rounded-md border border-slate-200 px-2 py-1 text-xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500 disabled:opacity-60"
                          disabled={roleUpdating.has(student.profile.id)}
                        >
                          {ROLE_OPTIONS.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-xs font-medium text-slate-600">
                          {student.profile.role === 'test_user' ? 'Test User' : 'Student'}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-600">{student.activeCount}</td>
                    <td className="px-4 py-3 text-sm text-slate-600">{student.completedCount}</td>
                    <td className="px-4 py-3 text-sm font-semibold text-slate-900">
                      {student.averageScore !== null ? student.averageScore.toFixed(2) : '—'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="flex gap-2 justify-end">
                        {student.profile.role === 'student' && (
                          <Link
                            to={`/students/${student.profile.id}`}
                            className="rounded-md border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-100"
                          >
                            View Assignments
                          </Link>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredStudents.length > 0 && <nav aria-label="Student pages" className="mt-4 flex items-center gap-3 text-sm">
            <span className="mr-auto text-slate-600" aria-live="polite">{start+1}–{Math.min(start+pageSize,filteredStudents.length)} of {filteredStudents.length}</span>
            <button type="button" className="rounded border px-3 py-1 disabled:opacity-50" disabled={currentPage===0} onClick={() => setPage(currentPage-1)}>Previous</button>
            <button type="button" className="rounded border px-3 py-1 disabled:opacity-50" disabled={currentPage===last} onClick={() => setPage(currentPage+1)}>Next</button>
          </nav>}
        </section>
        </>}
      </div>
    </AdminLayout>
  );
}
