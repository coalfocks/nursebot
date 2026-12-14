import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Synthetic only. Legacy /admin room list + RoomEditor's own defensive gate.
const fixture = vi.hoisted(() => ({
  auth: { user: { id: 'syn-user' }, profile: { id: 'syn-user', role: 'school_admin', school_id: 'syn-school-a' } as Record<string, unknown>, activeSchoolId: null as string | null },
  writes: [] as string[],
}));
vi.mock('../stores/authStore', () => ({ useAuthStore: () => fixture.auth }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../hooks/useSchools', () => ({ useSchools: () => ({ schools: [] }), getSchoolDisplayName: () => 'School' }));
vi.mock('../lib/supabase', () => {
  const rooms = [
    { id: 1, room_number: 'QA-OWN-A', school_id: 'syn-school-a', available_school_ids: null, role: 'r', objective: 'o', context: 'c', style: 's' },
    { id: 2, room_number: 'QA-SHARED-ALL', school_id: 'syn-school-c', available_school_ids: [], role: 'r', objective: 'o', context: 'c', style: 's' },
  ];
  return {
    supabase: {
      from: (table: string) => {
        const query: Record<string, unknown> = {};
        ['select', 'eq', 'is', 'order', 'or', 'in'].forEach((name) => { query[name] = () => query; });
        query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: table === 'rooms' ? rooms : [], error: null }).then(resolve);
        const write = (kind: string) => () => { fixture.writes.push(`${table}.${kind}`); return query; };
        query.insert = write('insert');
        query.update = write('update');
        query.delete = write('delete');
        return query;
      },
      rpc: () => { fixture.writes.push('rpc'); return Promise.resolve({ data: null, error: null }); },
    },
  };
});

import AdminPage from './admin';
import RoomEditor from '../components/RoomEditor';

beforeEach(() => {
  fixture.writes = [];
  fixture.auth.profile = { id: 'syn-user', role: 'school_admin', school_id: 'syn-school-a' };
  fixture.auth.activeSchoolId = null;
});

describe('legacy /admin room list', () => {
  it('school admin: no Add/Edit/Delete on owned or shared rooms, read-only labels shown', async () => {
    render(<MemoryRouter><AdminPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'Room QA-SHARED-ALL' });
    expect(screen.queryByRole('button', { name: /Add Room/ })).toBeNull();
    expect(screen.queryAllByTitle('Edit room')).toHaveLength(0);
    expect(screen.queryAllByTitle('Delete room')).toHaveLength(0);
    expect(screen.getByText('Read-only')).toBeInTheDocument();
    expect(screen.getByText('Shared · Read-only')).toBeInTheDocument();
    expect(screen.getByTestId('case-read-only-notice')).toBeInTheDocument();
    expect(fixture.writes).toEqual([]);
  });

  it('super admin: Add/Edit/Delete unchanged', async () => {
    fixture.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    fixture.auth.activeSchoolId = 'syn-school-a';
    render(<MemoryRouter><AdminPage /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'Room QA-SHARED-ALL' });
    expect(screen.getByRole('button', { name: /Add Room/ })).toBeInTheDocument();
    expect(screen.getAllByTitle('Edit room')).toHaveLength(2);
    expect(screen.getAllByTitle('Delete room')).toHaveLength(2);
    expect(screen.queryByTestId('case-read-only-notice')).toBeNull();
  });
});

describe('RoomEditor defensive gate', () => {
  it('renders read-only notice (no form, no save) for a school admin', () => {
    const onCancel = vi.fn();
    render(<MemoryRouter><RoomEditor onSave={vi.fn()} onCancel={onCancel} /></MemoryRouter>);
    expect(screen.getByTestId('case-read-only-notice')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save|Create Room|Update Room/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onCancel).toHaveBeenCalled();
    expect(fixture.writes).toEqual([]);
  });

  it('renders the editor form for a super admin', () => {
    fixture.auth.profile = { id: 'syn-super', role: 'super_admin', school_id: null };
    const { container } = render(<MemoryRouter><RoomEditor onSave={vi.fn()} onCancel={vi.fn()} /></MemoryRouter>);
    expect(container.querySelector('form')).not.toBeNull();
    expect(screen.queryByTestId('case-read-only-notice')).toBeNull();
  });
});
