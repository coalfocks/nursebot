import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HOSPITAL_TIMELINE_NURSE_MARKER, renderHospitalTimelineForNurse, type HospitalTimeline } from '../lib/hospitalTimeline';

// Full-room saves (create + edit) through the real handleSubmit: the nurse text written to the room, the code status
// given to an auto-created patient, and the nurse context sent to timeline materialization.
const db = vi.hoisted(() => ({
  inserts: [] as Array<{ table: string; rows: Array<Record<string, unknown>> }>,
  updates: [] as Array<{ table: string; values: Record<string, unknown> }>,
  rpc: vi.fn(async () => ({ error: null })),
}));

vi.mock('../lib/supabase', () => ({
  supabase: {
    from: (table: string) => {
      const chain = (result: () => unknown) => {
        const c: Record<string, unknown> = {};
        for (const k of ['select', 'eq', 'is', 'or', 'order', 'in', 'limit']) c[k] = () => c;
        c.single = async () => result();
        c.maybeSingle = async () => result();
        c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(resolve(result()));
        return c;
      };
      return {
        select: () => chain(() => ({ data: [], error: null })),
        insert: (rows: Array<Record<string, unknown>>) => {
          db.inserts.push({ table, rows });
          const row = table === 'rooms' ? { id: 777, ...rows[0] } : table === 'patients' ? { id: 'patient-777', ...rows[0] } : null;
          return chain(() => ({ data: row, error: null }));
        },
        update: (values: Record<string, unknown>) => {
          db.updates.push({ table, values });
          return chain(() => ({ data: values, error: null }));
        },
      };
    },
    rpc: db.rpc,
    storage: { from: () => ({ upload: vi.fn(), getPublicUrl: () => ({ data: { publicUrl: '' } }) }) },
  },
}));

vi.mock('../stores/authStore', () => ({
  useAuthStore: () => ({ profile: { id: 'admin-1', role: 'super_admin', school_id: 'school-1' }, activeSchoolId: 'school-1' }),
}));
vi.mock('../hooks/useSchools', () => ({
  useSchools: () => ({ schools: [{ id: 'school-1', name: 'Synthetic School', display_name: 'Synthetic School' }] }),
  getSchoolDisplayName: (school: { name: string }) => school.name,
}));
// The visual timeline editor is replaced by a JSON textarea so a valid authored course can be supplied directly.
vi.mock('./HospitalTimelineEditor', () => ({
  HospitalTimelineEditor: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea aria-label="Timeline JSON" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import RoomEditor from './RoomEditor';

const course: HospitalTimeline = {
  encounterType: 'inpatient',
  stayDays: 1,
  priorContextHours: 12,
  entries: [
    { id: 'admit', kind: 'admission', hospitalDay: 1, relativeHoursBeforeEncounter: 20, title: 'Admission H&P', content: 'Admitted with pneumonia.' },
    { id: 'page', kind: 'nurse_page', hospitalDay: 1, relativeHoursBeforeEncounter: 2, title: 'Page', content: 'New hypoxia.' },
  ],
};
const BLOCK = renderHospitalTimelineForNurse(course);
const DNR_NURSE = "Hi doctor, it's Jamie on 4 West. Patient is DNR/DNI per POLST; family at bedside.";
const OPENER = "Hi doctor, it's Jamie, the night nurse. I'm calling about Mr. Synthetic in 402.";

const roomFixture = (over: Record<string, unknown> = {}) => ({
  id: 402, room_number: '402', school_id: 'school-1', learner_program: 'medical', role: 'student', objective: 'Old objective',
  style: 'Concise', context: `${OPENER}\n\n${BLOCK}`, nurse_context: `${OPENER}\n\n${BLOCK}`, emr_context: null,
  specialty_id: null, specialty_ids: null, difficulty_level: null, expected_diagnosis: null, expected_treatment: null,
  case_goals: null, progress_note: null, completion_hint: null, bedside_hint: null, bedside_requirement: 'situational',
  patient_conversation_enabled: false, patient_conversation_prompt: null, consultant_response_prompt: null, orders_config: null,
  is_active: true, pdf_url: null, available_school_ids: ['school-1'], continues_from: null, patient_id: 'patient-402',
  initial_vitals: null, created_at: null, updated_at: null, encounter_type: 'inpatient', hospital_stay_days: 1,
  hospital_timeline: course, ...over,
}) as never;

const submit = () => fireEvent.submit(screen.getByLabelText('Nurse Context').closest('form') as HTMLFormElement);
const roomWrites = () => [
  ...db.inserts.filter((c) => c.table === 'rooms').map((c) => c.rows[0]),
  ...db.updates.filter((c) => c.table === 'rooms' && 'nurse_context' in c.values).map((c) => c.values),
];
const standaloneMarkers = (text: unknown) => String(text).split('\n').filter((l) => l.trim() === HOSPITAL_TIMELINE_NURSE_MARKER).length;

describe('RoomEditor full save: nurse text and new-patient code status', () => {
  beforeEach(() => {
    db.inserts = [];
    db.updates = [];
    db.rpc.mockClear();
    vi.stubGlobal('alert', vi.fn());
  });

  it('CREATE with DNR/DNI nurse context keeps the text, flags the conflict and does not default to Full Code', async () => {
    render(<RoomEditor room={null} onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/Room Number/i), { target: { value: 'QA-DNR' } });
    fireEvent.change(screen.getByLabelText('Nurse Context'), { target: { value: DNR_NURSE } });
    fireEvent.change(screen.getByLabelText('Timeline JSON'), { target: { value: JSON.stringify(course) } });
    fireEvent.change(screen.getByLabelText(/Create new patient/i), { target: { value: 'Sam Synthetic' } });
    submit();

    await waitFor(() => expect(db.inserts.some((c) => c.table === 'patients')).toBe(true));
    const [roomRow] = db.inserts.find((c) => c.table === 'rooms')!.rows;
    expect(roomRow.nurse_context).toBe(`${DNR_NURSE}\n\n${BLOCK}`);
    expect(roomRow.context).toBe(`${DNR_NURSE}\n\n${BLOCK}`);
    const [patient] = db.inserts.find((c) => c.table === 'patients')!.rows;
    expect(patient.code_status).toBeNull();
    expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/left undocumented/));
    await waitFor(() => expect(db.rpc).toHaveBeenCalledWith('materialize_hospital_timeline', expect.objectContaining({
      p_nurse_context: `${DNR_NURSE}\n\n${BLOCK}`,
    })));
  });

  it('CREATE without code-status language still gets Full Code and no alert', async () => {
    render(<RoomEditor room={null} onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/Room Number/i), { target: { value: 'QA-FULL' } });
    fireEvent.change(screen.getByLabelText('Nurse Context'), { target: { value: OPENER } });
    fireEvent.change(screen.getByLabelText('Timeline JSON'), { target: { value: JSON.stringify(course) } });
    fireEvent.change(screen.getByLabelText(/Create new patient/i), { target: { value: 'Sam Synthetic' } });
    submit();

    await waitFor(() => expect(db.inserts.some((c) => c.table === 'patients')).toBe(true));
    expect(db.inserts.find((c) => c.table === 'rooms')!.rows[0].nurse_context).toBe(`${OPENER}\n\n${BLOCK}`);
    expect(db.inserts.find((c) => c.table === 'patients')!.rows[0].code_status).toBe('Full Code');
    expect(window.alert).not.toHaveBeenCalled();
  });

  it('EDIT of an unrelated field keeps the existing opener and a single authored-course block', async () => {
    render(<RoomEditor room={roomFixture()} onSave={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/^Objective/i), { target: { value: 'New objective' } });
    submit();

    await waitFor(() => expect(roomWrites()).toHaveLength(1));
    const [written] = roomWrites();
    expect(written.objective).toBe('New objective');
    expect(written.nurse_context).toBe(`${OPENER}\n\n${BLOCK}`);
    expect(written.context).toBe(`${OPENER}\n\n${BLOCK}`);
    expect(db.rpc).not.toHaveBeenCalled(); // timeline unchanged -> no re-materialization
    for (const update of db.updates) expect(update.values).not.toHaveProperty('code_status');
  });

  it('repeated full saves of the same timeline are idempotent (3 saves, identical nurse text)', async () => {
    let current = roomFixture({ nurse_context: DNR_NURSE, context: DNR_NURSE });
    const saved: unknown[] = [];
    for (let i = 0; i < 3; i += 1) {
      db.updates = [];
      const { unmount } = render(<RoomEditor room={current} onSave={vi.fn()} onCancel={vi.fn()} />);
      fireEvent.change(screen.getByLabelText(/^Objective/i), { target: { value: `Objective v${i}` } });
      submit();
      await waitFor(() => expect(roomWrites()).toHaveLength(1));
      saved.push(roomWrites()[0].nurse_context);
      current = roomFixture({ nurse_context: roomWrites()[0].nurse_context, context: roomWrites()[0].context });
      unmount();
    }
    expect(saved).toEqual([`${DNR_NURSE}\n\n${BLOCK}`, `${DNR_NURSE}\n\n${BLOCK}`, `${DNR_NURSE}\n\n${BLOCK}`]);
    expect(standaloneMarkers(saved[2])).toBe(1);
  });
});
