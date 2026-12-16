import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Loader2, FileText, GraduationCap, School, TrendingUp, Users } from 'lucide-react';
import AdminLayout from '../components/admin/AdminLayout';
import { useAuthStore } from '../stores/authStore';
import { supabase } from '../lib/supabase';
import StudentDashboard from './StudentDashboard';
import TestRooms from './TestRooms';
import { fetchCohortAttempts, type AnalyticsFetchClient } from '../lib/analyticsFetch';
import { ANALYTICS_PATH, DEFAULT_ANALYTICS_SCOPE, serializeAnalyticsScope } from '../lib/analyticsScope';
import SchoolScopeSelector from '../components/admin/SchoolScopeSelector';
import { hasAdminAccess, isSuperAdmin, isTestUser } from '../lib/roles';
import { computeCohortMetrics, isAssessed, type CohortMetrics } from '../lib/analyticsMetrics';

type DashboardStats = {
  studentCount: number;
  activeRoomCount: number;
  adminCount: number;
  averageScore: number | null;
  cohortMetrics: CohortMetrics;
};

type DashboardResult = { key: string } & (
  { stats: DashboardStats; error?: never } | { error: string; stats?: never }
);

function verifiedCount(result: { count: number | null; error: unknown }) {
  if (result.error) throw result.error;
  if (result.count == null) throw new Error('Dashboard totals could not be verified. Please retry.');
  return result.count;
}

const formatDayPartGreeting = () => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
};

export default function AdminDashboard() {
  const navigate = useNavigate();
  const { user, profile, activeSchoolId } = useAuthStore();
  const hasAdmin = hasAdminAccess(profile);
  const isTester = isTestUser(profile);
  const superAdmin = isSuperAdmin(profile);
  const scopedSchoolId = superAdmin ? activeSchoolId : profile?.school_id ?? null;
  const [revision, reload] = useState(0);
  const [result, setResult] = useState<DashboardResult | null>(null);
  const userId = user?.id;
  const key = JSON.stringify([userId, profile?.role, scopedSchoolId, revision]);
  const current = result?.key === key ? result : null;
  const stats = current?.stats;
  const error = current?.error;

  useEffect(() => {
    if (!userId || !hasAdmin) return;
    if (!superAdmin && !scopedSchoolId) {
      setResult({ key, error: 'Your account needs a school before you can view this dashboard.' });
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const loadDashboard = async () => {
      try {
        const countProfiles = (roles: string[]) => {
          let query = supabase.from('profiles').select('id', { count: 'exact', head: true }).in('role', roles);
          if (scopedSchoolId) query = query.eq('school_id', scopedSchoolId);
          return query.abortSignal(signal);
        };
        let rooms = supabase.from('rooms').select('id', { count: 'exact', head: true }).eq('is_active', true);
        if (scopedSchoolId) {
          rooms = rooms.or(`school_id.eq.${scopedSchoolId},available_school_ids.cs.{${scopedSchoolId}},available_school_ids.eq.{}`);
        }
        const [students, admins, roomCount, rows] = await Promise.all([
          countProfiles(['student']),
          countProfiles(['school_admin', 'super_admin']),
          rooms.abortSignal(signal),
          fetchCohortAttempts(supabase as unknown as AnalyticsFetchClient, scopedSchoolId, signal),
        ]);
        if (signal.aborted) return;

        const assignments = rows.map(row => ({
          id: row.id, status: row.status, feedbackStatus: row.feedback_status,
          studentId: row.student_id, communicationScore: row.communication_score,
          mdmScore: row.mdm_score, overallScore: row.grade,
        }));
        const learners = new Set(assignments.map(row => row.studentId).filter(Boolean));
        const cohortMetrics = computeCohortMetrics(assignments, learners.size);
        const scores = assignments.filter(isAssessed)
          .flatMap(row => [row.communicationScore, row.mdmScore])
          .filter((value): value is number => Number.isFinite(value));
        const averageScore = scores.length
          ? Number((scores.reduce((sum, value) => sum + value, 0) / scores.length).toFixed(1))
          : null;
        setResult({ key, stats: {
          studentCount: verifiedCount(students),
          adminCount: verifiedCount(admins),
          activeRoomCount: verifiedCount(roomCount),
          averageScore,
          cohortMetrics,
        } });
      } catch (err) {
        if (signal.aborted) return;
        setResult({ key, error: err instanceof Error && err.message ? err.message : 'Unable to load dashboard data.' });
      }
    };
    void loadDashboard();
    return () => controller.abort();
  }, [userId, hasAdmin, superAdmin, scopedSchoolId, key]);

  const firstName = useMemo(() => {
    if (!profile?.full_name) return 'there';
    const [first] = profile.full_name.split(' ');
    return first || 'there';
  }, [profile?.full_name]);

  const params = serializeAnalyticsScope(
    { ...DEFAULT_ANALYTICS_SCOPE, focus: 'waiting' }, superAdmin ? scopedSchoolId ?? 'all' : null,
  );
  const metrics = stats?.cohortMetrics;

  if (!hasAdmin) {
    return isTester ? <TestRooms /> : <StudentDashboard />;
  }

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
                All dates · Test and sandbox attempts excluded
              </p>
              {metrics && (
                <div className="mt-4 flex flex-wrap items-center gap-4 text-sm">
                  <span>Unfinished assignments <strong>{metrics.eligibleAssignments - metrics.completedAssignments}</strong></span>
                  <Link className="font-semibold text-blue-700 underline" to={`${ANALYTICS_PATH}?${params}`}>
                    Review outstanding feedback ({metrics.completedAssignments - metrics.assessedAssignments})
                  </Link>
                </div>
              )}
            </section>
          </div>
          <SchoolScopeSelector className="w-full sm:w-60" label="Viewing" />
        </div>

            {error ? (
              <div role="alert" className="mt-6 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">
                <p>{error}</p>
                <button type="button" onClick={() => reload(value => value + 1)} className="mt-2 font-semibold underline">Retry dashboard</button>
              </div>
            ) : !stats ? (
              <div role="status" className="flex h-[50vh] items-center justify-center gap-2">
                <Loader2 aria-hidden="true" className="h-6 w-6 animate-spin text-blue-600" /> Loading dashboard…
              </div>
            ) : (
              <div className="mt-6 space-y-6">
                <section className="grid gap-4 md:grid-cols-2 xl:grid-cols-5">
                  {[{
                    title: 'Total Students',
                    value: stats.studentCount,
                    description: 'Students on the roster',
                    icon: GraduationCap,
                    accent: 'bg-blue-100 text-blue-600',
                  }, {
                    title: 'Case Assignments',
                    value: stats.cohortMetrics.eligibleAssignments,
                    description: `${stats.cohortMetrics.completedAssignments} completed`,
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
                    description: 'Active rooms in this scope',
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
                        Participation counts learners who started a case among those with attempts in this scope.
                      </p>
                    </div>
                    <p className="text-xs text-slate-500">Scores from saved feedback</p>
                  </div>
                  <div className="mt-5 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                    {[
                      {
                        label: 'Completion',
                        value: stats.cohortMetrics.completionRate,
                        detail: `${stats.cohortMetrics.completedAssignments}/${stats.cohortMetrics.eligibleAssignments} opportunities`,
                      },
                      {
                        label: 'Assessment coverage',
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
                        value: stats.cohortMetrics.completedAssignments - stats.cohortMetrics.assessedAssignments,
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
                        title: superAdmin ? 'Manage rooms' : 'View rooms',
                        description: superAdmin ? 'Edit teaching cases and room availability' : 'Browse cases available to your school',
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
