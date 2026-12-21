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
  tagsUnavailable: false,
  rpc: vi.fn(),
  writes: vi.fn(),
  openAssignments: { count: 0 as number | null, error: null as unknown },
  assignmentQueries: [] as unknown[][],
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
    { id: 40, room_number: 'QA-UNUSED', school_id: 'own-school', room_clinical_tags: { labels: ['Pulmonary'] }, is_active: true, patients: [] },
    { id: 41, room_number: 'QA-HISTORY', is_active: true, patient_id: 'linked-patient', patient: { first_name: 'Synthetic', last_name: 'Patient' } },
    { id: 42, room_number: 'QA-PRACTICE', is_active: true, patients: [] },
  ];
  return {
    supabase: {
      from: (table: string) => {
        let withTags = false;
        const record = (...call: unknown[]) => {
          if (table === 'student_room_assignments') fixture.assignmentQueries.push(call);
          return query;
        };
        const query = {
          select: (...args: unknown[]) => {
            withTags = String(args[0]).includes('room_clinical_tags');
            return record('select', ...args);
          },
          eq: (...args: unknown[]) => record('eq', ...args),
          is: () => query,
          order: () => query,
          or: (...args: unknown[]) => record('or', ...args),
          then: (resolve: (result: unknown) => void) => resolve(withTags && fixture.tagsUnavailable
            ? { data: null, error: { code: 'PGRST200', message: 'room_clinical_tags is missing' } }
            : table === 'student_room_assignments'
            ? { data: null, count: fixture.openAssignments.count, error: fixture.openAssignments.error }
            : { data: table === 'rooms' ? rooms : [], error: null }),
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
  it('separates program lists without attaching learner labels to rooms', async () => {
    await openRooms();
    expect(screen.queryByText(/Medical Student/i)).toBeNull();
    expect(screen.getByRole('tab', {name:/Medical cases/})).toHaveAttribute('aria-selected','true');
    expect(screen.getByRole('tab', {name:/Nursing cases/})).toBeInTheDocument();
  });
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.restoreAllMocks();
    fixture.auth.profile = { role: 'super_admin', school_id: null };
    fixture.tagsUnavailable = false;
    fixture.rpc.mockReset();
    fixture.writes.mockReset();
    fixture.openAssignments = { count: 0, error: null };
    fixture.assignmentQueries = [];
    vi.stubGlobal('confirm', vi.fn(() => true));
    vi.stubGlobal('alert', vi.fn());
  });

  it('keeps school-scoped rooms usable when tag storage is missing, with no blank editor', async () => {
    fixture.tagsUnavailable = true;
    await openRooms();
    expect(screen.getByText(/Clinical tags are unavailable/)).toBeVisible();
    expect(screen.queryByRole('combobox', { name: 'Filter by clinical tag' })).toBeNull();
    fireEvent.click(screen.getAllByTitle('Edit room')[0]);
    expect(screen.queryByLabelText('Clinical tag')).toBeNull();
    expect(fixture.rpc).not.toHaveBeenCalled();
  });

  it('filters the room list and saves tags without touching room prompts', async () => {
    fixture.rpc.mockResolvedValueOnce({ data: ['Pulmonary', 'COPD'], error: null });
    await openRooms();
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by clinical tag' }), { target: { value: 'pulmonary' } });
    expect(screen.getByRole('heading', { name: 'Room QA-UNUSED' })).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Room QA-HISTORY' })).toBeNull();
    fireEvent.click(screen.getByTitle('Edit room'));
    fireEvent.change(screen.getByLabelText('Clinical tag'), { target: { value: 'COPD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save tags' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Tags saved');
    expect(fixture.rpc).toHaveBeenCalledExactlyOnceWith('save_room_clinical_tags', {
      p_room_id: 40, p_labels: ['Pulmonary', 'COPD'], p_expected_labels: ['Pulmonary'],
    });
    expect(fixture.writes).not.toHaveBeenCalled();
  });

  it('keeps the tag draft when a save stalls and allows a confirmed retry', async () => {
    fixture.rpc.mockImplementationOnce(() => new Promise(() => {}));
    await openRooms();
    fireEvent.click(screen.getAllByTitle('Edit room')[0]);
    fireEvent.change(screen.getByLabelText('Clinical tag'), { target: { value: 'COPD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add tag' }));
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Save tags' }));
      await act(() => vi.advanceTimersByTimeAsync(15000));
      expect(screen.getByRole('alert')).toHaveTextContent(/could not confirm/i);
      expect(screen.getByRole('button', { name: 'Remove COPD' })).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
    fixture.rpc.mockResolvedValueOnce({ data: ['Pulmonary', 'COPD'], error: null });
    fireEvent.click(screen.getByRole('button', { name: 'Save tags' }));
    expect(await screen.findByRole('status')).toHaveTextContent('Tags saved');
    expect(fixture.rpc.mock.calls[0]).toEqual(fixture.rpc.mock.calls[1]);
  });

  it.each(['own-school', 'different-school'])('keeps the shared clinical tag read-only for school admin %s', async school => {
    fixture.auth.profile = { role: 'school_admin', school_id: school };
    await openRooms();
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by clinical tag' }), { target: { value: 'pulmonary' } });
    expect(screen.getByRole('heading', { name: 'Room QA-UNUSED' })).toBeVisible();
    expect(screen.queryByTitle('Edit room')).toBeNull();
    expect(screen.queryByLabelText('Clinical tag')).toBeNull();
    expect(fixture.rpc).not.toHaveBeenCalled();
    expect(fixture.writes).not.toHaveBeenCalled();
  });

  it('links directly to the chart for the selected case stage', async () => {
    await openRooms();
    expect(screen.getByRole('link', { name: 'Open chart for room QA-HISTORY' }))
      .toHaveAttribute('href', '/emr?roomId=41&tab=notes');
    expect(screen.queryByRole('link', { name: 'Open chart for room QA-UNUSED' })).toBeNull();
  });

  it('permanently removes an unused room only through the room lifecycle command', async () => {
    fixture.rpc.mockResolvedValueOnce({ data: 'deleted', error: null });
    await openRooms();
    fireEvent.click(deleteControls()[0]);
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Room QA-UNUSED' })).toBeNull());
    expect(screen.getByRole('heading', { name: 'Room QA-HISTORY' })).toBeInTheDocument();
    expect(fixture.rpc).toHaveBeenCalledExactlyOnceWith('manage_room_lifecycle', { p_room_id: 40, p_action: 'delete' });
    expect(fixture.writes).not.toHaveBeenCalled();
    const prompt = vi.mocked(window.confirm).mock.calls[0][0];
    expect(prompt).toMatch(/room-only chart content/i);
    expect(prompt).toMatch(/patient and the patient-level chart are kept/i);
    expect(prompt).toMatch(/learner activity can only be archived/i);
  });

  it('explains when other rooms or shared chart records depend on the room', async () => {
    fixture.rpc.mockResolvedValueOnce({ data: 'has_dependents', error: null });
    await openRooms();
    fireEvent.click(deleteControls()[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/depend on this room\. Archive it instead/i);
    expect(screen.getByRole('heading', { name: 'Room QA-HISTORY' })).toBeInTheDocument();
  });

  it('keeps a linked chart visible after a refused delete, then archives and restores it', async () => {
    fixture.rpc
      .mockResolvedValueOnce({ data: 'has_history', error: null })
      .mockResolvedValueOnce({ data: 'archived', error: null })
      .mockResolvedValueOnce({ data: 'restored', error: null });
    await openRooms();
    fireEvent.click(deleteControls()[1]);
    expect(await screen.findByRole('alert')).toHaveTextContent(/learner activity/i);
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

  it('archives a room with open assignments after showing how many are open', async () => {
    fixture.openAssignments = { count: 3, error: null };
    fixture.rpc.mockResolvedValueOnce({ data: 'archived', error: null });
    await openRooms();
    fireEvent.click(screen.getByRole('button', { name: 'Archive room QA-HISTORY' }));
    expect(await screen.findByRole('button', { name: 'Restore room QA-HISTORY' })).toBeInTheDocument();
    const prompt = vi.mocked(window.confirm).mock.calls[0][0];
    expect(prompt).toMatch(/^Archive Room QA-HISTORY\?/);
    expect(prompt).toContain('It has 3 open assignments (assigned, in progress, or bedside). They will keep working and will not be closed.');
    expect(prompt).toMatch(/stop accepting new assignments and test sessions/);
    expect(fixture.assignmentQueries).toEqual([
      ['select', 'id', { count: 'exact', head: true }],
      ['eq', 'room_id', 41],
      ['or', 'status.is.null,status.neq.completed'],
    ]);
    expect(fixture.rpc).toHaveBeenCalledExactlyOnceWith('manage_room_lifecycle', { p_room_id: 41, p_action: 'archive' });
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    expect(fixture.writes).not.toHaveBeenCalled();
  });

  it('uses the singular for one open assignment and says when there are none', async () => {
    fixture.openAssignments = { count: 1, error: null };
    fixture.rpc.mockResolvedValue({ data: 'archived', error: null });
    await openRooms();
    fireEvent.click(screen.getByRole('button', { name: 'Archive room QA-HISTORY' }));
    await screen.findByRole('button', { name: 'Restore room QA-HISTORY' });
    expect(vi.mocked(window.confirm).mock.calls[0][0]).toContain('It has 1 open assignment (assigned');
    fixture.openAssignments = { count: 0, error: null };
    fireEvent.click(screen.getByRole('button', { name: 'Archive room QA-UNUSED' }));
    await screen.findByRole('button', { name: 'Restore room QA-UNUSED' });
    expect(vi.mocked(window.confirm).mock.calls[1][0]).toContain('It has no open assignments.');
  });

  it('still asks before archiving when the open-assignment count fails, and sends nothing on cancel', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fixture.openAssignments = { count: null, error: new Error('network') };
    vi.mocked(window.confirm).mockReturnValueOnce(false);
    await openRooms();
    fireEvent.click(screen.getByRole('button', { name: 'Archive room QA-HISTORY' }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledTimes(1));
    expect(vi.mocked(window.confirm).mock.calls[0][0]).toContain('Could not count its open assignments.');
    expect(fixture.rpc).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Archive room QA-HISTORY' })).not.toBeDisabled();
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
