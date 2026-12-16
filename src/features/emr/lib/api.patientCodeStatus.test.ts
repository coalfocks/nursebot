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

describe('room-to-chart selection', () => {
  const active = patientRow({ room_id: 12, code_status: 'Full Code' });
  const old = patientRow({ id: 'extra', room_id: 57, code_status: 'DNI' });
  const direct = { id: 57, room_number: '509', patient_id: active.id, patient: active };
  const legacy = { ...direct, patient_id: null, patient: null };
  const result = (data: unknown, error: unknown = null) => {
    const chain = {
      select: () => chain, eq: () => chain, is: () => chain,
      maybeSingle: async () => ({ data, error }),
    };
    return chain;
  };
  beforeEach(() => from.mockReset());

  it.each([
    ['failed read', null, { message: 'unavailable' }],
    ['missing room', null, null],
    ['incomplete result', { ...direct, patient_id: undefined, patient: null }, null],
    ['unavailable linked chart', { ...direct, patient: null }, null],
    ['wrong patient', { ...direct, patient: old }, null],
    ['wrong room', { ...direct, id: 99 }, null],
    ['archived chart', { ...direct, patient: { ...active, deleted_at: '2026-12-01' } }, null],
    ['read error with stale data', direct, { message: 'unavailable' }],
  ])('does not substitute an old reverse link on %s', async (_case, data, error) => {
    from.mockReturnValueOnce(result(data, error)).mockReturnValueOnce(result(old));
    expect(await emrApi.getPatientByRoomId(57)).toBeNull();
    expect(from.mock.calls).toEqual([['rooms']]);
  });

  it('uses the current stage and chart even when the chart points back to a different stage', async () => {
    from.mockReturnValueOnce(result(direct));
    expect(await emrApi.getPatientByRoomId(57)).toMatchObject({ id: active.id, roomId: 57, room: '509', codeStatus: 'Full Code' });
    expect(from.mock.calls).toEqual([['rooms']]);
  });

  it('retains a single confirmed legacy link when the room explicitly has no direct link', async () => {
    from.mockReturnValueOnce(result(legacy)).mockReturnValueOnce(result(old));
    expect(await emrApi.getPatientByRoomId(57)).toMatchObject({ id: old.id, roomId: 57, codeStatus: 'DNI' });
  });

  it('rejects a stale reverse result for another room', async () => {
    from.mockReturnValueOnce(result(legacy)).mockReturnValueOnce(result(active));
    expect(await emrApi.getPatientByRoomId(57)).toBeNull();
  });

  it('allows the legacy scope only when it belongs to the requested room', async () => {
    from.mockReturnValueOnce(result(legacy)).mockReturnValueOnce(result(old));
    expect(await emrApi.getRoomScope(57)).toMatchObject({ id: 57, patient_id: old.id });
    from.mockReturnValueOnce(result(legacy)).mockReturnValueOnce(result(active));
    expect(await emrApi.getRoomScope(57)).toBeNull();
  });

  it('never uses a partial legacy response or an ambiguous reverse link', async () => {
    const ambiguous = result(old, { message: 'multiple rows' });
    from.mockReturnValueOnce(result(legacy)).mockReturnValueOnce(ambiguous);
    expect(await emrApi.getRoomScope(57)).toBeNull();
    from.mockReturnValueOnce(result(legacy)).mockReturnValueOnce(ambiguous);
    expect(await emrApi.getPatientByRoomId(57)).toBeNull();
  });

  it.each([{ ...direct, id: 99 }, { ...direct, patient_id: undefined }, { ...direct, patient_id: '' }])(
    'does not authorize a chart from a partial or inconsistent room lookup', async row => {
      from.mockReturnValueOnce(result(row)).mockReturnValueOnce(result(old));
      expect(await emrApi.getRoomScope(57)).toBeNull();
      expect(from.mock.calls).toEqual([['rooms']]);
    },
  );
});
