import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Synthetic only. Rooms seen by school A: one it owns, one shared with all schools, Room 101 (shared).
const fixture = vi.hoisted(() => ({
  auth: {
    user: { id: 'syn-user' },
    profile: { role: 'school_admin', school_id: 'syn-school-a' } as Record<string, unknown>,
    activeSchoolId: null as string | null,
  },
  writes: [] as string[],
  reads: [] as string[],
  navigate: vi.fn(),
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useNavigate: () => fixture.navigate,
}));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => fixture.auth }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../components/RoomEditor', () => ({ default: () => <p>Room editor form</p> }));
vi.mock('../lib/roomHelpers', () => ({
  fetchSpecialtiesForRoom: async () => [],
  getRoomDisplayName: ({ room_number }: { room_number: string }) => room_number,
}));
vi.mock('../lib/supabase', () => {
  const rooms = [
    { id: 1, room_number: 'QA-OWN-A', school_id: 'syn-school-a', available_school_ids: null, is_active: true, patient: { first_name: 'Syn', last_name: 'Own', mrn: 'SYN-1' } },
    { id: 2, room_number: 'QA-SHARED-ALL', school_id: 'syn-school-c', available_school_ids: [], is_active: true, patients: [] },
    { id: 3, room_number: '101', school_id: 'syn-school-c', available_school_ids: [], is_active: true, patients: [] },
  ];
  return {
    supabase: {
      from: (table: string) => {
        const query: Record<string, unknown> = {};
        ['select', 'eq', 'is', 'order', 'or'].forEach((name) => { query[name] = () => query; });
        query.then = (resolve: (value: unknown) => unknown) => {
          fixture.reads.push(table);
          return Promise.resolve({ data: table === 'rooms' ? rooms : [], error: null, count: 0 }).then(resolve);
        };
        const write = (kind: string) => () => { fixture.writes.push(`${table}.${kind}`); return { eq: async () => ({ error: null }), select: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }; };
        query.insert = write('insert');
        query.update = write('update');
        query.delete = write('delete');
        return query;
      },
      rpc: () => { fixture.writes.push('rpc'); return Promise.resolve({ data: null, error: null }); },
    },
  };
});

import RoomManagement from './RoomManagement';

const openRooms = async () => {
  render(<MemoryRouter><RoomManagement /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Room QA-OWN-A' });
};
const expandAll = () => {
  for (const heading of screen.getAllByRole('heading', { level: 3 })) {
    const toggle = heading.closest('li')?.querySelector('button');
    if (toggle) fireEvent.click(toggle);
  }
};

beforeEach(() => {
  fixture.writes = [];
  fixture.reads = [];
  fixture.navigate.mockReset();
  fixture.auth.profile = { role: 'school_admin', school_id: 'syn-school-a' };
  fixture.auth.activeSchoolId = null;
});

describe('Rooms are read-only for school admins (owned and shared)', () => {
  it('hides New Room, Edit room and patient create/link on owned, shared and Room 101 cases', async () => {
    await openRooms();
    expect(screen.queryByRole('button', { name: /New Room/ })).toBeNull();
    expect(screen.queryAllByTitle('Edit room')).toHaveLength(0);
    expect(screen.queryAllByTitle('Delete room')).toHaveLength(0);
    expandAll();
    expect(screen.getByRole('heading', { name: 'Room 101' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create (new )?patient/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Link selected patient' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    // Viewing still works: linked patient and room details are shown.
    expect(screen.getByText(/Syn Own \(MRN: SYN-1\)/)).toBeInTheDocument();
    expect(fixture.writes).toEqual([]);
  });

  it('labels every room read-only (owned vs shared) and points to Assignments for assigning', async () => {
    await openRooms();
    expect(screen.getByTestId('case-read-only-notice')).toHaveTextContent(/only a Super Admin can change cases/);
    expect(screen.getByRole('link', { name: 'Go to Assignments' })).toHaveAttribute('href', '/admin/assignments');
    expect(screen.getAllByText('Read-only')).toHaveLength(1);
    expect(screen.getAllByText('Shared · Read-only')).toHaveLength(2);
  });

  it('does not load the patient picker for school admins', async () => {
    await openRooms();
    await waitFor(() => expect(fixture.reads).toContain('rooms'));
    expect(fixture.reads).not.toContain('patients');
  });
});

describe('Super Admin keeps full Room Management (unchanged)', () => {
  it('shows New Room, Edit room, lifecycle and patient create/link on every room', async () => {
    fixture.auth.profile = { role: 'super_admin', school_id: null };
    fixture.auth.activeSchoolId = 'syn-school-a';
    await openRooms();
    expect(screen.getByRole('button', { name: /New Room/ })).toBeInTheDocument();
    expect(screen.getAllByTitle('Edit room')).toHaveLength(3);
    expect(screen.getAllByTitle('Delete room')).toHaveLength(3);
    expect(screen.queryByTestId('case-read-only-notice')).toBeNull();
    expandAll();
    expect(screen.getAllByRole('button', { name: 'Link selected patient' })).toHaveLength(3);
    fireEvent.click(screen.getAllByTitle('Edit room')[1]);
    expect(await screen.findByText('Room editor form')).toBeInTheDocument();
  });
});

it('never opens an all-schools directory for a school administrator missing a school', async () => {
  fixture.auth.profile = { role: 'school_admin', school_id: null };
  render(<MemoryRouter><RoomManagement /></MemoryRouter>);
  expect(await screen.findByRole('alert')).toHaveTextContent(/school/i);
  expect(fixture.reads).not.toContain('rooms');
  expect(screen.queryByText(/QA-OWN-A/)).not.toBeInTheDocument();
});

describe('Other roles', () => {
  it.each(['student', 'test_user'])('%s is sent away and sees no room controls', async (role) => {
    fixture.auth.profile = { role, school_id: 'syn-school-a' };
    render(<MemoryRouter><RoomManagement /></MemoryRouter>);
    await waitFor(() => expect(fixture.navigate).toHaveBeenCalledWith('/dashboard'));
    expect(screen.queryAllByTitle('Edit room')).toHaveLength(0);
    expect(fixture.writes).toEqual([]);
  });
});
