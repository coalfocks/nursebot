import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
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


const cue = 'NURSING MEDICATION ADMINISTRATION — Hospital day 2, evening (T−30 minutes)\nLast dose at 18:35. Recheck in 30 minutes.';
const firstNight = 'PRE-OPENING NURSING NOTE — T−3 hours, first inpatient night';
async function check(record: Partial<ClinicalNote>, role='student') {
  auth.profile={role,id:'test'};
  const original={ id:'one', type:'Nurse',patientId:patient.id, title:'Nurse Note',author:'Nurse',content:cue,signed:true,...record };
  const saved=structuredClone(original);
  listChartNotes.mockResolvedValue([original]);
  render(<ClinicalNotes patient={patient} assignmentId="example" />);
  const byline=await screen.findByTestId('clinical-note-byline');
  const text=()=> screen.getByRole('region',{name:'Note text'}).textContent;
  expect(original).toEqual(saved);
  return {byline,text,original,saved};
}
it.each(['student','test_user','super_admin'])('renders saved chart nurse labels and timings in both reading modes for %s',async role=>{
  const {byline,text,original,saved}=await check({assignmentId:'example',overrideScope:'assignment',openingNurseNote:true},role);
  expect(byline).toHaveTextContent('Nurse Althea');
  expect(text()).toBe(cue.replace(' (T−30 minutes)',''));
  fireEvent.click(screen.getByRole('button',{name:/Expand/}));
  expect(text()).toBe(cue.replace(' (T−30 minutes)',''));
  expect(original).toEqual(saved);
});
it.each([['At the initial page: Awake.','Awake.'],[firstNight,'NURSING NOTE — first inpatient night'],[cue,cue.replace(' (T−30 minutes)','')],['Date: 10/12/2026, 19:00 | Author: Jane Sample, RN\nPatient resting.','Date: 10/12/2026, 19:00\nPatient resting.']])('removes only known setup cues: %s',async(content,expected)=>{
 const {text}=await check({content});expect(text()).toBe(expected);
});
it.each(['Before event','Before the event','Before events','Pre-event','Before avents'])('removes standalone scenario heading %s',async title=>{
 const {text}=await check({title:'Nurse Note — '+title,content:title+'\nAssessment\nVisit before arrival. Retain clinical events.'});
 expect(text()).toBe('Assessment\nVisit before arrival. Retain clinical events.');
 expect(screen.getByRole('tabpanel').textContent).not.toContain(title);
});
it('leaves submitted content, real elapsed time and learner attribution intact',async()=>{
 const {text,byline}=await check({assignmentId:'example',overrideScope:'assignment',type:'Progress',author:'Student',title:'Progress Note',content:firstNight});
 expect(text()).toBe(firstNight);expect(byline).toHaveTextContent('Student');
});
it('keeps an unrelated assignment note unchanged',async()=>{
 const {text,byline}=await check({assignmentId:'example',overrideScope:'assignment',author:'Unknown'});
 expect(text()).toBe(cue);expect(byline).toBeEmptyDOMElement();
});
it('preserves ordinary narrative and actual collection times',async()=>{
 const content='Hospital day 2\nBefore the event the patient was asleep.\nSample collected 17:50.\nBefore breakfast.';
 const {text}=await check({content});expect(text()).toBe(content);
});
