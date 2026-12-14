import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicalNote, Patient } from '../lib/types';

// Learner/sandbox notes hide staff identity in what is shown; admin views and the stored notes are unchanged.
// Synthetic names only.
const { listClinicalNotes, auth } = vi.hoisted(() => ({
  listClinicalNotes: vi.fn(),
  auth: { profile: null as Record<string, unknown> | null },
}));

vi.mock('../lib/api', () => ({
  emrApi: { listClinicalNotes, addClinicalNote: vi.fn(), updateClinicalNote: vi.fn(), deleteClinicalNote: vi.fn() },
}));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: vi.fn() } }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));

import { ClinicalNotes } from './ClinicalNotes';

const patient = {
  id: 'p1', schoolId: 's1', roomId: 8901, firstName: 'Maria', lastName: 'Lopez', mrn: 'SYN-1',
  dateOfBirth: '1994-01-01', gender: 'Female', allergies: [], attendingPhysician: 'Torvin Pelsing',
} as Patient;

const NURSE_CONTENT = [
  'Maria Lopez resting, FHR baseline 140, moderate variability. Contractions q3 min.',
  'Attending: Morrow Vantly, MD',
  'Discussed plan with Torvin Pelsing at 04:10; questions to synthea.staffwell@example.test.',
  'Electronically signed by Synthea Staffwell, RN on 12/14/2026 at 04:30',
  '— Quill Ashgrove',
].join('\n');

const notes: ClinicalNote[] = [
  {
    id: 'n1', patientId: 'p1', type: 'Nurse', title: 'Nursing Note — Synthea Staffwell, RN', content: NURSE_CONTENT,
    author: 'Synthea Staffwell, RN', timestamp: '2026-12-14T04:30:00Z', signed: true,
  },
  {
    id: 'n2', patientId: 'p1', type: 'Progress', title: 'Delivery note', content: 'Kestrel Dunmore reviewed the strip. Plan: continue.',
    author: 'Kestrel Dunmore', timestamp: '2026-12-14T05:00:00Z', signed: false,
  },
  {
    id: 'n3', patientId: 'p1', type: 'Progress', title: 'Progress Note', content: 'Student reassessment at 05:10.',
    author: 'Student', timestamp: '2026-12-14T05:10:00Z', signed: true,
  },
];
const STAFF = ['Synthea Staffwell', 'Morrow Vantly', 'Torvin Pelsing', 'synthea.staffwell@example.test', 'Quill Ashgrove', 'Kestrel Dunmore'];

const renderAs = async (role: string | null) => {
  auth.profile = role ? { id: 'u1', role } : null;
  const stored = structuredClone(notes);
  listClinicalNotes.mockResolvedValue(stored);
  const view = render(<ClinicalNotes patient={patient} assignmentId="asg-1" isObgynRoom />);
  await screen.findByText('Plan: continue.', { exact: false });
  return { view, stored };
};
const allNotesPanel = () => screen.getByRole('tabpanel');

beforeEach(() => {
  listClinicalNotes.mockReset();
});

describe('ClinicalNotes staff identity (learner vs admin)', () => {
  it.each(['student', 'test_user', null])('%s: hides staff in bylines, titles and bodies; keeps prose, patient, type, signed state, times', async (role) => {
    const { stored } = await renderAs(role);
    const text = allNotesPanel().textContent ?? '';
    for (const name of STAFF) expect(text).not.toContain(name);
    expect(text).toContain('Maria Lopez resting, FHR baseline 140, moderate variability. Contractions q3 min.');
    expect(text).toContain('Attending: [staff]');
    expect(text).toContain('Discussed plan with [staff] at 04:10; questions to [staff].');
    expect(text).toContain('Electronically signed by [staff] on 12/14/2026 at 04:30');
    expect(text).toContain('Nursing Note — [staff]');
    expect(text).toContain('[staff] reviewed the strip. Plan: continue.');
    // Structured bylines: people hidden, the system "Student" label kept.
    const bylines = screen.queryAllByTestId('clinical-note-byline').map((el) => el.textContent);
    expect(bylines).toEqual(['Student']);
    // Note type and signed state still shown.
    const panel = within(allNotesPanel());
    expect(panel.getAllByText('Signed')).toHaveLength(2);
    expect(panel.getAllByText('Pending')).toHaveLength(1);
    expect(panel.getByText('Nurse')).toBeInTheDocument();
    // Stored notes are not modified.
    expect(stored).toEqual(notes);
  });

  it.each(['super_admin', 'school_admin'])('%s: everything is shown as stored', async (role) => {
    await renderAs(role);
    const text = allNotesPanel().textContent ?? '';
    for (const name of STAFF) expect(text).toContain(name);
    expect(text).toContain(NURSE_CONTENT.split('\n')[3]);
    expect(screen.getByText('Nursing Note — Synthea Staffwell, RN')).toBeInTheDocument();
    expect(screen.getAllByTestId('clinical-note-byline').map((el) => el.textContent)).toEqual([
      'Synthea Staffwell, RN',
      'Kestrel Dunmore',
      'Student',
    ]);
  });

  it('super_admin edit form opens with the stored (unredacted) title and content', async () => {
    await renderAs('super_admin');
    fireEvent.click(within(allNotesPanel()).getByRole('button', { name: 'Edit' }));
    const panel = within(allNotesPanel());
    expect((panel.getByDisplayValue('Delivery note') as HTMLInputElement).value).toBe('Delivery note');
    expect(panel.getByDisplayValue('Kestrel Dunmore reviewed the strip. Plan: continue.')).toBeInTheDocument();
  });
});
