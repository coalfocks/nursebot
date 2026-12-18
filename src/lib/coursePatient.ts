import type { Patient } from '../features/emr/lib/types';
import { ageFromDateOfBirth } from './patientAge';

export type CourseProfile = {
  at: string;
  priorDob: string;
  priorKg: number | null;
  age: number;
  months?: number;
};

export function readProfile(raw: unknown): CourseProfile | undefined {
  if (!raw || typeof raw !== 'object') return;
  const p = raw as CourseProfile;
  if (!Number.isFinite(Date.parse(p.at)) || !/^\d{4}-\d\d-\d\d$/.test(p.priorDob)
    || !(p.priorKg === null || Number.isFinite(p.priorKg))
    || !Number.isInteger(p.age) || p.age < 0 || p.age > 120
    || (p.age === 0 && !(Number.isInteger(p.months) && p.months! > 0 && p.months! < 12))) return;
  return p;
}

// An encounter is a calendar day in the simulation's home timezone, independent of the viewer.
function calendar(value: string) {
  if (/^\d{4}-\d\d-\d\d$/.test(value)) return value;
  return new Intl.DateTimeFormat('sv-SE', { timeZone:'America/Phoenix', dateStyle:'short' }).format(new Date(value));
}

type Demographics = Pick<Patient, 'dateOfBirth' | 'courseProfile' | 'weightKg' | 'encounterDay'>;

export function atCaseStart<T extends Demographics | null>(
  patient: T, started?: string | null, created?: string | null,
): T {
  if (!patient?.courseProfile) return patient;
  const p = patient.courseProfile;
  const instant = started || created;
  if (!instant || !Number.isFinite(Date.parse(instant)) || Date.parse(instant) < Date.parse(p.at)) {
    return { ...patient, weightKg:p.priorKg ?? undefined, dateOfBirth:p.priorDob, courseProfile:undefined,
      encounterDay:instant && Number.isFinite(Date.parse(instant)) ? calendar(instant) : undefined };
  }
  const day = calendar(instant);
  const [year, month, date] = day.split('-').map(Number);
  let dateOfBirth: string;
  if (p.age === 0 && p.months) {
    const m = month - 1 - p.months;
    const last = new Date(Date.UTC(year, m+1, 0)).getUTCDate();
    dateOfBirth = new Date(Date.UTC(year, m, Math.min(last, date))).toISOString().slice(0, 10);
  } else {
    const anniversary = patient.dateOfBirth.slice(5,10);
    const birthYear = year - p.age - Number(anniversary > day.slice(5));
    dateOfBirth = String(birthYear) + '-' + anniversary;
  }
  return { ...patient, dateOfBirth, encounterDay:day };
}

export function currentCoursePatient<T extends Demographics>(patient: T): T {
  return atCaseStart(patient, new Date().toISOString());
}

export function courseAge(patient?: Patient | null) {
  return patient?.courseProfile?.age ?? ageFromDateOfBirth(patient?.dateOfBirth,
    patient?.encounterDay ? new Date(patient.encounterDay + 'T12:00:00') : new Date());
}

export function displayAge(patient?: Patient | null, suffix = '') {
  const age = courseAge(patient);
  if (patient?.courseProfile?.months) return patient.courseProfile.months + ' mo';
  return age === null ? null : String(age) + suffix;
}
