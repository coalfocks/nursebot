import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  auth: {
    user: { id: 'admin-fixture' },
    profile: { role: 'super_admin', school_id: null as string | null },
    activeSchoolId: null,
  },
  rpc: vi.fn(),
  writes: vi.fn(),
}));

vi.mock('../stores/authStore', () => ({ useAuthStore: () => fixture.auth }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../components/RoomEditor', () => ({ default: () => null }));
vi.mock('../lib/roomHelpers', () => ({
  fetchSpecialtiesForRoom: async () => [],
  getRoomDisplayName: ({ room_number }: { room_number: string }) => room_number,
}));

vi.mock('../lib/supabase', () => {
  const rooms = [
    { id: 40, room_number: 'QA-UNUSED', is_active: true, patients: [] },
    { id: 41, room_number: 'QA-HISTORY', is_active: true, patient: { first_name: 'Synthetic', last_name: 'Patient' } },
    { id: 42, room_number: 'QA-PRACTICE', is_active: true, patients: [] },
  ];
  return {
    supabase: {
      from: (table: string) => {
        const query = {
          select: () => query,
          eq: () => query,
          is: () => query,
          order: () => query,
          or: () => query,
          then: (resolve: (result: unknown) => void) => resolve({ data: table === 'rooms' ? rooms : [], error: null }),
          delete: () => ({ eq: async () => { fixture.writes(table, 'delete'); return { error: null }; } }),
          update: () => ({ eq: async () => { fixture.writes(table, 'update'); return { error: null }; } }),
        };
        return query;
      },
      rpc: fixture.rpc,
    },
  };
});

import RoomManagement from './RoomManagement';

async function openRooms() {
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><RoomManagement /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Room QA-UNUSED' });
}

const deleteControls = () => screen.getAllByTitle('Delete room');

describe('admin room removal', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.restoreAllMocks();
    fixture.auth.profile = { role: 'super_admin', school_id: null };
    fixture.rpc.mockReset();
    fixture.writes.mockReset();
    vi.stubGlobal('confirm', vi.fn(() => true));
    vi.stubGlobal('alert', vi.fn());
  });

  it('permanently removes an unused room only through the room lifecycle command', async () => {
    fixture.rpc.mockResolvedValueOnce({ data: 'deleted', error: null });
    await openRooms();
    fireEvent.click(deleteControls()[0]);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Room QA-UNUSED' })).toBeNull());
    expect(screen.getByRole('heading', { name: 'Room QA-HISTORY' })).toBeInTheDocument();
    expect(fixture.rpc).toHaveBeenCalledExactlyOnceWith('manage_room_lifecycle', { p_room_id: 40, p_action: 'delete' });
    expect(fixture.writes).not.toHaveBeenCalled();
  });

  it('keeps a linked chart visible after a refused delete, then archives and restores it', async () => {
    fixture.rpc
      .mockResolvedValueOnce({ data: 'has_history', error: null })
      .mockResolvedValueOnce({ data: 'archived', error: null })
      .mockResolvedValueOnce({ data: 'restored', error: null });
    await openRooms();
    fireEvent.click(deleteControls()[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/linked records/i);
    expect(screen.getByText('Synthetic Patient')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Archive room QA-HISTORY' }));
    expect(await screen.findByRole('button', { name: 'Restore room QA-HISTORY' })).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Restore room QA-HISTORY' }));
    expect(await screen.findByRole('button', { name: 'Archive room QA-HISTORY' })).toBeInTheDocument();
    expect(screen.queryByText('Inactive')).toBeNull();
    expect(screen.getByText('Synthetic Patient')).toBeInTheDocument();
    expect(fixture.writes).not.toHaveBeenCalled();
  });

  it('shows why a configured practice room could not be removed', async () => {
    fixture.rpc.mockResolvedValueOnce({ data: 'protected_practice_room', error: null });
    await openRooms();
    fireEvent.click(deleteControls()[2]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Learning Library/i);
    expect(screen.getByRole('heading', { name: 'Room QA-PRACTICE' })).toBeInTheDocument();
  });

  it('explains why a room with an open assignment cannot be archived', async () => {
    fixture.rpc.mockResolvedValueOnce({ data: 'active_assignments', error: null });
    await openRooms();
    fireEvent.click(screen.getByRole('button', { name: 'Archive room QA-HISTORY' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/open assignment/i);
    expect(screen.getByRole('button', { name: 'Archive room QA-HISTORY' })).toBeInTheDocument();
    expect(screen.queryByText('Inactive')).toBeNull();
    expect(fixture.rpc).toHaveBeenCalledExactlyOnceWith('manage_room_lifecycle', { p_room_id: 41, p_action: 'archive' });
  });

  it('does not send a request when the administrator cancels confirmation', async () => {
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await openRooms();
    fireEvent.click(deleteControls()[0]);
    expect(fixture.rpc).not.toHaveBeenCalled();
    expect(fixture.writes).not.toHaveBeenCalled();
  });

  it('blocks a second lifecycle action while the first request is in flight', async () => {
    let finish: (value: unknown) => void = () => {};
    fixture.rpc.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    await openRooms();
    fireEvent.click(deleteControls()[0]);
    const anotherDelete = deleteControls()[1];
    expect(anotherDelete).toBeDisabled();
    fireEvent.click(anotherDelete);
    expect(fixture.rpc).toHaveBeenCalledTimes(1);
    await act(async () => finish({ data: 'deleted', error: null }));
    expect(screen.queryByRole('heading', { name: 'Room QA-UNUSED' })).toBeNull();
  });

  it('reconciles a retry when a prior request removed the room but its response was lost', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.rpc.mockResolvedValueOnce({ data: null, error: new Error('timed out') })
      .mockResolvedValueOnce({ data: 'not_found', error: null });
    await openRooms();
    fireEvent.click(deleteControls()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not delete/);
    expect(screen.getByRole('heading', { name: 'Room QA-UNUSED' })).toBeInTheDocument();
    fireEvent.click(deleteControls()[0]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/no longer exists/);
    expect(screen.queryByRole('heading', { name: 'Room QA-UNUSED' })).toBeNull();
  });

  it('keeps lifecycle controls restricted to Super Admins', async () => {
    fixture.auth.profile = { role: 'school_admin', school_id: 'synthetic-school' };
    await openRooms();
    expect(screen.queryAllByTitle('Delete room')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Archive room/ })).toBeNull();
  });
});
