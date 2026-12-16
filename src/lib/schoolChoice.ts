import { getSchoolDisplayName, type School } from '../hooks/useSchools';
import { studentImportSchoolMatches } from '../../supabase/functions/_shared/student-import';

// Campus names and aliases can overlap, even when each school has a distinct slug.
export function schoolChoice(school: School, schools: School[]) {
  const name = getSchoolDisplayName(school);
  const shared = schools.some(other => other.id !== school.id && studentImportSchoolMatches(other, name));
  return shared
    ? { label: name + ' (' + school.slug + ')', template: school.slug }
    : { label: name, template: name };
}
