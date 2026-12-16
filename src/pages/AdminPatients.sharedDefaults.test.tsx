import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Deferred = { args: Record<string, unknown>; resolve: (v: { data: unknown; error: unknown }) => void };

const demo = vi.hoisted(() => ({
  auth: {
    user: { id: 'synthetic-admin' },
    profile: { role: 'super_admin', school_id: null as string | null },
    activeSchoolId: 'school-a' as string | null,
  },
  calls: [] as Deferred[],
  writes: [] as string[],
}));

vi.mock('../stores/authStore', () => ({ useAuthStore: () => ({ ...demo.auth, profile: { id: demo.auth.user.id, ...demo.auth.profile } }) }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../hooks/useSchools', () => ({
  useSchools: () => ({
    schools: ['a', 'b', 'c'].map(key => ({ id: 'school-' + key, name: 'School ' + key, slug: key })),
    loading: false, error: null, retry: vi.fn(),
  }),
  getSchoolDisplayName: (school: { name: string }) => school.name,
}));
vi.mock('../lib/supabase', () => ({
  supabase: {
    rpc: (_fn: string, args: Record<string, unknown>) =>
      new Promise((resolve) => {
        demo.calls.push({ args, resolve });
      }),
    from: (table: string) => {
      const q = {
        update: () => {
          demo.writes.push(`update:${table}`);
          return q;
        },
        insert: () => {
          demo.writes.push(`insert:${table}`);
          return q;
        },
        eq: () => q,
        is: () => q,
        then: (resolve: (r: unknown) => void) => resolve({ data: null, count: 1, error: null }),
      };
      return q;
    },
  },
}));

import { MemoryRouter } from 'react-router-dom';
import PatientDirectory from './AdminPatients';
function AdminPatients() {
  return <MemoryRouter><PatientDirectory /></MemoryRouter>;
}

const patient = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  first_name: id,
  last_name: `Last-${id}`,
  mrn: `MRN-${id}`,
  date_of_birth: '1990-01-01',
  gender: 'Other',
  allergies: [],
  school_id: 'school-a',
  access: 'owned',
  editable: true,
  default_all_schools: false,
  room_labels: [],
  ...over,
});

const schoolARows = [
  patient('owned-a', { room_labels: ['201'] }),
  patient('ld-shared', {
    school_id: 'school-z',
    access: 'shared',
    editable: false,
    default_all_schools: true,
    room_labels: ['L&D 04 A', 'L&D 04 B', 'L&D 04 C'],
  }),
  patient('ownerless', { school_id: null, access: 'shared', editable: false, default_all_schools: true, room_labels: ['ED 20'] }),
];

const lastCall = () => demo.calls[demo.calls.length - 1];
const resolveCall = async (call: Deferred, data: unknown, error: unknown = null) => {
  await act(async () => {
    call.resolve({ data, error });
  });
};
const rows = () => screen.queryAllByTestId('admin-patient-row');

beforeEach(() => {
  demo.calls.length = 0;
  demo.writes.length = 0;
  demo.auth.profile = { role: 'super_admin', school_id: null };
  demo.auth.activeSchoolId = 'school-a';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('Admin > Patients shared default cases', () => {
  it('shows owned rows editable and shared rows read-only with room labels and the default badge', async () => {
    render(<AdminPatients />);
    expect(lastCall().args).toEqual({ p_school_id: 'school-a' });
    await resolveCall(lastCall(), schoolARows);

    expect(rows()).toHaveLength(3);
    const owned = rows().find((r) => r.textContent?.includes('Last-owned-a'))!;
    expect(within(owned).getByRole('button', { name: /Edit/ })).toBeInTheDocument();
    expect(within(owned).queryByText('Default · All schools')).toBeNull();

    const ld = rows().find((r) => r.textContent?.includes('Last-ld-shared'))!;
    expect(ld).toHaveAttribute('data-access', 'shared');
    expect(within(ld).getByText('Default · All schools')).toBeInTheDocument();
    expect(within(ld).getByText('L&D 04 A/B/C')).toBeInTheDocument();
    expect(within(ld).queryByRole('button', { name: /Edit|Delete/ })).toBeNull();
    expect(within(ld).getByText('Read-only')).toHaveAttribute('title', expect.stringMatching(/Read-only here/));

    const ownerless = rows().find((r) => r.textContent?.includes('Last-ownerless'))!;
    expect(within(ownerless).queryByRole('button', { name: /Edit|Delete/ })).toBeNull();
    expect(demo.writes).toEqual([]);
  });

  it('school admins are scoped to their own school and get no row actions', async () => {
    demo.auth.profile = { role: 'school_admin', school_id: 'school-b' };
    demo.auth.activeSchoolId = 'school-a'; // must be ignored for school admins
    render(<AdminPatients />);
    expect(lastCall().args).toEqual({ p_school_id: 'school-b' });
    await resolveCall(lastCall(), [patient('owned-b', { school_id: 'school-b', editable: false })]);
    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull();
  });

  it('switching school clears edit state and stale rows, and ignores the late response of the old school', async () => {
    const view = render(<AdminPatients />);
    const first = lastCall();
    await resolveCall(first, schoolARows);
    fireEvent.click(within(rows()[0]).getByRole('button', { name: /Edit/ }));
    expect(screen.getByRole('heading', { name: 'Edit Patient' })).toBeInTheDocument();

    // Switch to the brand-new school C.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel edit' }));
    demo.auth.activeSchoolId = 'school-c';
    view.rerender(<AdminPatients />);
    const toC = lastCall();
    expect(toC.args).toEqual({ p_school_id: 'school-c' });
    expect(screen.getByRole('heading', { name: 'Create Patient' })).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
    expect(screen.getByText('Loading patients...')).toBeInTheDocument();

    // Switch back to A, then C again; resolve the A response LAST: it must not replace C's rows.
    demo.auth.activeSchoolId = 'school-a';
    view.rerender(<AdminPatients />);
    const backToA = lastCall();
    demo.auth.activeSchoolId = 'school-c';
    view.rerender(<AdminPatients />);
    const latestC = lastCall();
    await resolveCall(latestC, [schoolARows[1]]);
    await resolveCall(backToA, schoolARows);
    await resolveCall(toC, []);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveAttribute('data-access', 'shared');
  });

  it('a school switch while editing discards the edit form', async () => {
    const view = render(<AdminPatients />);
    await resolveCall(lastCall(), schoolARows);
    fireEvent.click(within(rows()[0]).getByRole('button', { name: /Edit/ }));
    expect(screen.getByDisplayValue('owned-a')).toBeInTheDocument();
    demo.auth.activeSchoolId = 'school-b';
    view.rerender(<AdminPatients />);
    expect(screen.getByRole('heading', { name: 'Create Patient' })).toBeInTheDocument();
    expect(screen.queryByDisplayValue('owned-a')).toBeNull();
  });

  it('an error clears the previous rows instead of leaving them displayed as current', async () => {
    const view = render(<AdminPatients />);
    await resolveCall(lastCall(), schoolARows);
    expect(rows()).toHaveLength(3);
    demo.auth.activeSchoolId = 'school-b';
    view.rerender(<AdminPatients />);
    await resolveCall(lastCall(), null, { message: 'boom', code: 'XX000' });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to load patients');
    expect(rows()).toHaveLength(0);

    // Retry recovers.
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await resolveCall(lastCall(), [schoolARows[2]]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(rows()).toHaveLength(1);
  });

  it('a server scope refusal shows the error state with no rows', async () => {
    demo.auth.profile = { role: 'school_admin', school_id: 'school-b' };
    render(<AdminPatients />);
    await resolveCall(lastCall(), null, { message: 'ADMIN_PATIENTS_SCHOOL_FORBIDDEN', code: '42501' });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(rows()).toHaveLength(0);
  });

  it('an unscoped super admin keeps the legacy all-patients view with actions', async () => {
    demo.auth.activeSchoolId = null;
    render(<AdminPatients />);
    expect(lastCall().args).toEqual({ p_school_id: null });
    await resolveCall(lastCall(), [patient('legacy', { access: 'all', school_id: null })]);
    expect(within(rows()[0]).getByRole('button', { name: /Edit/ })).toBeInTheDocument();
    expect(within(rows()[0]).queryByText('Default · All schools')).toBeNull();
  });

  it('editing an owned row never sends school_id (no ownership move)', async () => {
    const sent: unknown[] = [];
    const { supabase } = await import('../lib/supabase');
    const realFrom = supabase.from;
    (supabase as unknown as { from: unknown }).from = (table: string) => {
      const q = realFrom(table as never) as unknown as Record<string, unknown>;
      return {
        ...q,
        update: (payload: unknown) => {
          sent.push(payload);
          return (q.update as () => unknown)();
        },
      };
    };
    try {
      render(<AdminPatients />);
      await resolveCall(lastCall(), schoolARows);
      fireEvent.click(within(rows()[0]).getByRole('button', { name: /Edit/ }));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Update patient' }));
      });
      expect(sent).toHaveLength(1);
      expect(sent[0]).not.toHaveProperty('school_id');
    } finally {
      (supabase as unknown as { from: unknown }).from = realFrom;
    }
  });
});
