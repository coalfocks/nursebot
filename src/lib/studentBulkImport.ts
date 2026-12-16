import {
  normalizeStudentSpecialty,
  validStudentEmail,
  STUDENT_SPECIALTIES,
  studentImportSchoolMatches,
  type StudentImportSchool,
} from '../../supabase/functions/_shared/student-import';

export const STUDENT_IMPORT_HEADERS = ['school', 'name', 'email', 'password', 'specialty', 'learner_program'] as const;
const REQUIRED_HEADERS = ['name', 'email', 'password', 'specialty'] as const;

export interface StudentImportRow {
  school: string;
  name: string;
  email: string;
  password: string;
  specialty: string;
}

export type StudentImportRows = string[][];

export function parseStudentCsv(text: string): StudentImportRows {
  const records: StudentImportRows = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  const input = text.replace(/^\uFEFF/, '');

  const endField = () => {
    row.push(value);
    value = '';
  };
  const endRow = () => {
    endField();
    records.push(row);
    row = [];
  };

  for (let i = 0; i < input.length; i += 1) {
    const character = input[i];
    if (character === '"') {
      if (quoted && input[i + 1] === '"') {
        value += '"';
        i += 1;
      } else if (quoted || !value.trim()) {
        quoted = !quoted;
      } else {
        value += character;
      }
    } else if (!quoted && character === ',') {
      endField();
    } else if (!quoted && (character === '\r' || character === '\n')) {
      if (character === '\r' && input[i + 1] === '\n') i += 1;
      endRow();
    } else {
      value += character;
    }
  }
  if (quoted) throw new Error('The CSV contains an unclosed quotation mark.');
  if (row.length || value) endRow();
  return records;
}

export function prepareStudentImport(
  rows: StudentImportRows,
  school: StudentImportSchool,
  learnerProgram: string,
  schools: readonly StudentImportSchool[] = [],
): StudentImportRow[] {
  const headers = (rows[0] ?? []).map(header => header.trim().toLowerCase());
  const populatedHeaders = headers.filter(Boolean);
  if (new Set(populatedHeaders).size !== populatedHeaders.length) {
    throw new Error('Each column header must appear only once.');
  }
  const missingHeaders = REQUIRED_HEADERS.filter(header => !headers.includes(header));
  if (missingHeaders.length) throw new Error(`Missing required columns: ${missingHeaders.join(', ')}`);

  const users: StudentImportRow[] = [];
  const seen = new Map<string, number>();
  for (const [index, values] of rows.slice(1).entries()) {
    const value = (key: typeof STUDENT_IMPORT_HEADERS[number]) => values[headers.indexOf(key)] ?? '';
    if (values.slice(headers.length).some(text => text.trim())) {
      throw new Error(`Row ${index + 2}: Check for extra columns or unquoted commas.`);
    }
    if (!REQUIRED_HEADERS.some(header => value(header).trim())) continue;
    const name = value('name').trim();
    const email = value('email').trim();
    const password = value('password');
    const specialty = normalizeStudentSpecialty(value('specialty'));
    const schoolLabel = value('school').trim();
    const program = value('learner_program').trim().toLowerCase();
    const row = index + 2;

    if (schoolLabel && !studentImportSchoolMatches(school, schoolLabel)) {
      throw new Error(`Row ${row}: School does not match the selected school.`);
    }
    if (schoolLabel && schoolLabel !== school.slug &&
      schools.some(other => other.id !== school.id && studentImportSchoolMatches(other, schoolLabel))) {
      throw new Error(`Row ${row}: Multiple campuses use this name. Enter ${school.slug} in the school column.`);
    }
    if (program && program !== learnerProgram) {
      throw new Error(`Row ${row}: Learner program does not match the selected program.`);
    }
    if (!name || !email || !password.trim() || !value('specialty').trim()) {
      throw new Error(`Row ${row}: Name, email, password and specialty are required.`);
    }
    if (!validStudentEmail(email)) throw new Error(`Row ${row}: Enter a valid email address.`);
    if (!specialty) throw new Error(`Row ${row}: Choose a specialty from ${STUDENT_SPECIALTIES.join(', ')}.`);

    const firstRow = seen.get(email.toLowerCase());
    if (firstRow) throw new Error(`Row ${row} repeats the email from row ${firstRow}. Keep one row per student.`);
    seen.set(email.toLowerCase(), row);
    users.push({ school: school.name, name, email, password, specialty });
  }
  if (!users.length) throw new Error('Enter at least one student before uploading.');
  return users;
}
