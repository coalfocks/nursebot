import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Regression tests for PR 93 extra QA: edit must not wipe encounter fields, DOB is a calendar
// date in every timezone, and shared rows show "Read-only" for every admin role.

type Row = Record<string, unknown>;

const demo = vi.hoisted(() => ({
  auth: {
    user: { id: 'synthetic-admin' },
    profile: { role: 'super_admin', school_id: null as string | null },
    activeSchoolId: 'school-a' as string | null,
  },
  rows: [] as Row[],
  // Mock backend table (one stored row per id, all columns).
  table: new Map<string, Row>(),
  updates: [] as Row[],
  inserts: [] as Row[],
  count: 1 as number | null,
  loseReply: false,
  reads: 0,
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
    rpc: (fn: string) => {
      if (fn === 'admin_list_school_patients') demo.reads++;
      return Promise.resolve({ data: demo.rows, error: null });
    },
    from: () => {
      let pending: Row | undefined;
      let countRequested = false;
      const filters = new Map<string, string | null>();
      const q = {
        update: (body: Row, options?: { count?: string }) => {
          countRequested = options?.count === 'exact';
          pending = body;
          demo.updates.push(body);
          return q;
        },
        insert: (body: Row[], options?: { count?: string }) => {
          countRequested = options?.count === 'exact';
          demo.inserts.push(...body);
          return q;
        },
        eq: (col: string, val: string) => { filters.set(col, val); return q; },
        is: (col: string, val: null) => { filters.set(col, val); return q; },
        then: (resolve: (r: unknown) => void, reject: (e: Error) => void) => {
          let count = demo.count;
          if (pending) {
            const matching = [...demo.table].filter(([, row]) =>
              [...filters].every(([column, value]) => (row[column] ?? null) === value));
            if (!matching.length) count = 0;
            if (count === 1) for (const [id, row] of matching) demo.table.set(id, { ...row, ...pending });
          }
          if (demo.loseReply) return reject(new Error('Connection lost'));
          resolve({ data: null, error: null, count: countRequested ? count : null });
        },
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

const listRow = (id: string, over: Row = {}): Row => ({
  id,
  first_name: id,
  last_name: `Last-${id}`,
  mrn: `MRN-${id}`,
  date_of_birth: '1990-01-01',
  gender: 'Female',
  allergies: ['latex'],
  school_id: 'school-a',
  access: 'owned',
  editable: true,
  default_all_schools: false,
  room_labels: ['201'],
  ...over,
});

const ENCOUNTER = {
  room_id: 'room-201',
  admission_date: '2026-12-01',
  service: 'Med-Surg',
  attending_physician: 'Dr Synthetic',
};

const SHARED = listRow('ld-shared', {
  school_id: 'school-z',
  access: 'shared',
  editable: false,
  default_all_schools: true,
  room_labels: ['L&D 04 A', 'L&D 04 B', 'L&D 04 C'],
});

const rowFor = (name: string) => screen.getAllByTestId('admin-patient-row').find((r) => r.textContent?.includes(name))!;
const renderLoaded = async () => {
  render(<AdminPatients />);
  await screen.findAllByTestId('admin-patient-row');
};
const field = (label: string) => screen.getByText(label).parentElement!.querySelector('input,select') as HTMLInputElement;

const ORIGINAL_TZ = process.env.TZ;
beforeEach(() => {
  demo.auth.profile = { role: 'super_admin', school_id: null };
  demo.auth.activeSchoolId = 'school-a';
  demo.rows = [listRow('owned-a'), SHARED];
  demo.table = new Map([['owned-a', { ...listRow('owned-a'), ...ENCOUNTER, notes: 'keep me' }]]);
  demo.updates.length = 0;
  demo.inserts.length = 0;
  demo.count = 1;
  demo.loseReply = false;
  demo.reads = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  process.env.TZ = ORIGINAL_TZ;
  vi.restoreAllMocks();
});

describe('Admin > Patients edit keeps non-form columns', () => {
  it('sends exactly the six form fields on update and the stored encounter fields survive', async () => {
    await renderLoaded();
    fireEvent.click(within(rowFor('Last-owned-a')).getByRole('button', { name: /Edit/ }));
    fireEvent.change(field('Last name'), { target: { value: 'Renamed' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update patient' }));
    });

    expect(demo.updates).toHaveLength(1);
    const body = demo.updates[0];
    expect(Object.keys(body).sort()).toEqual(['allergies', 'date_of_birth', 'first_name', 'gender', 'last_name', 'mrn']);
    for (const k of ['room_id', 'admission_date', 'service', 'attending_physician', 'school_id']) {
      expect(body).not.toHaveProperty(k);
    }
    expect(Object.values(body)).not.toContain(null);
    expect(body).toMatchObject({ last_name: 'Renamed', date_of_birth: '1990-01-01', gender: 'Female', allergies: ['latex'] });

    const stored = demo.table.get('owned-a')!;
    expect(stored).toMatchObject({ ...ENCOUNTER, notes: 'keep me', last_name: 'Renamed', date_of_birth: '1990-01-01' });
  });

  it('keeps CREATE behaviour: new chart in the scoped school, unlinked, encounter fields null', async () => {
    await renderLoaded();
    fireEvent.change(field('First name'), { target: { value: 'New' } });
    fireEvent.change(field('Last name'), { target: { value: 'Synthetic' } });
    fireEvent.change(field('Date of birth'), { target: { value: '2000-02-29' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Create patient' }));
    });
    expect(demo.updates).toHaveLength(0);
    expect(demo.inserts).toHaveLength(1);
    expect(demo.inserts[0]).not.toHaveProperty('weight_kg');
    expect(demo.inserts[0]).toMatchObject({
      first_name: 'New',
      code_status: 'Full Code',
      last_name: 'Synthetic',
      date_of_birth: '2000-02-29',
      gender: 'Other',
      allergies: [],
      school_id: 'school-a',
      room_id: null,
      admission_date: null,
      service: null,
      attending_physician: null,
    });
  });
});

describe('Admin > Patients DOB is a calendar date in every timezone', () => {
  const CASES: Array<[string, string]> = [
    ['1990-01-01', '1/1/1990'],
    ['2000-02-29', '2/29/2000'],
    ['1989-12-31', '12/31/1989'],
  ];
  const ZONES = ['America/Phoenix', 'UTC', 'Pacific/Auckland', 'Pacific/Kiritimati', 'Pacific/Pago_Pago'];

  it.each(ZONES)('list and edit form show the stored date without a day shift (TZ=%s)', async (tz) => {
    process.env.TZ = tz;
    demo.rows = CASES.map(([dob], i) => listRow(`p${i}`, { date_of_birth: dob }));
    await renderLoaded();
    for (const [i, [dob, shown]] of CASES.entries()) {
      const row = rowFor(`Last-p${i}`);
      expect(within(row).getByText(shown, { exact: true })).toBeInTheDocument();
      fireEvent.click(within(row).getByRole('button', { name: /Edit/ }));
      expect(field('Date of birth').value).toBe(dob);
    }
  });

  it('round-trips DOB unchanged on save under America/Phoenix', async () => {
    process.env.TZ = 'America/Phoenix';
    await renderLoaded();
    fireEvent.click(within(rowFor('Last-owned-a')).getByRole('button', { name: /Edit/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Update patient' }));
    });
    expect(demo.updates[0].date_of_birth).toBe('1990-01-01');
    expect(demo.table.get('owned-a')!.date_of_birth).toBe('1990-01-01');
  });
});

describe('Admin > Patients Read-only label on shared rows', () => {
  const ROLES: Array<[string, { role: string; school_id: string | null }]> = [
    ['school admin', { role: 'school_admin', school_id: 'school-a' }],
    ['scoped super admin', { role: 'super_admin', school_id: null }],
  ];

  it.each(ROLES)('%s sees Read-only on shared rows only, with badge and rooms, and no actions', async (_n, profile) => {
    demo.auth.profile = profile;
    // Server truth: owned charts are editable only for super admins (school admins get editable=false).
    demo.rows = [listRow('owned-a', { editable: profile.role === 'super_admin' }), SHARED];
    await renderLoaded();
    const shared = rowFor('Last-ld-shared');
    expect(within(shared).getByText('Read-only')).toBeInTheDocument();
    expect(within(shared).getByText('Default · All schools')).toBeInTheDocument();
    expect(within(shared).getByText('L&D 04 A/B/C')).toBeInTheDocument();
    expect(within(shared).queryByRole('button')).toBeNull();

    // Item 17: owned-a is linked by a room (a TEACHING CHART), so it is read-only for everyone but Super Admin.
    const owned = rowFor('Last-owned-a');
    if (profile.role === 'super_admin') expect(within(owned).queryByText('Read-only')).toBeNull();
    else expect(within(owned).getByTestId('teaching-chart-read-only')).toHaveTextContent('Read-only');
  });
});

describe('New chart measurements', () => {
  it('writes the entered kg once with the default status and never edits a previous weight', async () => {
    await renderLoaded();
    fireEvent.change(field('First name'), { target: { value: 'Sim' } });
    fireEvent.change(field('Last name'), { target: { value: 'Practice' } });
    fireEvent.change(field('Date of birth'), { target: { value: '2000-01-02' } });
    fireEvent.change(screen.getByLabelText('Weight (kg)'), { target: { value: '79.2' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create patient' })); });
    expect(demo.inserts).toHaveLength(1);
    expect(demo.inserts[0]).toMatchObject({weight_kg:79.2, code_status:'Full Code', school_id:'school-a'});
    expect(screen.getByLabelText('Weight (kg)')).toHaveValue(null);
    fireEvent.change(screen.getByRole('searchbox'), {target:{value:''}});
    fireEvent.click(within(rowFor('Last-owned-a')).getByRole('button', { name: /Edit/ }));
    expect(screen.queryByLabelText('Weight (kg)')).toBeNull();
    expect(screen.queryByText('Full Code')).toBeNull();
  });
  it.each(['-1', '0', '401'])('rejects invalid kg %s before any mutation', async weight => {
    await renderLoaded();
    fireEvent.change(field('First name'), { target: { value: 'Sim' } });
    fireEvent.change(field('Last name'), { target: { value: 'Practice' } });
    fireEvent.change(field('Date of birth'), { target: { value: '2000-01-02' } });
    const entry = screen.getByLabelText('Weight (kg)');
    fireEvent.change(entry, {target:{value:weight}});
    fireEvent.submit(entry.closest('form')!);
    expect(demo.inserts).toHaveLength(0);
    expect(screen.getByRole('alert')).toHaveTextContent(/weight/i);
  });
});

describe('EMR save confirmation', () => {
  it.each([
    ['school changed', { school_id: 'school-b' }],
    ['archived', { deleted_at: '2026-12-15' }],
    ['MRN changed', { mrn: 'REPLACED' }],
  ] as const)('preserves the draft without changing the chart when %s', async (_, changed) => {
    await renderLoaded();
    fireEvent.click(within(rowFor('Last-owned-a')).getByRole('button', { name: /Edit/ }));
    fireEvent.change(field('Last name'), { target: { value: 'Draft' } });
    const updated = { ...demo.table.get('owned-a'), ...changed };
    demo.table.set('owned-a', updated);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update patient' })); });
    expect(demo.table.get('owned-a')).toEqual(updated);
    expect(screen.getByRole('alert')).toHaveTextContent(/no chart was updated/i);
    expect(field('Last name')).toHaveValue('Draft');
    expect(demo.reads).toBe(2);
    expect(demo.updates).toHaveLength(1);
  });

  it.each([0, null, 2, 'lost'] as const)('keeps the MRN and checks the directory after an unconfirmed create (%s)', async result => {
    await renderLoaded();
    demo.loseReply = result === 'lost';
    if (result !== 'lost') demo.count = result;
    fireEvent.change(field('First name'), { target: { value: 'New' } });
    fireEvent.change(field('Last name'), { target: { value: 'Demo' } });
    fireEvent.change(screen.getByLabelText('MRN'), { target: { value: 'CHECK-001' } });
    fireEvent.change(field('Date of birth'), { target: { value: '2000-02-29' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Create patient' })); });
    expect(screen.getByRole('alert')).toHaveTextContent(/check.*MRN/i);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByLabelText('MRN')).toHaveValue('CHECK-001');
    expect(screen.getByRole('searchbox')).toHaveValue('CHECK-001');
    expect(demo.reads).toBe(2);
    expect(demo.inserts).toHaveLength(1);
  });

  it('updates only an unassigned chart when selected under all schools', async () => {
    demo.auth.activeSchoolId = null;
    demo.rows = [listRow('owned-a', { school_id: null, access: 'all' })];
    demo.table.set('owned-a', demo.rows[0]);
    await renderLoaded();
    fireEvent.click(within(rowFor('Last-owned-a')).getByRole('button', { name: /Edit/ }));
    fireEvent.change(field('Last name'), { target: { value: 'Updated' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Update patient' })); });
    expect(demo.table.get('owned-a')?.last_name).toBe('Updated');
    expect(field('Last name')).toHaveValue('');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

it('identifies a confirmed new chart by MRN and clears the receipt on the next search', async () => {
  await renderLoaded();
  fireEvent.change(field('First name'), {target:{value:'Ari'}});
  fireEvent.change(field('Last name'), {target:{value:'Example'}});
  fireEvent.change(screen.getByLabelText('MRN'), {target:{value:'SIM-402-B'}});
  fireEvent.change(field('Date of birth'), {target:{value:'2000-02-29'}});
  await act(async () => { fireEvent.click(screen.getByRole('button', {name:'Create patient'})); });
  expect(screen.getByRole('status')).toHaveTextContent(/created.*SIM-402-B at School a/i);
  expect(screen.getByRole('searchbox')).toHaveValue('SIM-402-B');
  fireEvent.change(screen.getByRole('searchbox'), {target:{value:'other'}});
  expect(screen.queryByRole('status')).toBeNull();
});
