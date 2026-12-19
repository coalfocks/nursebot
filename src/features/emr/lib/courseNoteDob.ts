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

// Reader-only formatting. Never change the stored note, learner submission or audit trail.
export function admissionNarrative(text: string, note: Source) {
  if (note.type !== 'H&P') return text;
  if (note.signed || note.assignmentId || note.overrideScope === 'assignment' ||
      /^(student|learner|prior stage\b)/i.test(note.author?.trim() ?? '')) return text;
  // Only standalone header fields. A clinical sentence prefixed by a date remains intact.
  const demographic = /^\s*(?:DOB|date of birth|birthdate|birthday)\s*:?\s*(?:[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2})\s*$/i;
  const stamp = /^\s*Date:\s*\d{1,2}\/\d{1,2}\/\d{4}(?:,?\s+\d{1,2}:\d{2}(?:\s*[AP]M)?)?\s*$/i;
  const cleaned = text.split(/\r?\n/).map((line, i) => {
    if (i >= 10) return line;
    return line.split('|').filter(part => !demographic.test(part) && !stamp.test(part)).join('|');
  }).join('\n').replace(/\n{3,}/g,'\n\n').trim();
  return cleaned
    .replace('Source describes normal admission labs; existing chart has stable postoperative anemia and mild liver-test elevations, without later-event ABG or arrhythmia results.', 'Admission labs normal. Stable postoperative anemia and mild liver-test elevations.')
    .replace('No later hypotension or confirmed rupture is represented in this baseline.', '')
    .replace('; the later overnight examination is not documented here.', '.')
    .replace('otherwise reassuring BMP per case source.', 'otherwise reassuring BMP.')
    .replace('Subsequent deterioration and its diagnostic workup are not part of this admission baseline.', '')
    .replace('Sustained atrial fibrillation and event-specific therapy are not present at this baseline.', '')
    .trim();
}
