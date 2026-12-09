import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CasePatientBanner } from './CasePatientBanner';
import { ageFromDateOfBirth } from '../lib/patientAge';
import type { Patient } from '../features/emr/lib/types';

const patient: Patient = {
  id: 'p1',
  mrn: 'SIM-1',
  firstName: 'Dana',
  lastName: 'Synthetic',
  dateOfBirth: '1957-03-14',
  gender: 'Female',
  allergies: ['Penicillin'],
  codeStatus: 'DNR',
  weightKg: 72,
};

describe('CasePatientBanner', () => {
  it('shows only room/status context before the EMR patient is linked', () => {
    render(<CasePatientBanner roomNumber="412" caseContext="General Practice - Standard difficulty" onBack={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Room 412' })).toBeInTheDocument();
    expect(screen.queryByText('MRN')).toBeNull();
    expect(screen.queryByText('Allergies')).toBeNull();
  });

  it('shows existing patient facts and is sticky', () => {
    render(<CasePatientBanner roomNumber="412" patient={patient} onBack={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Synthetic, Dana' })).toBeInTheDocument();
    expect(screen.getByText('Room 412')).toBeInTheDocument();
    expect(screen.getByText('SIM-1')).toBeInTheDocument();
    expect(screen.getByText('DNR')).toBeInTheDocument();
    expect(screen.getByText('Penicillin')).toBeInTheDocument();
    expect(screen.getByText('72 kg')).toBeInTheDocument();
    expect(screen.getByTestId('case-patient-banner').className).toContain('sticky');
  });

  it('does not render fields the case does not have', () => {
    render(<CasePatientBanner roomNumber="412" patient={{ ...patient, codeStatus: undefined, weightKg: undefined }} onBack={vi.fn()} />);
    expect(screen.queryByText('Code')).toBeNull();
    expect(screen.queryByText('Wt')).toBeNull();
  });

  it('collapses facts in compact mode and keeps the back action', () => {
    const onBack = vi.fn();
    render(<CasePatientBanner roomNumber="412" patient={patient} compact onBack={onBack} />);
    expect(screen.getByText('SIM-1').closest('dl')?.className).toContain('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Back to assignments' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('computes age from date of birth', () => {
    expect(ageFromDateOfBirth('2000-06-15', new Date('2026-06-14T12:00:00'))).toBe(25);
    expect(ageFromDateOfBirth('2000-06-15', new Date('2026-06-15T12:00:00'))).toBe(26);
    expect(ageFromDateOfBirth('not-a-date')).toBeNull();
  });
});
