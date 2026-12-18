import { describe, expect, it } from 'vitest';
import { atCaseStart, courseAge, displayAge, readProfile } from './coursePatient';
import type { Patient } from '../features/emr/lib/types';

const patient = {
  id: 'demo', mrn:'test', firstName:'Test', lastName:'Chart', allergies:[], gender:'Other', weightKg: 12, dateOfBirth: '2024-09-20',
  courseProfile: { at: '2026-12-18T10:00:00Z', priorDob: '2023-03-20', priorKg: 16.2, age: 2 },
} as Patient;
describe('teaching chart demographics', () => {
  it('uses the original fallback for old attempts and anchors the age to the encounter', () => {
    const prior = atCaseStart(patient, '2025-10-12T16:10:00Z');
    expect(prior.weightKg).toBe(16.2);
    expect(prior.dateOfBirth).toBe('2023-03-20');
    expect(courseAge(prior)).toBe(2);
    expect(patient.weightKg).toBe(12);
  });
  it('uses creation time for legacy history without a start', () => {
    expect(atCaseStart(patient, null, '2026-12-10').weightKg).toBe(16.2);
    expect(atCaseStart(patient, 'bad').weightKg).toBe(16.2);
  });
  it('retains zero/absent weights as unknown when going back', () => {
    expect(atCaseStart({...patient, courseProfile:{...patient.courseProfile!, priorKg:null}}, '2026-01-02').weightKg).toBeUndefined();
  });
  it('first day and last day agree even after another annual rollover', () => {
    for(const start of ['2026-12-18T10:00:00Z','2027-01-01','2027-06-30','2027-09-19','2027-09-20','2028-04-01']) {
      const p = atCaseStart({...patient, dateOfBirth:'2025-09-20'}, start);
      expect(courseAge(p)).toBe(2);
      expect(p.dateOfBirth).toBe(start >= '2027-09-20' ? '2025-09-20' : '2024-09-20');
      expect(p.weightKg).toBe(12);
    }
  });
  it('does not turn the seven-month case into a year-old child', () => {
    const p = {...patient, courseProfile:{...patient.courseProfile!, age:0, months:7}};
    expect(displayAge(atCaseStart(p,'2027-02-01'))).toBe('7 mo');
    expect(atCaseStart(p,'2027-02-01').dateOfBirth).toBe('2026-07-01');
    expect(atCaseStart(p,'2027-03-31').dateOfBirth).toBe('2026-08-31');
    expect(atCaseStart(p,'2027-09-30').dateOfBirth).toBe('2027-02-28');
  });
  it('retains the intended whole-year age across every day in the next two course cycles', () => {
    const profile = readProfile(patient.courseProfile);
    expect(profile?.age).toBe(2);
    for (let d=0; d<731; d++) {
      const day = new Date(Date.UTC(2027,0,d+1)).toISOString().slice(0,10);
      const p = atCaseStart(patient,day);
      const calculated = Number(day.slice(0,4)) - Number(p.dateOfBirth.slice(0,4)) - Number(day.slice(5)<p.dateOfBirth.slice(5));
      expect(calculated).toBe(2);
    }
  });
  it('uses the same Phoenix calendar date near midnight on a birthday', () => {
    expect(atCaseStart(patient,'2027-09-20T06:59:59Z').dateOfBirth).toBe('2024-09-20');
    expect(atCaseStart(patient,'2027-09-20T07:00:00Z').dateOfBirth).toBe('2025-09-20');
  });
  it('keeps unrelated charts untouched', () => {
    const p = {...patient,courseProfile:undefined};
    expect(atCaseStart(p,'2022-01-01')).toBe(p);
    expect(atCaseStart(null,'2022-01-01')).toBeNull();
  });
});
