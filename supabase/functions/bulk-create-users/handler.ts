import { corsHeaders } from '../_shared/cors.ts';
import { validStudentEmail, normalizeStudentSpecialty, studentImportSchoolMatches, type StudentImportSchool } from '../_shared/student-import.ts';

interface Actor {
  role: string;
  school_id: string | null;
}

interface ImportSchool extends StudentImportSchool {
  enabled_programs: string[] | null;
}

interface Student {
  school: string;
  name: string;
  email: string;
  password: string;
  specialty: string;
}

interface UserResult {
  success: boolean;
  userId?: string;
  skipped?: boolean;
  error?: string;
}

interface BulkUserOperations {
  resolveActor(token: string): Promise<Actor | null>;
  loadSchools(schoolId: string | undefined): Promise<ImportSchool[]>;
  create(student: Student, school: ImportSchool, learnerProgram: 'medical' | 'nursing'): Promise<UserResult>;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function field(row: unknown, name: keyof Student | 'learner_program'): string {
  const value = row && typeof row === 'object' ? (row as Partial<Student & { learner_program: string }>)[name] : undefined;
  return typeof value === 'string' ? value : '';
}

export function createBulkUserHandler(operations: BulkUserOperations) {
  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
    const token = request.headers.get('Authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) return json({ error: 'Authentication required' }, 401);

    try {
      const actor = await operations.resolveActor(token);
      if (!actor || (actor.role !== 'super_admin' && actor.role !== 'school_admin')) {
        return json({ error: 'School administrator access required' }, 403);
      }

      const body = await request.json().catch(() => null) as { users?: unknown[]; schoolId?: unknown; learnerProgram?: unknown } | null;
      const users = body?.users;
      if (!Array.isArray(users) || !users.length) return json({ error: 'Provide at least one student.' }, 400);
      const learnerProgram = body?.learnerProgram ?? 'medical';
      if (learnerProgram !== 'medical' && learnerProgram !== 'nursing') {
        return json({ error: 'Invalid learner program' }, 400);
      }
      const requestedSchool = typeof body?.schoolId === 'string' ? body.schoolId.trim() : undefined;
      if (body?.schoolId !== undefined && !requestedSchool) return json({ error: 'Invalid school selection' }, 400);
      if (actor.role === 'school_admin' && (!actor.school_id || (requestedSchool && requestedSchool !== actor.school_id))) {
        return json({ error: 'The selected school is outside your administrator scope.' }, 403);
      }

      const scope = requestedSchool ?? (actor.role === 'school_admin' ? actor.school_id ?? undefined : undefined);
      const schools = await operations.loadSchools(scope);
      const legacyName = field(users[0], 'school').trim();
      const matches = schools.filter(school => scope ? school.id === scope : studentImportSchoolMatches(school, legacyName));
      if (matches.length !== 1) return json({ error: 'Select one school that can receive this import.' }, 400);
      const school = matches[0];

      if (users.some(row => {
        const label = field(row, 'school').trim();
        return label && !studentImportSchoolMatches(school, label);
      })) return json({ error: 'A row does not match the selected school.' }, 400);

      if (!school.enabled_programs?.includes(learnerProgram)) {
        return json({ error: 'The selected program is not enabled for this school.' }, 400);
      }

      const students: Student[] = [];
      const unique = new Map<string, Student>();
      for (const row of users) {
        const name = field(row, 'name').trim();
        const email = field(row, 'email').trim();
        const password = field(row, 'password');
        const specialty = normalizeStudentSpecialty(field(row, 'specialty'));
        const program = field(row, 'learner_program').trim().toLowerCase();
        if (program && program !== learnerProgram) {
          return json({ error: 'A row does not match the selected program.' }, 400);
        }
        if (!name || !validStudentEmail(email) || !password.trim() || !specialty) {
          return json({ error: 'Each student needs a name, valid email, password and recognized specialty.' }, 400);
        }
        const first = unique.get(email.toLowerCase());
        if (first && (first.name !== name || first.specialty !== specialty || first.password !== password)) {
          return json({error:'Conflicting rows have the same email. Provide one row per student.'}, 400);
        }
        const student = { school: school.name, name, email, password, specialty };
        unique.set(email.toLowerCase(), student);
        students.push(student);
      }

      const results: Array<UserResult & { email: string }> = [];
      const handled = new Map<string, boolean>();
      for (const student of students) {
        const { email } = student;
        const normalizedEmail = email.toLowerCase();
        if (handled.has(normalizedEmail)) {
          results.push(handled.get(normalizedEmail)
            ? { success: true, email, skipped: true }
            : { success: false, email, error:'A prior row for this address failed. Check that account before retrying.' });
          continue;
        }

        try {
          handled.set(normalizedEmail, false);
          const result = await operations.create(student, school, learnerProgram);
          results.push({ ...result, email });
          handled.set(normalizedEmail, result.success);
        } catch {
          results.push({ success: false, email, error: 'Could not create this student.' });
        }
      }

      const success = results.filter(row => row.success && !row.skipped).length;
      const skipped = results.filter(row => row.skipped).length;
      const failed = results.length - success - skipped;
      return json({
        message: `Created ${success} user(s) successfully. ${skipped} skipped (already exist). ${failed} failed.`,
        results,
        schoolId: school.id, learnerProgram,
        summary: { total: results.length, success, skipped, failed },
      });
    } catch {
      return json({ error: 'Could not process the student import.' }, 500);
    }
  };
}
