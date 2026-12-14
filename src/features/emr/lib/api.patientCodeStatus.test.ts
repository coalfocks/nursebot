import { beforeEach, describe, expect, it, vi } from 'vitest';

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from, rpc } }));

import { emrApi } from './api';

const patientRow = (over: Record<string, unknown>) => ({
  id: 'p1',
  school_id: 's1',
  room_id: 57,
  mrn: 'SIM-402',
  first_name: 'Synthetic',
  last_name: 'Child',
  date_of_birth: '2022-01-01',
  gender: 'Female',
  service: null,
  admission_date: null,
  attending_physician: null,
  allergies: [],
  code_status: null,
  deleted_at: null,
  custom_overview_sections: null,
  intake_output: null,
  weight_kg: 16.2,
  ...over,
});

const roomRead = (patient: Record<string, unknown>) => {
  const chain = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    maybeSingle: async () => ({ data: { id: 57, room_number: '402', patient_id: patient.id, patient }, error: null }),
    update: vi.fn(),
    insert: vi.fn(),
  };
  return chain;
};

describe('patient reads: code status is normalized, never defaulted, never written', () => {
  beforeEach(() => from.mockReset());

  it('an existing chart with no status stays "not documented" on read (no default, no write)', async () => {
    const chain = roomRead(patientRow({ code_status: null }));
    from.mockReturnValue(chain);
    const patient = await emrApi.getPatientByRoomId(57);
    expect(patient?.codeStatus).toBeUndefined();
    expect(patient?.weightKg).toBe(16.2);
    expect(chain.update).not.toHaveBeenCalled();
    expect(chain.insert).not.toHaveBeenCalled();
  });

  it('the stored prod spelling "Full code" reads as canonical "Full Code"', async () => {
    from.mockReturnValue(roomRead(patientRow({ code_status: 'Full code' })));
    expect((await emrApi.getPatientByRoomId(57))?.codeStatus).toBe('Full Code');
  });

  it('an explicit non-Full-Code status is kept exactly', async () => {
    from.mockReturnValue(roomRead(patientRow({ code_status: 'Comfort care' })));
    expect((await emrApi.getPatientByRoomId(57))?.codeStatus).toBe('Comfort care');
  });
});
