export const STUDENT_SPECIALTIES = [
  'Internal Medicine',
  'OB/GYN',
  'Surgery',
  'Psychiatry',
  'Pediatrics',
  'Emergency Medicine',
  'Family Medicine',
] as const;

type Specialty = typeof STUDENT_SPECIALTIES[number];

const specialtyAliases = new Map<string, Specialty>([
  ['internalmedicine', 'Internal Medicine'], ['im', 'Internal Medicine'],
  ['obgyn', 'OB/GYN'], ['obstetricsandgynecology', 'OB/GYN'], ['obstetricsgynecology', 'OB/GYN'],
  ['surgery', 'Surgery'], ['generalsurgery', 'Surgery'],
  ['psychiatry', 'Psychiatry'], ['psych', 'Psychiatry'],
  ['pediatrics', 'Pediatrics'], ['pediatry', 'Pediatrics'], ['peds', 'Pediatrics'],
  ['emergencymedicine', 'Emergency Medicine'], ['em', 'Emergency Medicine'],
  ['familymedicine', 'Family Medicine'], ['fm', 'Family Medicine'],
]);

export function normalizeStudentSpecialty(value: string): Specialty | undefined {
  return specialtyAliases.get(value.normalize('NFKC').toLowerCase().replace(/[\s.&/_-]/g, ''));
}

export interface StudentImportSchool {
  id: string;
  name: string;
  display_name?: string | null;
  slug?: string | null;
}

export function studentImportSchoolMatches(school: StudentImportSchool, value: string): boolean {
  const normalize = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const label = normalize(value);
  return [school.name, school.display_name, school.slug]
    .some(name => Boolean(name && normalize(name) === label));
}

export function validStudentEmail(email: string): boolean {
  return /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email);
}
