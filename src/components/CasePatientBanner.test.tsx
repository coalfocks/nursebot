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

  it('labels the fallback value only when the patient record supplies the weight', () => {
    const props = { roomNumber: '402', patient: { ...patient, weightKg: 16.2 }, onBack: vi.fn() };
    const { rerender } = render(<CasePatientBanner {...props} weight="loading" />);
    expect(screen.queryByText('Weight on file')).toBeNull();
    rerender(<CasePatientBanner {...props} weight={{ status: 'known', source: 'patient', kg: 16.2 }} />);
    expect(screen.getByText('Weight on file')).toBeInTheDocument();
    expect(screen.getByTestId('banner-weight')).toHaveTextContent('16.2 kg');
    rerender(<CasePatientBanner {...props} weight={{ status: 'known', source: 'vitals', kg: 12, chartedAt: '2026-12-10T00:00:00Z' }} />);
    expect(screen.queryByText('Weight on file')).toBeNull();
    expect(screen.getByTestId('banner-weight')).toHaveTextContent('12 kg');
    rerender(<CasePatientBanner {...props} weight={{ status: 'unavailable' }} />);
    expect(screen.queryByText('Weight on file')).toBeNull();
    expect(screen.queryByText('16.2 kg')).toBeNull();
  });

  it('shows explicit placeholders (never a guess) for a missing code status or weight', () => {
    render(<CasePatientBanner roomNumber="412" patient={{ ...patient, codeStatus: undefined, weightKg: undefined }} onBack={vi.fn()} />);
    expect(screen.getByTestId('banner-code-status')).toHaveTextContent('Not documented');
    expect(screen.getByTestId('banner-code-status').className).not.toContain('amber');
    expect(screen.getByTestId('banner-weight')).toHaveTextContent('Not recorded');
    expect(screen.queryByText('Full Code')).toBeNull();
  });

  it('shows a stored "Full code" in canonical form without the non-Full-Code highlight', () => {
    render(<CasePatientBanner roomNumber="00" patient={{ ...patient, codeStatus: 'Full Code' }} onBack={vi.fn()} />);
    expect(screen.getByTestId('banner-code-status')).toHaveTextContent('Full Code');
    expect(screen.getByTestId('banner-code-status').className).not.toContain('amber');
  });

  it('highlights a non-Full-Code status and keeps unknown authored text verbatim', () => {
    const { unmount } = render(<CasePatientBanner roomNumber="412" patient={patient} onBack={vi.fn()} />);
    expect(screen.getByTestId('banner-code-status').className).toContain('amber');
    unmount();
    render(<CasePatientBanner roomNumber="412" patient={{ ...patient, codeStatus: 'Comfort care' }} onBack={vi.fn()} />);
    expect(screen.getByTestId('banner-code-status')).toHaveTextContent('Comfort care');
  });

  it('shows the resolved (charted) weight over the patient record and a neutral placeholder while loading', () => {
    const { rerender } = render(<CasePatientBanner roomNumber="402" patient={{ ...patient, weightKg: 16.2 }} weight="loading" onBack={vi.fn()} />);
    expect(screen.getByTestId('banner-weight')).toHaveTextContent('…');
    expect(screen.queryByText('16.2 kg')).toBeNull(); // the record weight never flashes first
    rerender(
      <CasePatientBanner
        roomNumber="402"
        patient={{ ...patient, weightKg: 16.2 }}
        weight={{ status: 'known', kg: 12, source: 'vitals', chartedAt: '2026-10-02T06:15:00Z', patientRecordKg: 16.2 }}
        onBack={vi.fn()}
      />,
    );
    expect(screen.getByTestId('banner-weight')).toHaveTextContent('12 kg');
    expect(screen.queryByText(/16\.2/)).toBeNull(); // the discrepancy note is educator-only (EMR header), not the learner banner
  });

  it('trims routine facts in compact mode, keeps the back action, and never hides allergies', () => {
    const onBack = vi.fn();
    render(<CasePatientBanner roomNumber="412" patient={patient} compact onBack={onBack} />);
    // routine facts are dropped from the one-line banner
    for (const text of ['SIM-1', 'DNR', '72 kg']) {
      expect(screen.getByText(text).parentElement?.className).toContain('hidden');
    }
    // allergy label and value stay visible (not hidden by the list or the item)
    const allergyValue = screen.getByText('Penicillin');
    expect(allergyValue.parentElement?.className).not.toContain('hidden');
    expect(allergyValue.closest('dl')?.className).not.toContain('hidden');
    expect(screen.getByText('Allergies').parentElement?.className).not.toContain('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Back to assignments' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('keeps the allergy row visible in compact mode even when none are recorded', () => {
    render(<CasePatientBanner roomNumber="412" patient={{ ...patient, allergies: [] }} compact onBack={vi.fn()} />);
    expect(screen.getByText('Allergies').parentElement?.className).not.toContain('hidden');
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('shows every fact when not compact', () => {
    render(<CasePatientBanner roomNumber="412" patient={patient} onBack={vi.fn()} />);
    for (const text of ['SIM-1', 'DNR', '72 kg', 'Penicillin']) {
      expect(screen.getByText(text).parentElement?.className).not.toContain('hidden');
    }
  });

  it('computes age from date of birth', () => {
    expect(ageFromDateOfBirth('2000-06-15', new Date('2026-06-14T12:00:00'))).toBe(25);
    expect(ageFromDateOfBirth('2000-06-15', new Date('2026-06-15T12:00:00'))).toBe(26);
    expect(ageFromDateOfBirth('not-a-date')).toBeNull();
  });
});

it.each([false, true])('wraps the full name and allergy list without clipping (compact %s)', compact => {
  const name = 'Sample-Demonstration, Alexandra-Michelle';
  const allergies = ['Ceftriaxone (anaphylaxis)', 'Penicillin (hives)', 'Latex (swelling)'];
  render(<CasePatientBanner roomNumber="402" compact={compact} onBack={vi.fn()}
    patient={{ ...patient, firstName: 'Alexandra-Michelle', lastName: 'Sample-Demonstration', allergies }} />);
  const banner = screen.getByTestId('case-patient-banner');
  for (const value of [screen.getByRole('heading', { name }), screen.getByText(allergies.join(', '))]) {
    expect(value).not.toHaveClass('truncate');
    expect(value).toHaveClass('[overflow-wrap:anywhere]');
  }
  expect(banner).toHaveClass('overflow-y-auto');
  expect(banner).toHaveAttribute('tabindex', '0');
});
