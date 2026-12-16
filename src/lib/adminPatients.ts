import { supabase } from './supabase';
import { canEditCaseContent, type Profile } from './roles';

/**
 * Admin > Patients list rows, as returned by the server-side RPC
 * public.admin_list_school_patients (school scope is derived from the caller's
 * profile on the server; a school admin cannot widen it by passing another id).
 */
export type AdminPatientAccess = 'owned' | 'shared' | 'all';

export interface AdminPatientRow {
  id: string;
  first_name: string;
  last_name: string;
  mrn: string;
  date_of_birth: string | null;
  gender: string;
  allergies: string[] | null;
  school_id: string | null;
  access: AdminPatientAccess;
  editable: boolean;
  default_all_schools: boolean;
  room_labels: string[];
  /** Linked as rooms.patient_id by at least one room (any room, any school, archived included). */
  teaching_chart: boolean;
}

export const ADMIN_PATIENTS_RPC = 'admin_list_school_patients';

type RpcResult = { count?: number | null; data: unknown; error: { message?: string; code?: string } | null };
interface DirectoryQuery extends PromiseLike<RpcResult> {
  order(column: string): DirectoryQuery;
  range(start: number, end: number): DirectoryQuery;
}
type RpcClient = {
  rpc(fn: string, args: Record<string, unknown>, options?: { count: 'exact' }): PromiseLike<RpcResult> | DirectoryQuery;
};

const ACCESS = new Set<AdminPatientAccess>(['owned', 'shared', 'all']);

export class AdminPatientsError extends Error {
  constructor(message: string, readonly code: string | null) {
    super(message);
    this.name = 'AdminPatientsError';
  }
}

const normalizeRow = (raw: unknown): AdminPatientRow => {
  const r = (raw ?? {}) as Record<string, unknown>;
  const access = ACCESS.has(r.access as AdminPatientAccess) ? (r.access as AdminPatientAccess) : 'shared';
  const labels = Array.isArray(r.room_labels) ? r.room_labels.filter((l): l is string => typeof l === 'string') : [];
  return {
    id: String(r.id ?? ''),
    first_name: String(r.first_name ?? ''),
    last_name: String(r.last_name ?? ''),
    mrn: String(r.mrn ?? ''),
    date_of_birth: typeof r.date_of_birth === 'string' ? r.date_of_birth : null,
    gender: String(r.gender ?? ''),
    allergies: Array.isArray(r.allergies) ? (r.allergies as string[]) : null,
    school_id: typeof r.school_id === 'string' ? r.school_id : null,
    access,
    // Fail closed: a shared row is never editable even if a malformed payload says so.
    editable: access !== 'shared' && r.editable === true,
    default_all_schools: r.default_all_schools === true,
    room_labels: labels,
    // A visible linking room always means a teaching chart; links the list cannot show are merged in later.
    teaching_chart: labels.length > 0,
  };
};

export async function fetchAdminPatients(schoolId: string | null, client: RpcClient = supabase as unknown as RpcClient) {
  const rows: AdminPatientRow[] = [];
  const seen = new Set<string>();
  const incomplete = () => new AdminPatientsError('Patient list changed or is incomplete. Reload the directory.', null);
  let total: number | undefined;
  do {
    const query = client.rpc(ADMIN_PATIENTS_RPC, { p_school_id: schoolId }, { count: 'exact' });
    // A PostgREST server can cap a page below our requested size. Plain RPC adapters
    // return the whole array and cannot fetch additional ranges.
    const pageable = 'range' in query && 'order' in query;
    const { data, error, count } = await (pageable
      ? query.order('last_name').order('first_name').order('id').range(rows.length, rows.length + 499)
      : query);
    if (error) throw new AdminPatientsError(error.message ?? 'Failed to load patients.', error.code ?? null);
    if (!Array.isArray(data)) throw new AdminPatientsError('Unexpected patients response.', null);
    const expected = pageable ? count : (count ?? data.length);
    if (expected == null || !Number.isSafeInteger(expected) || expected < 0) throw incomplete();
    total ??= expected;
    if (expected !== total || rows.length + data.length > total || (!data.length && rows.length < total)) throw incomplete();
    for (const raw of data) {
      const patient = normalizeRow(raw);
      if (!patient.id.trim() || seen.has(patient.id)) throw incomplete();
      if (schoolId && (patient.access === 'all' ||
        (patient.access === 'owned' && patient.school_id != null && patient.school_id !== schoolId))) {
        throw new AdminPatientsError('Patient list does not match the selected school.', 'ADMIN_PATIENTS_SCHOOL_FORBIDDEN');
      }
      seen.add(patient.id);
      rows.push(patient);
    }
    if (!pageable && rows.length !== total) throw incomplete();
  } while (rows.length < total);
  return rows;
}

export const TEACHING_CHART_IDS_RPC = 'patient_teaching_chart_ids';

/**
 * Which of the given patients are TEACHING CHARTS (rooms.patient_id of any room). Server helper from
 * 20261215030000 (NOT APPLIED). Returns null when the helper is unavailable, so callers keep the
 * visible-room fallback; the database trigger is the real guard either way.
 */
export async function fetchTeachingChartIds(
  ids: readonly string[],
  client: RpcClient = supabase as unknown as RpcClient,
): Promise<Set<string> | null> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return new Set();
  try {
    // This helper returns at most one identifier per input. Limit each request
    // so a large directory cannot lose teaching flags at the API row limit.
    const linked = new Set<string>();
    for (let start = 0; start < unique.length; start += 100) {
      const batch = unique.slice(start, start + 100);
      const { data, error } = await client.rpc(TEACHING_CHART_IDS_RPC, { p_patient_ids: batch });
      if (error || !Array.isArray(data)) return null;
      const requested = new Set(batch);
      for (const id of data) {
        if (typeof id === 'string' && requested.has(id)) linked.add(id);
      }
    }
    return linked;
  } catch {
    return null;
  }
}

export function withTeachingCharts(rows: readonly AdminPatientRow[], linked: Set<string> | null): AdminPatientRow[] {
  if (!linked) return [...rows];
  return rows.map((r) => (r.teaching_chart || !linked.has(r.id) ? r : { ...r, teaching_chart: true }));
}

/** Teaching charts are read-only for everyone who cannot edit case content (all but Super Admin). */
export const isTeachingChartLocked = (row: Pick<AdminPatientRow, 'teaching_chart'>, profile: Profile | null | undefined) =>
  row.teaching_chart && !canEditCaseContent(profile);

/** Edit/Delete allowed: server says editable AND it is not a locked teaching chart. */
export const canEditAdminPatient = (row: Pick<AdminPatientRow, 'editable' | 'teaching_chart'>, profile: Profile | null | undefined) =>
  row.editable && !isTeachingChartLocked(row, profile);

export const TEACHING_CHART_READ_ONLY_TOOLTIP =
  'Teaching chart linked to a case room. Read-only: only a Super Admin can edit, replace or delete it. You can still view it and assign the case to your students.';

/** User-facing message for a refused patient write. */
export function patientWriteErrorMessage(err: unknown, fallback: string): string {
  const msg = String((err as { message?: unknown } | null)?.message ?? '');
  if (msg.includes('TEACHING_CHART_READ_ONLY')) return 'This patient is a teaching chart linked to a case room. Only a Super Admin can edit or delete it.';
  if (msg.includes('CASE_READ_ONLY')) return 'Only a Super Admin can link, unlink or replace a case patient.';
  return fallback;
}

const STAGE = /^(.*\S)\s+([A-Z])$/;

/**
 * Formats a chart's room labels so stage rooms sharing one chart stay together:
 * ["L&D 04 A", "L&D 04 B", "L&D 04 C", "101"] -> ["101", "L&D 04 A/B/C"].
 */
export function formatRoomLabels(labels: readonly string[]): string[] {
  const groups = new Map<string, string[]>();
  const order: string[] = [];
  const sorted = Array.from(new Set(labels.map((l) => l.trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true }),
  );
  for (const label of sorted) {
    const m = label.match(STAGE);
    const key = m ? m[1] : label;
    if (!groups.has(key)) {
      groups.set(key, []);
      order.push(key);
    }
    if (m) groups.get(key)!.push(m[2]);
  }
  return order.map((key) => {
    const stages = groups.get(key)!;
    return stages.length ? `${key} ${stages.join('/')}` : key;
  });
}

export const SHARED_READ_ONLY_TOOLTIP =
  'Shared default case from a room available to this school. Read-only here: edit it from the owning school.';

export function sharingBadge(row: Pick<AdminPatientRow, 'access' | 'default_all_schools'>): string | null {
  if (row.access !== 'shared') return null;
  return row.default_all_schools ? 'Default · All schools' : 'Shared room';
}

/** Monotonic request sequencing: only the latest request may update state. */
export function createRequestSequencer() {
  let current = 0;
  return {
    next: () => ++current,
    isCurrent: (token: number) => token === current,
    invalidate: () => {
      current += 1;
    },
  };
}

/** The six demographics fields the Admin > Patients form owns. */
export interface PatientDemographicsForm {
  firstName: string;
  lastName: string;
  mrn: string;
  dob: string;
  gender: string;
  allergies: string;
}

export const PATIENT_FORM_COLUMNS = ['first_name', 'last_name', 'mrn', 'date_of_birth', 'gender', 'allergies'] as const;

/**
 * UPDATE body: only the six columns the form edits. Room link, admission date, service,
 * attending physician (and every other column) are deliberately absent so PostgREST leaves
 * the stored values untouched instead of overwriting them with NULL.
 */
export function buildPatientUpdatePayload(form: PatientDemographicsForm) {
  return {
    first_name: form.firstName.trim(),
    last_name: form.lastName.trim(),
    mrn: form.mrn.trim(),
    date_of_birth: toDateInputValue(form.dob),
    gender: form.gender,
    allergies: form.allergies
      ? form.allergies
          .split(',')
          .map((a) => a.trim())
          .filter(Boolean)
      : [],
  };
}

/** CREATE body (unchanged behaviour): a new chart starts unlinked with empty encounter fields. */
export function buildPatientCreatePayload(form: PatientDemographicsForm, schoolId: string | null) {
  return {
    ...buildPatientUpdatePayload(form),
    school_id: schoolId,
    room_id: null,
    admission_date: null,
    service: null,
    attending_physician: null,
  };
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})/;

/** 'YYYY-MM-DD' (or a timestamp starting with it) -> 'YYYY-MM-DD' for <input type="date">; '' otherwise. */
export function toDateInputValue(value: string | null | undefined): string {
  const m = typeof value === 'string' ? value.match(DATE_ONLY) : null;
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

/**
 * DOB is a calendar date, not an instant: format its Y/M/D parts in UTC so a viewer west of
 * UTC (e.g. America/Phoenix) never sees the previous day. Invalid input renders as an em dash.
 */
export function formatCalendarDate(value: string | null | undefined, locales?: string | string[]): string {
  const m = typeof value === 'string' ? value.match(DATE_ONLY) : null;
  if (!m) return '—';
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(0);
  date.setUTCFullYear(y, mo - 1, d);
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return '—';
  return date.toLocaleDateString(locales, { timeZone: 'UTC' });
}
