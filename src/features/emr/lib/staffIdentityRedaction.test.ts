import { describe, expect, it } from 'vitest';
import {
  STAFF_PLACEHOLDER as S,
  isLearnerChartView,
  learnerSafeAuthorLabel,
  simulationNoteAuthor,
  redactStaffIdentity,
} from './staffIdentityRedaction';
import type { Profile } from '../../../lib/roles';

const patientNames = ['Maria', 'Lopez'];
const r = (text: string, staffNames: string[] = []) => redactStaffIdentity(text, { staffNames, patientNames });

describe('redactStaffIdentity', () => {
  it('masks emails', () => {
    expect(r('Questions to jane.doe@hospital.example or j_doe+ld@x.org.')).toBe(`Questions to ${S} or ${S}.`);
  });

  it('masks signature lines and keeps the verb and the time', () => {
    expect(r('Electronically signed by Jane Doe, RN, BSN on 12/14/2026 at 14:30')).toBe(
      `Electronically signed by ${S} on 12/14/2026 at 14:30`,
    );
    expect(r('Signed by: Dr. Quill Ashgrove 14:30')).toBe(`Signed by: ${S} 14:30`);
    expect(r('Dictated by Omar Reyes MD')).toBe(`Dictated by ${S}`);
    expect(r('authored by Lee Park, CNM')).toBe(`authored by ${S}`);
    expect(r('Delivered by Smith at 0412')).toBe(`Delivered by ${S} at 0412`);
  });

  it('masks labeled staff headers and keeps the label and the time', () => {
    expect(r('Provider: Jane Doe')).toBe(`Provider: ${S}`);
    expect(r('Attending: Morrow Vantly, MD')).toBe(`Attending: ${S}`);
    expect(r('Nurse: Ann Lee RN 08:15')).toBe(`Nurse: ${S} 08:15`);
    expect(r('Time: 0800 | Nurse: Ann Lee | Plan: continue')).toBe(`Time: 0800 | Nurse: ${S} | Plan: continue`);
    expect(r('  attending physician: Kim Ode (on call)')).toBe(`  attending physician: ${S} (on call)`);
  });

  it('masks trailing signatures, name + credential and Dr. names', () => {
    expect(r('Plan: continue.\n— Jane Doe, RN')).toBe(`Plan: continue.\n— ${S}`);
    expect(r('Plan: continue.\n-- Jane Doe')).toBe(`Plan: continue.\n-- ${S}`);
    expect(r('Report given to Ann Lee RN at bedside.')).toBe(`Report given to ${S} at bedside.`);
    expect(r('Dr. Ashgrove notified, aware of decels.')).toBe(`${S} notified, aware of decels.`);
  });

  it('masks known staff names from structured fields even without credentials', () => {
    expect(r('Discussed with Torvin Pelsing and the family.', ['Torvin Pelsing'])).toBe(`Discussed with ${S} and the family.`);
    expect(r('torvin   pelsing reviewed the strip', ['Dr. Torvin Pelsing, MD'])).toBe(`${S} reviewed the strip`);
  });

  it('never masks the patient name', () => {
    expect(r('Maria Lopez resting comfortably. Patient: Maria Lopez', ['Maria Lopez'])).toBe(
      'Maria Lopez resting comfortably. Patient: Maria Lopez',
    );
    expect(r('Provider: Maria Lopez')).toBe('Provider: Maria Lopez');
    expect(r('Reviewed by Patient at 10:00')).toBe('Reviewed by Patient at 10:00');
  });

  it('preserves clinical prose', () => {
    const prose = [
      'G2P1 at 39+2 weeks. FHR baseline 140, moderate variability, accelerations present.',
      'Provider: notified at 1400 of BP 152/98. RN at bedside. The nurse repositioned the patient.',
      'Nurse: patient resting. Signed consent on chart. Labor and Delivery, RN aware.',
      'Pitocin 2 mU/min, SpO2 97% on RA, MD aware.',
      '— Continue to monitor',
      'Delivered by cesarean at 04:12. Reviewed by the attending.',
    ].join('\n');
    expect(r(prose, ['Student', 'Nurse', 'PLACEHOLDER Attending'])).toBe(prose);
  });

  it('is idempotent', () => {
    const text = 'Electronically signed by Jane Doe, RN at 14:30\nProvider: Ann Lee\n— Kim Ode\njane@x.org Dr. Smith';
    const once = r(text, ['Torvin Pelsing']);
    expect(once).not.toMatch(/Jane|Ann Lee|Kim Ode|jane@|Smith/);
    expect(r(once, ['Torvin Pelsing'])).toBe(once);
  });

  it('handles empty and missing input', () => {
    expect(redactStaffIdentity('')).toBe('');
    expect(redactStaffIdentity(undefined)).toBe('');
    expect(redactStaffIdentity(null)).toBe('');
    expect(redactStaffIdentity('Signed', {})).toBe('Signed');
  });
});

describe('learnerSafeAuthorLabel', () => {
  it('keeps system labels and hides people, emails and unknown values', () => {
    expect(learnerSafeAuthorLabel('Student')).toBe('Student');
    expect(learnerSafeAuthorLabel('Prior stage 1 (authored case)')).toBe('Prior stage 1 (authored case)');
    expect(learnerSafeAuthorLabel('Jane Doe, RN')).toBeNull();
    expect(learnerSafeAuthorLabel('jane@x.org')).toBeNull();
    expect(learnerSafeAuthorLabel('Unknown')).toBeNull();
    expect(learnerSafeAuthorLabel('')).toBeNull();
    expect(learnerSafeAuthorLabel(undefined)).toBeNull();
  });
});

describe('isLearnerChartView', () => {
  const p = (role: string) => ({ role }) as Profile;
  it('is true for student, test_user and an unknown/missing profile; false for admins', () => {
    expect(isLearnerChartView(p('student'))).toBe(true);
    expect(isLearnerChartView(p('test_user'))).toBe(true);
    expect(isLearnerChartView(null)).toBe(true);
    expect(isLearnerChartView(p('super_admin'))).toBe(false);
    expect(isLearnerChartView(p('school_admin'))).toBe(false);
  });
});

describe('known staff names with title and credentials', () => {
  it('masks the title and credentials together with the name', () => {
    expect(r('Signed by Synthea Staffwell, RN on 12/14 at 04:30', ['Synthea Staffwell, RN'])).toBe(`Signed by ${S} on 12/14 at 04:30`);
    expect(r('Seen by Dr. Torvin Pelsing MD today.', ['Torvin Pelsing'])).toBe(`Seen by ${S} today.`);
  });
});

describe('documented limits (conservative by design)', () => {
  it('does not mask a bare name with no title, credential, label, signature verb or structured source', () => {
    expect(r('Discussed plan with Torvin Pelsing at 04:10.')).toBe('Discussed plan with Torvin Pelsing at 04:10.');
    // The same name is masked once a structured field (author / attending) supplies it.
    expect(r('Discussed plan with Torvin Pelsing at 04:10.', ['Torvin Pelsing, MD'])).toBe(`Discussed plan with ${S} at 04:10.`);
  });
  it('does not mask ALL-CAPS names or lowercase signature values', () => {
    expect(r('Signed by JANE DOE')).toBe('Signed by JANE DOE');
    expect(r('signed by jane doe')).toBe('signed by jane doe');
  });
});

describe('display names for authored simulation notes', () => {
  const note = { type: 'Progress', title: 'Overnight progress', author: 'An Author' } as const;
  it.each(['H&P','Discharge','Progress'] as const)('labels earlier %s notes', type => {
    expect(simulationNoteAuthor({...note,type})).toBe('Dr. Yost');
  });
  it('uses the nurse alias even for unsigned nursing notes', () => {
    expect(simulationNoteAuthor({...note,type:'Nurse'})).toBe('Nurse Althea');
  });
  it('leaves student work and assignment notes alone', () => {
    expect(simulationNoteAuthor({...note,author:'Student'})).toBe('Student');
    expect(simulationNoteAuthor({...note,assignmentId:'learner'})).toBeNull();
    expect(simulationNoteAuthor({...note,overrideScope:'assignment'})).toBeNull();
  });
  it.each(['Physical therapy', 'Occupational Therapy', 'RT Assessment', 'Speech Therapy', 'Lactation', 'Nutrition', 'Social Work', 'Pharmacy'])('keeps %s separate',title=>{
    expect(simulationNoteAuthor({...note,title})).toBeNull();
  });
  it('uses consistent fictional consult bylines without exposing staff names or labeling learner work', () => {
    const consult = { ...note, id:'case-1', type:'Consult', title:'Cardiology consult' } as const;
    const name = simulationNoteAuthor(consult);
    expect(name).toMatch(/^Dr[.] [A-Za-z]+ [A-Za-z]+$/);
    expect(simulationNoteAuthor({...consult,author:'Test Person, MD'})).toBe(name);
    expect(simulationNoteAuthor({...consult,id:'case-2'})).not.toBe(name);
    expect(simulationNoteAuthor({...consult,title:'Physical therapy consult'})).toBeNull();
    expect(simulationNoteAuthor({...consult,assignmentId:'learner'})).toBeNull();
    expect(simulationNoteAuthor({...consult,author:'Student'})).toBe('Student');
  });
});
