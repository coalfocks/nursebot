import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HOSPITAL_TIMELINE_NURSE_MARKER, renderHospitalTimelineForNurse, type HospitalTimeline } from '../lib/hospitalTimeline';

// Case Builder publish through the real handler: the nurse text written to the room keeps the authored DNR/DNI
// language (authored-course block appended once), the new patient is not defaulted to Full Code, and an existing
// patient row is never rewritten.
const db = vi.hoisted(() => ({
  role: 'super_admin',
  blueprint: null as Record<string, unknown> | null,
  existingPatient: null as { id: string } | null,
  inserts: [] as Array<{ table: string; rows: Array<Record<string, unknown>> }>,
  updates: [] as Array<{ table: string; values: Record<string, unknown> }>,
  rpc: vi.fn(async () => ({ error: null })),
  linkedPatientId: null as string | null,
}));

vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ user: { id: 'admin-1' }, profile: { id: 'admin-1', role: db.role, school_id: db.role === 'super_admin' ? null : 'school-1' }, activeSchoolId: 'school-1' }),
}));
vi.mock('../components/admin/AdminLayout', () => ({ default: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock('../components/admin/SchoolScopeSelector', () => ({ default: () => null }));
vi.mock('../components/HospitalTimelineEditor', () => ({ HospitalTimelineEditor: () => null }));
vi.mock('../lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const chain = (single: () => unknown, many: () => unknown = () => ({ data: [], error: null })) => {
        const c: Record<string, unknown> = {};
        for (const k of ['select', 'eq', 'is', 'or', 'order', 'in', 'limit', 'neq']) c[k] = () => c;
        c.single = async () => single();
        c.maybeSingle = async () => single();
        c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resolve(many()));
        return c;
      };
      return {
        select: () => {
          if (table === 'case_blueprints') return chain(() => ({ data: db.blueprint, error: null }), () => ({ data: [db.blueprint], error: null }));
          if (table === 'patients') return chain(() => ({ data: db.existingPatient, error: null }));
          if (table === 'rooms') return chain(() => ({ data: db.linkedPatientId === null ? null : { patient_id: db.linkedPatientId }, error: null }));
          return chain(() => ({ data: null, error: null }));
        },
        insert: (rows: Array<Record<string, unknown>>) => {
          db.inserts.push({ table, rows });
          if (table === 'patients') db.linkedPatientId = String(rows[0].id);
          const row = table === 'rooms' ? { id: 901, patient_id: null, school_id: 'school-1', case_blueprint_id: rows[0].case_blueprint_id } : { id: rows[0].id };
          return chain(() => ({ data: row, error: null }), () => ({ data: null, error: null }));
        },
        update: (values: Record<string, unknown>) => {
          db.updates.push({ table, values });
          if (table === 'rooms' && 'patient_id' in values) db.linkedPatientId = String(values.patient_id);
          return chain(() => ({ data: values, error: null }), () => ({ data: null, error: null }));
        },
        delete: () => chain(() => ({ data: null, error: null }), () => ({ data: null, error: null })),
      };
    },
    rpc: db.rpc,
    functions: { invoke: vi.fn(async () => ({ data: null, error: null })) },
  },
}));

import CaseBuilder from './CaseBuilder';

const course: HospitalTimeline = {
  encounterType: 'inpatient',
  stayDays: 1,
  priorContextHours: 12,
  entries: [
    { id: 'admit', kind: 'admission', hospitalDay: 1, relativeHoursBeforeEncounter: 20, title: 'Admission H&P', content: 'Admitted with pneumonia.' },
    { id: 'page', kind: 'nurse_page', hospitalDay: 1, relativeHoursBeforeEncounter: 2, title: 'Page', content: 'New hypoxia.' },
  ],
};
const OPENER = "Hi doctor, it's Jamie on 4 West calling about the patient in 501.";
const FACT = 'Patient is DNR/DNI per signed POLST.';

const blueprint = (patient: Record<string, unknown> = {}) => ({
  id: 'bp-1', title: 'Synthetic pneumonia', school_id: 'school-1', room_number: '501', specialty: 'Medicine', difficulty: 'moderate',
  objectives: 'Recognise hypoxia', progress_note: null, created_at: '2026-12-14T00:00:00Z', generated_at: '2026-12-14T00:00:00Z',
  continues_from_room_id: null, source_patient_id: null, encounter_type: 'inpatient', hospital_stay_days: 1, hospital_timeline: course,
  bedside_requirement: 'situational',
  generation_package: {
    patient: { demographics: { firstName: 'Sam', lastName: 'Synthetic', dateOfBirth: '1950-02-03', gender: 'Other' }, ...patient },
    emr: {}, event: { trigger: 'Desaturation overnight.' }, orders: {}, bedside: { patientChatEnabled: false },
    nurse_chat: { initialMessage: OPENER, knownFacts: [FACT] }, evaluation: {},
  },
});

async function publish() {
  render(<CaseBuilder />);
  const button = await screen.findByRole('button', { name: /Publish/ });
  await waitFor(() => expect(button).not.toBeDisabled());
  fireEvent.click(button);
  await waitFor(() => expect(db.rpc).toHaveBeenCalledWith('materialize_hospital_timeline', expect.anything()));
}

describe('CaseBuilder publish: nurse text and new-patient code status', () => {
  beforeEach(() => {
    db.role = 'super_admin';
    db.inserts = [];
    db.updates = [];
    db.existingPatient = null;
    db.linkedPatientId = null;
    db.rpc.mockClear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('blocks school administrators from publishing through Case Builder, including at the owning school', () => {
    db.role = 'school_admin';
    render(<MemoryRouter><CaseBuilder /></MemoryRouter>);
    expect(screen.getByTestId('case-authoring-blocked')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Publish/ })).not.toBeInTheDocument();
    expect(db.inserts).toHaveLength(0);
    expect(db.updates).toHaveLength(0);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('keeps the DNR/DNI nurse text, flags the conflict and leaves code status unset (no Full Code default)', async () => {
    db.blueprint = blueprint();
    await publish();
    const [roomRow] = db.inserts.find((c) => c.table === 'rooms')!.rows;
    const expected = `${OPENER}\n\n${FACT}\n\n${renderHospitalTimelineForNurse(course)}`;
    expect(roomRow.nurse_context).toBe(expected);
    expect(String(roomRow.nurse_context).split('\n').filter((l) => l.trim() === HOSPITAL_TIMELINE_NURSE_MARKER)).toHaveLength(1);
    const [patient] = db.inserts.find((c) => c.table === 'patients')!.rows;
    expect(patient.code_status).toBeNull();
    expect(console.warn).toHaveBeenCalledWith('[CASE_CODE_STATUS_CONFLICT]', expect.stringMatching(/left undocumented/));
    expect(db.rpc).toHaveBeenCalledWith('materialize_hospital_timeline', expect.objectContaining({ p_nurse_context: expected }));
  });

  it('an authored status still wins over the case text', async () => {
    db.blueprint = blueprint({ codeStatus: 'dnr / dni' });
    await publish();
    expect(db.inserts.find((c) => c.table === 'patients')!.rows[0].code_status).toBe('DNR/DNI');
  });

  it('does not overwrite an existing patient (no insert, no code_status update)', async () => {
    db.blueprint = blueprint();
    db.existingPatient = { id: 'existing-patient' };
    db.linkedPatientId = null;
    await publish();
    expect(db.inserts.some((c) => c.table === 'patients')).toBe(false);
    for (const update of db.updates) expect(update.values).not.toHaveProperty('code_status');
  });
});
