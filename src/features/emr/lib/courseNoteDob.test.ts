import { describe, expect, it } from 'vitest';
import { atCaseStart } from '../../../lib/coursePatient';
import { admissionNarrative, courseNoteDob } from './courseNoteDob';

const patient = { dateOfBirth: '2022-07-18',
  courseProfile: { at: '2026-12-18T00:00:00Z', priorDob: '2022-07-18', priorKg: null, age: 3 } };
const active = atCaseStart(patient, '2026-12-19');
const note = { type: 'H&P', signed: false, author: 'Unknown' } as const;
const body = 'Patient Name: Example\r\nDOB: July 18, 2022\r\nAge: 3 years\r\nSeen July 18, 2022';

describe('teaching note birth dates', () => {
  it('matches the header only on a DOB line in the opening demographics', () => {
    expect(courseNoteDob(body, active, note)).toBe(body.replace('DOB: July 18, 2022', 'DOB: July 18, 2023'));
    expect(courseNoteDob('Date of birth: 7/18/2022', active, {...note, type: 'Nurse'})).toBe('Date of birth: 7/18/2023');
    expect(courseNoteDob('DOB: 2022-07-18', atCaseStart(patient, '2027-08-01'), note)).toBe('DOB: 2024-07-18');
  });
  it('leaves historical, unenrolled, nonmatching and unrelated dates intact', () => {
    expect(courseNoteDob(body, atCaseStart(patient, '2026-10-01'), note)).toBe(body);
    expect(courseNoteDob(body, { dateOfBirth: '2023-07-18' }, note)).toBe(body);
    for (const line of ['DOB: 7/17/2022','Sibling DOB: 7/18/2022','DOB: 7/18/2022 unverified','\n'.repeat(12)+body]) {
      expect(courseNoteDob(line, active, note)).toBe(line);
    }
  });
  it('does not alter signed records, assignment notes or learner prose', () => {
    for (const change of [{signed:true}, {assignmentId:'x'}, {overrideScope:'assignment'}, {author:'Learner'}, {type:'Progress'}] as const) {
      expect(courseNoteDob(body, active, {...note,...change})).toBe(body);
    }
  });
});

it('keeps age, clinical dates and the original record while omitting H&P demographics and teaching cues', () => {
  const line = 'Name | DOB 07/18/2022 | Age 3 | Full code';
  expect(admissionNarrative(line,note)).toBe('Name | Age 3 | Full code');
  expect(admissionNarrative(body,note)).toBe('Patient Name: Example\n\nAge: 3 years\nSeen July 18, 2022');
  expect(admissionNarrative('Date: 10/12/2026, 09:00 | Service: Obstetrics',note)).toBe('Service: Obstetrics');
  expect(admissionNarrative(line,{...note,type:'Progress'})).toBe(line);
  const hint = 'Sustained atrial fibrillation and event-specific therapy are not present at this baseline.';
  expect(admissionNarrative('Reassess. '+hint,note)).toBe('Reassess.');
  expect(admissionNarrative(hint,{...note,assignmentId:'x'})).toBe(hint);
});

it('preserves date-prefixed prose and leaves signed, learner and assignment content alone', () => {
  for (const text of ['Date: 12/18/2026 – anticoagulation held for active bleeding',
    'DOB: 02/18/1991 listed incorrectly per patient','Date: 12/18/2026, 14:00 ECG obtained']) {
    expect(admissionNarrative(text,note)).toBe(text);
  }
  for (const change of [{signed:true},{assignmentId:'a'},{overrideScope:'assignment'},{author:'Learner'}] as const) {
    expect(admissionNarrative(body,{...note,...change})).toBe(body);
  }
  expect(admissionNarrative('Reassess perfusion; the later overnight examination is not documented here.',note)).toBe('Reassess perfusion.');
});
