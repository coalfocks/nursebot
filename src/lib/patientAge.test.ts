import { describe, expect, it } from 'vitest';
import { ageFromDateOfBirth } from './patientAge';

// A date-only DOB is a calendar date. These must hold in every timezone
// (CI is run under TZ=UTC, America/Phoenix and Asia/Tokyo).
describe('ageFromDateOfBirth', () => {
  it('turns the age over on the birthday, not a day early or late', () => {
    expect(ageFromDateOfBirth('2000-06-15', new Date(2026, 5, 14, 12))).toBe(25);
    expect(ageFromDateOfBirth('2000-06-15', new Date(2026, 5, 15, 0, 0, 1))).toBe(26);
    expect(ageFromDateOfBirth('2000-06-15', new Date(2026, 5, 15, 23, 59))).toBe(26);
    expect(ageFromDateOfBirth('2000-06-15', new Date(2026, 5, 16, 12))).toBe(26);
  });

  it('handles year boundaries', () => {
    expect(ageFromDateOfBirth('2000-01-01', new Date(2026, 0, 1, 0, 0, 1))).toBe(26);
    expect(ageFromDateOfBirth('2000-12-31', new Date(2026, 11, 30, 12))).toBe(25);
    expect(ageFromDateOfBirth('2000-12-31', new Date(2026, 11, 31, 12))).toBe(26);
  });

  it('accepts a timestamp-style DOB by its calendar date', () => {
    expect(ageFromDateOfBirth('2000-06-15T00:00:00Z', new Date(2026, 5, 15, 12))).toBe(26);
    expect(ageFromDateOfBirth('2000-06-15T00:00:00Z', new Date(2026, 5, 14, 12))).toBe(25);
  });

  it('returns null for missing or invalid values and never goes negative', () => {
    expect(ageFromDateOfBirth(undefined)).toBeNull();
    expect(ageFromDateOfBirth(null)).toBeNull();
    expect(ageFromDateOfBirth('')).toBeNull();
    expect(ageFromDateOfBirth('not-a-date')).toBeNull();
    expect(ageFromDateOfBirth('2000-02-31')).toBeNull();
    expect(ageFromDateOfBirth('2030-01-01', new Date(2026, 5, 15))).toBe(0);
  });
});
