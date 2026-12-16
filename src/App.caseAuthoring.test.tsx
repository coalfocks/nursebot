import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Item 16: teaching-content authoring (Case Builder) is Super Admin only, including by DIRECT LINK.
// School viewing, own-student assignment and learner routes are unchanged. Synthetic roles only.
const fixture = vi.hoisted(() => ({
  auth: {
    user: { id: 'syn-user' } as { id: string } | null,
    loading: false,
    loadUser: () => undefined,
    profile: { id: 'syn-user', role: 'school_admin', school_id: 'syn-school-a' } as Record<string, unknown> | null,
    activeSchoolId: null as string | null,
  },
}));

const { stub } = vi.hoisted(() => ({ stub: (name: string) => ({ default: () => <p>{`page:${name}`}</p> }) }));
vi.mock('./stores/authStore', () => ({ useAuthStore: () => fixture.auth }));
vi.mock('./components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('./components/FeedbackProcessor', () => ({ default: () => null }));
vi.mock('./components/ErrorBoundary', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('./components/StudentLearningGate', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('./components/learning/PracticeAttemptRoute', () => ({ default: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('./pages/admin', () => stub('legacy-admin'));
vi.mock('./pages/Login', () => stub('login'));
vi.mock('./pages/Register', () => stub('register'));
vi.mock('./pages/ForgotPassword', () => stub('forgot'));
vi.mock('./pages/ResetPassword', () => stub('reset'));
vi.mock('./pages/ProfileSettings', () => stub('profile'));
vi.mock('./pages/MyCases', () => stub('my-cases'));
vi.mock('./pages/AdminStudents', () => stub('admin-students'));
vi.mock('./pages/AdminStudentCases', () => stub('admin-student-cases'));
vi.mock('./pages/AdminDashboard', () => stub('dashboard'));
vi.mock('./pages/CaseManager', () => stub('case-manager'));
vi.mock('./pages/RoomManagement', () => stub('room-management'));
vi.mock('./pages/AssignmentView', () => stub('assignment-view'));
vi.mock('./pages/AssignmentDebrief', () => stub('debrief'));
vi.mock('./pages/Landing', () => stub('landing'));
vi.mock('./pages/AssignmentManager', () => stub('assignment-manager'));
vi.mock('./pages/EmrDashboard', () => stub('emr'));
vi.mock('./pages/CaseBuilder', () => stub('case-builder-editor'));
vi.mock('./pages/AdminPatients', () => stub('admin-patients'));
vi.mock('./pages/TestRooms', () => stub('test-rooms'));
vi.mock('./pages/SuperAdminPortal', () => stub('superadmin-portal'));
vi.mock('./pages/DataDownload', () => stub('data-download'));
vi.mock('./pages/About', () => stub('about'));
vi.mock('./pages/AdminWalkthroughVideos', () => ({ ...stub('walkthrough-admin'), AdminOnboarding: () => null, CourseEditor: () => null }));
vi.mock('./pages/StudentWalkthroughVideos', () => stub('walkthrough-student'));
vi.mock('./pages/AdminAnalytics', () => stub('analytics'));
vi.mock('./pages/AdminUsers', () => stub('admin-users'));
vi.mock('./pages/SuperAdminMonitoring', () => stub('monitoring'));

import App from './App';

const roles = {
  schoolAdminOwning: { id: 'syn-admin-a', role: 'school_admin', school_id: 'syn-school-a' },
  schoolAdminOther: { id: 'syn-admin-b', role: 'school_admin', school_id: 'syn-school-b' },
  superAdmin: { id: 'syn-super', role: 'super_admin', school_id: null },
  student: { id: 'syn-learner', role: 'student', school_id: 'syn-school-a' },
  testUser: { id: 'syn-tester', role: 'test_user', school_id: 'syn-school-a' },
} as const;

const visit = async (path: string, profile: Record<string, unknown>) => {
  fixture.auth.profile = profile;
  fixture.auth.user = { id: String(profile.id) };
  window.history.pushState({}, '', path);
  let view: ReturnType<typeof render> | undefined;
  await act(async () => { view = render(<App />); });
  return view!;
};

beforeEach(() => {
  window.history.pushState({}, '', '/');
});

describe('Case Builder direct link (/admin/case-builder)', () => {
  it.each([
    ['school admin of the OWNING school', roles.schoolAdminOwning],
    ['school admin of another school', roles.schoolAdminOther],
  ])('is blocked with a read-only view for a %s', async (_label, profile) => {
    await visit('/admin/case-builder', profile);
    expect(screen.queryByText('page:case-builder-editor')).not.toBeInTheDocument();
    expect(screen.getByTestId('case-authoring-blocked')).toHaveTextContent(/Case Builder/);
    expect(screen.getByTestId('case-read-only-notice')).toBeInTheDocument();
    // The way back to what they CAN do (assign to own students) is offered.
    expect(screen.getByRole('link', { name: 'Go to Assignments' })).toHaveAttribute('href', '/admin/assignments');
  });

  it('opens the editor for Super Admin', async () => {
    await visit('/admin/case-builder', roles.superAdmin);
    expect(screen.getByText('page:case-builder-editor')).toBeInTheDocument();
    expect(screen.queryByTestId('case-authoring-blocked')).not.toBeInTheDocument();
  });

  it.each([['student', roles.student], ['test user', roles.testUser]])('never shows the editor to a %s', async (_label, profile) => {
    await visit('/admin/case-builder', profile);
    expect(screen.queryByText('page:case-builder-editor')).not.toBeInTheDocument();
  });
});

describe('school viewing and own-student assignment routes stay open', () => {
  it.each([
    ['/admin/assignments', 'page:assignment-manager'],
    ['/admin/rooms', 'page:room-management'],
    ['/admin/patients', 'page:admin-patients'],
    ['/emr', 'page:emr'],
    // /cases/:caseId/manage is grading of the admin's own students (case_feedback + assignment status), not
    // case authoring: it reads the case and never writes teaching content, so it stays open.
    ['/cases/syn-case/manage', 'page:case-manager'],
  ])('school admin can still open %s', async (path, text) => {
    await visit(path, roles.schoolAdminOwning);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('learner simulation routes are unchanged', async () => {
    await visit('/assignment/syn-assignment', roles.student);
    expect(screen.getByText('page:assignment-view')).toBeInTheDocument();
  });
});

describe('EMR patient management', () => {
  it.each([roles.schoolAdminOwning, roles.superAdmin])('keeps the old bookmark and opens the EMR directory for $role', async (profile) => {
    await visit('/admin/patients', profile);
    expect(window.location.pathname).toBe('/ehr/patients');
    expect(screen.getByText('page:admin-patients')).toBeInTheDocument();
  });
  it.each([roles.student, roles.testUser])('denies patient administration to $role even with a direct link', async (profile) => {
    await visit('/ehr/patients', profile);
    expect(screen.queryByText('page:admin-patients')).toBeNull();
    expect(window.location.pathname).toBe('/dashboard');
  });
});
