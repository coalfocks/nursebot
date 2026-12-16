import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Loader2, FileText, GraduationCap, School, TrendingUp, Users } from 'lucide-react';
import AdminLayout from '../components/admin/AdminLayout';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import StudentDashboard from './StudentDashboard';
import TestRooms from './TestRooms';
import { DEFAULT_ANALYTICS_SCOPE, serializeAnalyticsScope } from '../lib/analyticsScope';
import { assignedLearnerCount, readOverviewAttempts } from '../lib/classroomAttempts';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import { hasAdminAccess, isSuperAdmin, isTestUser } from '../lib/roles';
import { computeCohortMetrics, type AnalyticsAssignment, type CohortMetrics } from '../lib/analyticsMetrics';

type DashboardStats = {
  studentCount: number;
  assignmentCount: number;
  completedAssignments: number;
  activeRoomCount: number;
  adminCount: number;
  averageScore: number | null;
  cohortMetrics: CohortMetrics;
};

const initialStats: DashboardStats = {
  studentCount: 0,
  assignmentCount: 0,
  completedAssignments: 0,
  activeRoomCount: 0,
  adminCount: 0,
  averageScore: null,
  cohortMetrics: computeCohortMetrics([], 0),
};

const formatDayPartGreeting = () => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
};

export default function AdminDashboard() {
  const { user, profile, activeSchoolId } = useAuthStore();
  if (!hasAdminAccess(profile)) return isTestUser(profile) ? <TestRooms /> : <StudentDashboard />;
  const schoolId = isSuperAdmin(profile) ? activeSchoolId : profile?.school_id;
  if (!user?.id || user.id !== profile?.id || (!isSuperAdmin(profile) && !schoolId)) {
    return <main role="alert">Sign in with a verified administrator account to view the overview.</main>;
  }
  return <ScopedOverview key={JSON.stringify([user.id, profile.role, schoolId])} scopedSchoolId={schoolId ?? null} />;
}

function ScopedOverview({ scopedSchoolId }: { scopedSchoolId: string | null }) {
  const navigate = useNavigate();
  const { profile } = useAuthStore();
  const [revision, setRevision] = useState(0);
  const [stats, setStats] = useState<DashboardStats>(initialStats);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const timeout = window.setTimeout(() => {
      controller.abort();
      setError('The overview took too long to load.');
      setLoading(false);
    }, 60000);

    const loadDashboard = async () => {
      setLoading(true);
      setError(null);
      try {
        let studentQuery = supabase
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .eq('role', 'student');
        if (scopedSchoolId) {
          studentQuery = studentQuery.eq('school_id', scopedSchoolId);
        }

        let adminQuery = supabase
          .from('profiles')
          .select('id', { count: 'exact', head: true })
          .in('role', ['school_admin', 'super_admin']);
        if (scopedSchoolId) {
          adminQuery = adminQuery.eq('school_id', scopedSchoolId);
        }

        let roomsQuery = supabase
          .from('rooms')
          .select('id', { count: 'exact', head: true })
          .eq('is_active', true);
        if (scopedSchoolId) {
          // Include rooms available to all schools (empty array)
          roomsQuery = roomsQuery.or(`school_id.eq.${scopedSchoolId},available_school_ids.cs.{${scopedSchoolId}},available_school_ids.cs.{}`);
        }

        const [studentResult, adminResult, assignmentRows, roomsResult] = await Promise.all([
          studentQuery.abortSignal(signal),
          adminQuery.abortSignal(signal),
          readOverviewAttempts(scopedSchoolId, signal),
          roomsQuery.abortSignal(signal),
        ]);

        if (signal.aborted) return;
        for (const result of [studentResult, adminResult, roomsResult]) {
          if (result.error || result.count == null) throw new Error('Incomplete directory count');
        }

        const cohortAssignments: AnalyticsAssignment[] = assignmentRows.map((row) => ({
          id: row.id,
          status: row.status,
          feedbackStatus: row.feedback_status,
          studentId: row.student_id,
          communicationScore: row.communication_score,
          mdmScore: row.mdm_score,
          overallScore: row.grade,
        }));
        const cohortMetrics = computeCohortMetrics(cohortAssignments, assignedLearnerCount(cohortAssignments));
        const scoreValues = assignmentRows
          .filter((row) => row.status === 'completed' && row.feedback_status === 'completed')
          .flatMap((row) => [row.communication_score, row.mdm_score])
          .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));

        const averageScore = scoreValues.length
          ? Number((scoreValues.reduce((sum, value) => sum + value, 0) / scoreValues.length).toFixed(1))
          : null;

        setStats({
          studentCount: studentResult.count ?? 0,
          adminCount: adminResult.count ?? 0,
          assignmentCount: cohortMetrics.eligibleAssignments,
          completedAssignments: cohortMetrics.completedAssignments,
          activeRoomCount: roomsResult.count ?? 0,
          averageScore,
          cohortMetrics,
        });

      } catch {
        if (!signal.aborted) {
          setError('Could not verify all overview totals for this selection.');
          setLoading(false);
          controller.abort();
        }
      } finally {
        window.clearTimeout(timeout);
        if (!signal.aborted) setLoading(false);
      }
    };

    void loadDashboard();
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [scopedSchoolId, revision]);

  const firstName = useMemo(() => {
    if (!profile?.full_name) return 'there';
    const [first] = profile.full_name.split(' ');
    return first || 'there';
  }, [profile?.full_name]);

  const waiting = stats.completedAssignments - stats.cohortMetrics.assessedAssignments;
  const reviewParams = serializeAnalyticsScope(
    { ...DEFAULT_ANALYTICS_SCOPE, focus: 'waiting' },
    isSuperAdmin(profile) ? scopedSchoolId ?? 'all' : null,
  );

  const outstandingAssignments = useMemo(() => {
    const { assignmentCount, completedAssignments } = stats;
    return Math.max(assignmentCount - completedAssignments, 0);
  }, [stats]);

  return (
    <AdminLayout>
      <div className="px-6 py-6 space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex-1">
          <section className="rounded-2xl border border-slate-200 bg-gradient-to-r from-blue-50 via-white to-white p-6 shadow-sm">
            <p className="text-sm font-semibold uppercase tracking-wide text-blue-600">Overview</p>
            <h2 className="mt-2 text-2xl font-semibold text-slate-900">
              {formatDayPartGreeting()}, {firstName}.
            </h2>
              <p className="mt-2 max-w-2xl text-sm text-slate-600">
                Keep tabs on student assignments, review automated feedback, and ensure every simulated room stays ready for practice.
              </p>
              <div className="mt-4 flex flex-wrap items-center gap-4 text-sm text-slate-600">
                <div>Open assignments <span className="font-semibold text-slate-900">{loading || error ? '—' : outstandingAssignments}</span></div>
                <div className="hidden sm:inline-block h-4 w-px bg-slate-200" aria-hidden="true" />
                <div>Active rooms <span className="font-semibold text-slate-900">{loading || error ? '—' : stats.activeRoomCount}</span></div>
              </div>
            </section>
          </div>
          <SchoolScopeSelector className="w-full sm:w-60" label="Viewing" />
        </div>

            {error ? (
              <div role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                {error}
                <button type="button" className="ml-2 font-semibold underline"
                  onClick={() => setRevision(value => value + 1)}>Retry overview</button>
              </div>
            ) : loading ? (
              <div role="status" className="flex h-[40vh] items-center justify-center gap-3 text-sm text-slate-600">
                <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
                Loading classroom totals…
              </div>
            ) : (
              <div className="mt-6 space-y-6">
                <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                  {[{
                    title: 'Total Students',
                    value: stats.studentCount,
                    description: 'Current student profiles',
                    icon: GraduationCap,
                    accent: 'bg-blue-100 text-blue-600',
                  }, {
                    title: 'Case Assignments',
                    value: stats.assignmentCount,
                    description: `${stats.completedAssignments} completed`,
                    icon: FileText,
                    accent: 'bg-emerald-100 text-emerald-600',
                  }, {
                    title: 'Average Score',
                    value: stats.averageScore ?? '—',
                    description: 'Current rubric scores only (0–5)',
                    icon: TrendingUp,
                    accent: 'bg-purple-100 text-purple-600',
                  }, {
                    title: 'Active Rooms',
                    value: stats.activeRoomCount,
                    description: 'Rooms available to assign',
                    icon: School,
                    accent: 'bg-amber-100 text-amber-600',
                  }, {
                    title: 'Admin Users',
                    value: stats.adminCount,
                    description: 'Team members with admin access',
                    icon: Users,
                    accent: 'bg-slate-200 text-slate-700',
                  }].map((card) => (
                    <article key={card.title} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
                      <div className="flex items-start justify-between">
                        <div>
                          <p className="text-sm font-medium text-slate-500">{card.title}</p>
                          <p className="mt-2 text-2xl font-semibold text-slate-900">{card.value}</p>
                        </div>
                        <span className={`flex h-10 w-10 items-center justify-center rounded-full ${card.accent}`}>
                          <card.icon className="h-5 w-5" />
                        </span>
                      </div>
                      <p className="mt-3 text-xs text-slate-500">{card.description}</p>
                    </article>
                  ))}
                </section>

                <section className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <h3 className="text-lg font-semibold text-slate-900">Cohort analytics</h3>
                      <p className="text-sm text-slate-500">
                        Classroom assignments only. Test accounts and sandbox attempts are excluded.
                      </p>
                    </div>
                    <Link className="text-sm font-semibold text-blue-700 hover:underline"
                      to={`/admin/analytics?${reviewParams}`}>
                      Review outstanding feedback ({waiting})
                    </Link>
                  </div>
                  <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    {[
                      {
                        label: 'Completion',
                        value: stats.cohortMetrics.completionRate,
                        detail: `${stats.cohortMetrics.completedAssignments}/${stats.cohortMetrics.eligibleAssignments} opportunities`,
                      },
                      {
                        label: 'Saved feedback',
                        value: stats.cohortMetrics.assessmentCoverageRate,
                        detail: `${stats.cohortMetrics.assessedAssignments}/${stats.cohortMetrics.completedAssignments} completed`,
                      },
                      {
                        label: 'Learners represented',
                        value: stats.cohortMetrics.participationRate,
                        detail: `${stats.cohortMetrics.participatingLearners}/${stats.cohortMetrics.eligibleLearners} learners`,
                      },
                      {
                        label: 'Feedback outstanding',
                        value: waiting,
                        detail: 'Completed attempts without saved feedback',
                        raw: true,
                      },
                    ].map((metric) => (
                      <article key={metric.label} className="rounded-lg border border-slate-100 bg-slate-50 p-4">
                        <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{metric.label}</p>
                        <p className="mt-2 text-2xl font-semibold text-slate-900">
                          {metric.raw ? metric.value ?? 0 : metric.value == null ? '—' : `${metric.value}%`}
                        </p>
                        <p className="mt-2 text-xs text-slate-500">{metric.detail}</p>
                      </article>
                    ))}
                  </div>
                </section>

                <section className="grid gap-6">
                  <article className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
                    <h3 className="text-lg font-semibold text-slate-900">Quick Actions</h3>
                    <p className="text-sm text-slate-500">Jump straight into common admin workflows</p>
                    <div className="mt-6 space-y-3">
                      {[{
                        title: 'Assign new cases',
                        description: 'Distribute scenarios to students or cohorts',
                        action: () => navigate('/admin/assignments'),
                      }, {
                        title: 'Manage rooms',
                        description: 'Update case details and upload new PDFs',
                        action: () => navigate('/admin/rooms'),
                      }, {
                        title: 'Update profile',
                        description: 'Adjust your contact details and preferences',
                        action: () => navigate('/profile'),
                      }].map((action) => (
                        <button
                          key={action.title}
                          type="button"
                          onClick={action.action}
                          className="block w-full rounded-lg border border-slate-200 px-4 py-3 text-left transition-colors hover:border-blue-200 hover:bg-blue-50"
                        >
                          <p className="text-sm font-semibold text-slate-900">{action.title}</p>
                          <p className="mt-1 text-xs text-slate-500">{action.description}</p>
                        </button>
                      ))}
                    </div>
                  </article>
                </section>
              </div>
            )}
      </div>
    </AdminLayout>
  );
}
