import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicalNote, Patient } from '../lib/types';

// Chart readers mask staff names. Admin edit fields and the original notes stay intact.
// Synthetic names only.
const { listChartNotes, auth } = vi.hoisted(() => ({
  listChartNotes: vi.fn(),
  auth: { profile: null as Record<string, unknown> | null },
}));

vi.mock('../lib/api', () => ({
  emrApi: { listChartNotes, addClinicalNote: vi.fn(), updateClinicalNote: vi.fn(), deleteClinicalNote: vi.fn() },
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
  listChartNotes.mockResolvedValue(stored);
  const view = render(<ClinicalNotes patient={patient} assignmentId="asg-1" isObgynRoom />);
  await screen.findByLabelText('Select a note');
  return { view, stored };
};
const allNotesPanel = () => screen.getByRole('tabpanel');

beforeEach(() => {
  listChartNotes.mockReset();
});

describe('ClinicalNotes staff identity (learner vs admin)', () => {
  it.each(['student', 'test_user', null])('%s: hides staff in bylines, titles and bodies; keeps prose, patient, type, signed state, times', async (role) => {
    const { stored } = await renderAs(role);
    const panel = allNotesPanel();
    const checkVisible = () => {
      for (const name of STAFF) expect(panel.textContent).not.toContain(name);
    };
    checkVisible();
    expect(panel.textContent).toContain('Maria Lopez resting, FHR baseline 140, moderate variability. Contractions q3 min.');
    expect(panel.textContent).toContain('Attending: [staff]');
    expect(panel.textContent).toContain('Discussed plan with [staff] at 04:10; questions to [staff].');
    expect(panel.textContent).toContain('Electronically signed by [staff] on 12/14/2026 at 04:30');
    expect(panel.textContent).toContain('Nursing Note — [staff]');
    expect(screen.getByTestId('clinical-note-byline')).toHaveTextContent('Nurse Althea');
    expect(within(panel).getByText('Signed')).toBeVisible();
    fireEvent.change(screen.getByLabelText('Select a note'), {target:{value:'n2'}});
    checkVisible();
    expect(panel.textContent).toContain('[staff] reviewed the strip. Plan: continue.');
    expect(screen.getByTestId('clinical-note-byline')).toHaveTextContent('Dr. Yost');
    expect(within(panel).getByText('Pending')).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'Expand'}));
    expect(screen.getByRole('dialog').textContent).not.toContain('Kestrel Dunmore');
    expect(screen.getByRole('dialog').textContent).toContain('[staff] reviewed the strip.');
    fireEvent.click(screen.getByRole('button',{name:'Back to chart'}));
    fireEvent.change(screen.getByLabelText('Select a note'),{target:{value:'n3'}});
    checkVisible();
    expect(screen.getByTestId('clinical-note-byline')).toHaveTextContent('Student');
    expect(within(panel).getByText('Signed')).toBeVisible();
    expect(stored).toEqual(notes);
  });

  it.each(['super_admin','school_admin'])('%s: uses simulated bylines without modifying the saved attribution',async role=>{
    const {stored}=await renderAs(role);
    for (const name of STAFF) expect(allNotesPanel().textContent).not.toContain(name);
    expect(screen.getByTestId('clinical-note-byline')).toHaveTextContent('Nurse Althea');
    fireEvent.change(screen.getByLabelText('Select a note'),{target:{value:'n2'}});
    expect(screen.getByTestId('clinical-note-byline')).toHaveTextContent('Dr. Yost');
    expect(stored).toEqual(notes);
  });

  it('super_admin edit form opens with the stored (unredacted) title and content', async () => {
    await renderAs('super_admin');
    fireEvent.change(screen.getByLabelText('Select a note'),{target:{value:'n2'}});
    fireEvent.click(within(allNotesPanel()).getByRole('button', { name: 'Edit' }));
    const panel = within(allNotesPanel());
    expect((panel.getByDisplayValue('Delivery note') as HTMLInputElement).value).toBe('Delivery note');
    expect(panel.getByDisplayValue('Kestrel Dunmore reviewed the strip. Plan: continue.')).toBeInTheDocument();
  });
});
