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
    { id: 1, room_number: 'QA-ACTIVE', is_active: true },
    { id: 2, room_number: 'QA-LEGACY', is_active: null },
    { id: 3, room_number: 'QA-ARCHIVED', is_active: false },
  ].map((room) => ({ ...room, orders_config: { labs: [{ name: 'CBC', type: 'test-fixture' }] } }));
  return {
    supabase: {
      from: (table: string) => {
        const response = { data: table === 'rooms' ? rooms : [], error: null };
        const query = {
          select: () => query,
          eq: () => query,
          or: () => query,
          order: () => query,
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
  expect(await screen.findByRole('option', { name: 'Room QA-ARCHIVED' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Assign Cases' }));
  expect(screen.getByRole('button', { name: /Room QA-ACTIVE/ })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Room QA-LEGACY/ })).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Room QA-ARCHIVED/ })).toBeNull();
});

it('offers only active and legacy-default rooms when starting a test session', async () => {
  demo.auth.profile = { role: 'test_user', school_id: 'synthetic-school' };
  render(<MemoryRouter future={routerFuture}><TestRooms /></MemoryRouter>);
  expect(await screen.findByRole('heading', { name: 'Room QA-ACTIVE' })).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Room QA-LEGACY' })).toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Room QA-ARCHIVED' })).toBeNull();
});
