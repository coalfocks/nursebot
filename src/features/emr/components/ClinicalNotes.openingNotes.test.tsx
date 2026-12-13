import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Patient } from '../lib/types';

// Wiring only: who sees opening-notes authoring vs the read-only attempt panel inside Notes.
const { auth } = vi.hoisted(() => ({ auth: { profile: null as null | { id: string; role: string } } }));
vi.mock('../../../stores/authStore', () => ({ useAuthStore: () => auth }));
vi.mock('../lib/api', () => ({ emrApi: { listClinicalNotes: vi.fn(async () => []), addClinicalNote: vi.fn(), updateClinicalNote: vi.fn(), deleteClinicalNote: vi.fn() } }));
vi.mock('../../../lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }));
vi.mock('./OpeningNotesAuthoring', () => ({ OpeningNotesAuthoringSection: (p: { roomId: number }) => <div data-testid="authoring-stub">{p.roomId}</div> }));
vi.mock('./OpeningNotesAttemptPanel', () => ({ OpeningNotesAttemptPanel: (p: { assignmentId: string }) => <div data-testid="attempt-stub">{p.assignmentId}</div> }));
const { ClinicalNotes } = await import('./ClinicalNotes');

const patient: Patient = { id: 'p1', schoolId: 's1', roomId: 4102, firstName: 'Syn', lastName: 'P', mrn: 'M', dateOfBirth: '1990-01-01', gender: 'Other', allergies: [] };

describe('ClinicalNotes opening-notes wiring', () => {
  beforeEach(() => { auth.profile = null; });

  it('Super Admin (always forceBaseline) gets authoring for the room/stage', () => {
    auth.profile = { id: 'sa', role: 'super_admin' };
    render(<ClinicalNotes patient={patient} forceBaseline />);
    expect(screen.getByTestId('authoring-stub').textContent).toBe('4102');
    expect(screen.queryByTestId('attempt-stub')).toBeNull();
  });

  it('learner in an attempt gets only the read-only attempt panel', () => {
    auth.profile = { id: 'u1', role: 'student' };
    render(<ClinicalNotes patient={patient} assignmentId="a1" />);
    expect(screen.getByTestId('attempt-stub').textContent).toBe('a1');
    expect(screen.queryByTestId('authoring-stub')).toBeNull();
  });

  it('school admin sees neither (no authoring, no learner panel)', () => {
    auth.profile = { id: 'adm', role: 'school_admin' };
    render(<ClinicalNotes patient={patient} assignmentId="a1" />);
    expect(screen.queryByTestId('authoring-stub')).toBeNull();
    expect(screen.queryByTestId('attempt-stub')).toBeNull();
  });
});
