import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// PR 93 item 17: a TEACHING CHART (rooms.patient_id of any room) is read-only for every role except
// Super Admin, including the owning school's admin and charts shared by several L&D stage rooms.
// Unlinked patients keep today's behaviour. Synthetic rows only.

type Row = Record<string, unknown>;

const demo = vi.hoisted(() => ({
  auth: {
    user: { id: 'synthetic-admin' },
    profile: { role: 'super_admin', school_id: null as string | null },
    activeSchoolId: 'school-a' as string | null,
  },
  rows: [] as Row[],
  linked: [] as string[] | null,
  rpcCalls: [] as string[],
  updates: [] as Row[],
  writeError: null as { message: string; code: string } | null,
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
    rpc: (fn: string, args: Record<string, unknown>) => {
      demo.rpcCalls.push(fn);
      if (fn === 'delete_simulation_patient') {
        const source = demo.rows.find(p => p.id === args.p_patient_id);
        return Promise.resolve({ data: args.p_confirmation
          ? {result:'deleted'}
          : {...source, result:'eligible', room_count:1, confirmation:'a'.repeat(32)}, error:null });
      }
      if (fn === 'patient_teaching_chart_ids') {
        return Promise.resolve(
          demo.linked ? { data: demo.linked, error: null } : { data: null, error: { message: 'function not found', code: 'PGRST202' } },
        );
      }
      return Promise.resolve({ data: demo.rows, error: null });
    },
    from: () => {
      const q = {
        update: (body: Row) => {
          demo.updates.push(body);
          return q;
        },
        insert: () => q,
        eq: () => q,
        is: () => q,
        then: (resolve: (r: unknown) => void) => resolve({ data: null, count: 1, error: demo.writeError }),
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

const row = (id: string, over: Row = {}): Row => ({
  id,
  first_name: id,
  last_name: `Last-${id}`,
  mrn: `MRN-${id}`,
  date_of_birth: '1990-01-01',
  gender: 'Other',
  allergies: [],
  school_id: demo.auth.profile.school_id ?? 'school-a',
  access: 'owned',
  editable: false,
  default_all_schools: false,
  room_labels: [],
  ...over,
});

const ROWS = (editable: boolean) => [
  row('owned-linked', { editable, room_labels: ['301'] }),
  row('owned-unlinked', { editable }),
  // Linked only by an archived room: the list shows no room, the server helper reports the link.
  row('owned-archived-link', { editable }),
  row('ld-shared', {
    school_id: 'school-z',
    access: 'shared',
    default_all_schools: true,
    room_labels: ['L&D 04 A', 'L&D 04 B', 'L&D 04 C'],
  }),
];

const as = (role: string, school: string | null) => {
  demo.auth.profile = { role, school_id: school };
  demo.auth.activeSchoolId = role === 'super_admin' ? 'school-a' : null;
};

const rowFor = (id: string) =>
  screen.getAllByTestId('admin-patient-row').find((r) => (r.textContent ?? '').includes(`Last-${id}, ${id}`))!;

const renderList = async () => {
  render(<AdminPatients />);
  await waitFor(() => expect(screen.getAllByTestId('admin-patient-row')).toHaveLength(4));
  await waitFor(() => expect(rowFor('owned-archived-link')).toHaveAttribute('data-teaching-chart', 'true'));
};

beforeEach(() => {
  demo.linked = ['owned-linked', 'owned-archived-link', 'ld-shared'];
  demo.rpcCalls = [];
  demo.updates = [];
  demo.writeError = null;
  window.confirm = vi.fn(() => true);
  window.alert = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe.each([
  ['school admin A (owning school)', 'school_admin', 'school-a'],
  ['school admin B (other school)', 'school_admin', 'school-b'],
])('%s: teaching charts are read-only', (_label, role, school) => {
  beforeEach(() => {
    as(role, school);
    demo.rows = ROWS(false);
  });

  it('withholds the list if an owned row belongs to another school', async () => {
    demo.rows[0].school_id = 'school-z';
    render(<AdminPatients />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByTestId('admin-patient-row')).not.toBeInTheDocument();
    expect(demo.rpcCalls).not.toContain('patient_teaching_chart_ids');
  });

  it('owned linked chart and the archived-only link are labelled Teaching chart + Read-only; no Edit/Delete', async () => {
    await renderList();
    for (const id of ['owned-linked', 'owned-archived-link']) {
      const r = rowFor(id);
      expect(within(r).getByTestId('teaching-chart-badge')).toHaveTextContent('Teaching chart');
      expect(within(r).getByTestId('teaching-chart-read-only')).toHaveTextContent('Read-only');
    }
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument();
  });

  it('shared L&D chart (one chart, three stage rooms) is read-only and grouped', async () => {
    await renderList();
    const r = rowFor('ld-shared');
    expect(r).toHaveTextContent('L&D 04 A/B/C');
    expect(within(r).getByTestId('teaching-chart-badge')).toBeInTheDocument();
    expect(within(r).getByLabelText(/^Read-only:/)).toBeInTheDocument();
  });

  it('owned UNLINKED patient keeps today\'s behaviour (no teaching label)', async () => {
    await renderList();
    const r = rowFor('owned-unlinked');
    expect(r).toHaveAttribute('data-teaching-chart', 'false');
    expect(within(r).queryByTestId('teaching-chart-badge')).not.toBeInTheDocument();
    expect(within(r).queryByTestId('teaching-chart-read-only')).not.toBeInTheDocument();
  });

  it('fails closed on a malformed editable:true payload for a linked chart', async () => {
    demo.rows = ROWS(true);
    await renderList();
    expect(screen.queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
    expect(within(rowFor('owned-linked')).getByTestId('teaching-chart-read-only')).toBeInTheDocument();
  });
});

describe('Super Admin: unchanged editing', () => {
  beforeEach(() => {
    as('super_admin', null);
    demo.rows = ROWS(true).map((r) => (r.access === 'shared' ? r : { ...r, editable: true }));
  });

  it('can still edit a linked chart (six-field payload) and sees the label without a lock', async () => {
    await renderList();
    const r = rowFor('owned-linked');
    expect(within(r).getByTestId('teaching-chart-badge')).toBeInTheDocument();
    expect(within(r).queryByTestId('teaching-chart-read-only')).not.toBeInTheDocument();
    fireEvent.click(within(r).getByRole('button', { name: /edit/i }));
    fireEvent.click(screen.getByRole('button', { name: /update patient|save/i }));
    await waitFor(() => expect(demo.updates).toHaveLength(1));
    expect(Object.keys(demo.updates[0]).sort()).toEqual(
      ['allergies', 'date_of_birth', 'first_name', 'gender', 'last_name', 'mrn'],
    );
  });

  it('Edit/Delete stay on unlinked and archived-linked owned rows; shared row stays read-only', async () => {
    await renderList();
    for (const id of ['owned-unlinked', 'owned-archived-link']) {
      expect(within(rowFor(id)).getByRole('button', { name: /edit/i })).toBeInTheDocument();
      expect(within(rowFor(id)).getByRole('button', { name: /delete/i })).toBeInTheDocument();
    }
    expect(within(rowFor('ld-shared')).queryByRole('button', { name: /edit/i })).not.toBeInTheDocument();
  });

  it('previews the exact chart and warns before the guarded unlink', async () => {
    await renderList();
    fireEvent.click(within(rowFor('owned-linked')).getByRole('button', { name: /delete/i }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalled());
    expect(String((window.confirm as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0])).toMatch(/teaching chart.*every room/i);
    await waitFor(() => expect(demo.rpcCalls.filter(name => name === 'delete_simulation_patient')).toHaveLength(2));
    expect(demo.updates).toEqual([]);
  });

  it('shows a clear message when the server refuses a teaching-chart write', async () => {
    await renderList();
    demo.writeError = { message: 'TEACHING_CHART_READ_ONLY: this patient is a teaching chart', code: '42501' };
    fireEvent.click(within(rowFor('owned-linked')).getByRole('button', { name: /edit/i }));
    fireEvent.click(screen.getByRole('button', { name: /update patient|save/i }));
    expect(await screen.findByText(/teaching chart linked to a case room/i)).toBeInTheDocument();
  });
});

describe('server helper unavailable (migration not applied yet)', () => {
  it('falls back to visible rooms: linked row still labelled, unlinked row not', async () => {
    as('school_admin', 'school-a');
    demo.rows = ROWS(false);
    demo.linked = null;
    render(<AdminPatients />);
    await waitFor(() => expect(screen.getAllByTestId('admin-patient-row')).toHaveLength(4));
    await waitFor(() => expect(demo.rpcCalls).toContain('patient_teaching_chart_ids'));
    expect(rowFor('owned-linked')).toHaveAttribute('data-teaching-chart', 'true');
    expect(rowFor('owned-unlinked')).toHaveAttribute('data-teaching-chart', 'false');
  });
});
