import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

const demo = vi.hoisted(() => ({
  auth: {
    user: { id: 'synthetic-qa-viewer' },
    profile: { role: 'super_admin', school_id: 'synthetic-school' },
    activeSchoolId: null,
  },
}));

vi.mock('../stores/authStore', () => ({ useAuthStore: () => demo.auth }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../components/Navbar', () => ({ default: () => null }));
vi.mock('../lib/roomHelpers', () => ({ fetchSpecialtiesForRoom: async () => [] }));

vi.mock('../lib/supabase', () => {
  const rooms = [
    { id: 1, room_number: 'SYN-ACTIVE', is_active: true },
    { id: 2, room_number: 'SYN-LEGACY', is_active: null },
    { id: 3, room_number: 'SYN-ARCHIVED', is_active: false },
  ].map((room) => ({ ...room, patient_id: `synthetic-chart-${room.id}`, orders_config: { labs: [{ name: 'CBC', type: 'test-fixture' }] } }));
  return {
    supabase: {
      // Class assignment eligibility list (item 15): server rule absent here -> client mirror only.
      rpc: () => Promise.resolve({ data: null, error: { code: 'PGRST202', message: 'function missing' } }),
      from: (table: string) => {
        const response = { data: table === 'rooms' ? rooms : [], count: table === 'rooms' ? rooms.length : 0, error: null };
        const query = {
          select: () => query,
          eq: () => query,
          or: () => query,
          order: () => query,
          range: () => query,
          then: (resolve: (result: unknown) => void) => resolve(response),
        };
        return query;
      },
    },
  };
});

import AssignmentManager from './AssignmentManager';
import TestRooms from './TestRooms';

const routerFuture = { v7_startTransition: true, v7_relativeSplatPath: true };

it('hides archived rooms in the new assignment modal but retains them in history filters', async () => {
  demo.auth.profile = { role: 'super_admin', school_id: 'synthetic-school' };
  render(<MemoryRouter future={routerFuture}><AssignmentManager /></MemoryRouter>);
  expect(await screen.findByRole('option', { name: 'Room SYN-ARCHIVED' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Assign Cases' }));
  expect(await screen.findByRole('button', { name: /Room SYN-ACTIVE/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Room SYN-LEGACY/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Room SYN-ARCHIVED/ })).toBeNull();
});

it('offers only active and legacy-default rooms when starting a test session', async () => {
  demo.auth.profile = { role: 'test_user', school_id: 'synthetic-school' };
  render(<MemoryRouter future={routerFuture}><TestRooms /></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: 'Room SYN-ACTIVE' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Room SYN-LEGACY' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Room SYN-ARCHIVED' })).toBeNull();
});
