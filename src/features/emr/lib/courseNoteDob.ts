import type { ClinicalNote, Patient } from './types';

type Source = Pick<ClinicalNote, 'type' | 'signed' | 'author' | 'assignmentId' | 'overrideScope'>;
type Header = Pick<Patient, 'dateOfBirth' | 'courseProfile'>;

function forms(iso: string) {
  const day = new Date(iso + 'T00:00:00Z');
  if (!Number.isFinite(day.valueOf()) || day.toISOString().slice(0, 10) !== iso) return [];
  const [y, m, d] = iso.split('-');
  return [iso, Number(m)+'/'+Number(d)+'/'+y, m+'/'+d+'/'+y,
    day.toLocaleDateString('en-US', { timeZone:'UTC', dateStyle:'long' })];
}

// Display only a known prior DOB in a teaching note header. atCaseStart removes
// the course profile on pre-enrollment attempts. Never rewrite the underlying row.
export function courseNoteDob(text: string, patient: Header, note: Source) {
  const prior = patient.courseProfile?.priorDob;
  if (!prior || patient.dateOfBirth === prior || note.signed || note.assignmentId ||
      note.overrideScope === 'assignment' || !['H&P','Nurse'].includes(note.type) ||
      /^(student|learner|prior stage\b)/i.test(note.author?.trim() ?? '')) return text;
  const lines = text.split('\n');
  for (let i = 0; i < Math.min(lines.length, 8); i++) {
    const match = /^(\s*(?:DOB|Date of birth)\s*:\s*)(\S.*?)(\s*)$/i.exec(lines[i]);
    if (!match) continue;
    const index = forms(prior).indexOf(match[2]);
    if (index < 0) return text;
    const replacement = forms(patient.dateOfBirth)[index];
    if (replacement) lines[i] = match[1] + replacement + match[3];
    break;
  }
  return lines.join('\n');
}
