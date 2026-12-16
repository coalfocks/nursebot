import '@testing-library/jest-dom/vitest';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({
  auth: { user: { id: 'admin-fixture' }, profile: { role: 'super_admin', school_id: null as string | null }, activeSchoolId: null },
  inserts: [] as Array<{ table: string; rows: unknown }>,
  updates: [] as Array<{ table: string; values: unknown }>,
  rooms: [] as Array<Record<string, unknown>>,
}));

vi.mock('../stores/authStore', () => ({ useAuthStore: () => fixture.auth }));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../components/RoomEditor', () => ({ default: () => null }));
vi.mock('../lib/roomHelpers', () => ({
  fetchSpecialtiesForRoom: async () => [],
  getRoomDisplayName: ({ room_number }: { room_number: string }) => room_number,
}));
vi.mock('../lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {
        select: () => query,
        eq: () => query,
        is: () => query,
        or: () => query,
        order: () => query,
        maybeSingle: async () => ({ data: { id: 'new-patient' }, error: null }),
        then: (resolve: (result: unknown) => void) => resolve({ data: table === 'rooms' ? fixture.rooms : [], count: 0, error: null }),
        insert: (rows: unknown) => {
          fixture.inserts.push({ table, rows });
          return query;
        },
        update: (values: unknown) => {
          fixture.updates.push({ table, values });
          return { eq: async () => ({ error: null }) };
        },
      };
      return query;
    },
    rpc: vi.fn(),
  },
}));

import RoomManagement from './RoomManagement';

const room = (over: Record<string, unknown>) => ({
  id: 501,
  room_number: 'QA-NEW',
  is_active: true,
  school_id: 'school-1',
  objective: 'Sepsis',
  context: 'Febrile, hypotensive.',
  patients: [],
  ...over,
});

async function createPatient() {
  render(<MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><RoomManagement /></MemoryRouter>);
  const heading = await screen.findByRole('heading', { name: `Room ${String(fixture.rooms[0].room_number)}` });
  const expand = heading.closest('div')?.parentElement?.querySelector('button');
  fireEvent.click(expand as HTMLButtonElement);
  fireEvent.click(await screen.findByRole('button', { name: 'Create patient' }));
  await waitFor(() => expect(fixture.inserts.some((call) => call.table === 'patients')).toBe(true));
  return fixture.inserts.find((call) => call.table === 'patients')?.rows as Array<Record<string, unknown>>;
}

describe('RoomManagement: new simulated patient code status', () => {
  beforeEach(() => {
    fixture.inserts = [];
    fixture.updates = [];
    vi.stubGlobal('prompt', vi.fn(() => 'Sam Synthetic'));
    vi.stubGlobal('alert', vi.fn());
  });

  it('creates the new patient as Full Code', async () => {
    fixture.rooms = [room({})];
    const [payload] = await createPatient();
    expect(payload.code_status).toBe('Full Code');
    expect(payload).not.toHaveProperty('weight_kg'); // weight is never fabricated
    expect(window.alert).not.toHaveBeenCalled();
  });

  it('does not default over explicit DNR case text: leaves it undocumented and tells the admin', async () => {
    fixture.rooms = [room({ room_number: 'QA-DNR', nurse_context: 'Hospice patient, DNR/DNI per POLST.' })];
    const [payload] = await createPatient();
    expect(payload.code_status).toBeNull();
    await waitFor(() => expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/left undocumented/)));
  });

  it('never writes code_status to existing patients (only the new row is inserted; links are room/patient ids only)', async () => {
    fixture.rooms = [room({})];
    await createPatient();
    for (const update of fixture.updates) expect(update.values).not.toHaveProperty('code_status');
  });
});
